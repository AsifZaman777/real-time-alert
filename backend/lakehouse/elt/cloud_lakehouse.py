"""
Cloud Lakehouse Connector (Azure ADLS Gen2, AWS S3 / Cloudflare R2, and Spark Cloud URIs).
Syncs Bronze, Silver, Gold, and 48-hour Rolling Stream Archives (.jsonl + .txt/.log)
to cloud object storage, and restores Yesterday + Today streams on ephemeral container startup.
"""
from __future__ import annotations

import json
import re
import tempfile
import threading
import time
import urllib.request
import zipfile
from collections import Counter
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from backend.app.core.config import active_two_day_window, now_dhaka, settings

R2_FREE_QUOTA_BYTES = 10 * 1024 * 1024 * 1024  # 10 GiB Cloudflare R2 Free Tier
MAX_ZIP_SOURCE_BYTES = 750 * 1024 * 1024  # Safe single-ZIP disk cap for small containers
DATE_IN_KEY_RE = re.compile(r"(\d{4}-\d{2}-\d{2})")
RETENTION_TS_RE = re.compile(r"retention_archives/date=(\d{4}-\d{2}-\d{2})/ts=([^/]+)/")


class CloudLakehouseConnector:
    def __init__(self) -> None:
        self.provider = settings.cloud_lakehouse_provider
        self.last_sync_at: str | None = None
        self.last_sync_status: str = "LOCAL_CACHE_ACTIVE"
        self.last_error: str | None = None
        self._lock = threading.Lock()

    @property
    def is_cloud_enabled(self) -> bool:
        if self.provider == "azure_adls":
            return bool(
                settings.azure_storage_sas_url
                or settings.azure_storage_connection_string
                or (settings.azure_storage_account and settings.azure_storage_key)
            )
        if self.provider in ("s3", "s3_r2", "cloudflare_r2", "minio"):
            return bool(settings.aws_access_key_id and settings.aws_secret_access_key and settings.s3_bucket)
        return False

    def get_spark_uri(self, layer: str) -> str:
        """Returns the cloud URI (abfss:// or s3a://) for Apache Spark Structured Streaming."""
        if self.provider == "azure_adls" and settings.azure_storage_account:
            return (
                f"abfss://{settings.azure_container}@"
                f"{settings.azure_storage_account}.dfs.core.windows.net/{layer}"
            )
        if self.provider in ("s3", "s3_r2", "cloudflare_r2", "minio") and settings.s3_bucket:
            return f"s3a://{settings.s3_bucket}/{layer}"
        return str((settings.bronze_path.parent.parent / layer).resolve())

    def get_status_metadata(self) -> dict[str, Any]:
        return {
            "provider": self.provider if self.is_cloud_enabled else "local_medallion",
            "cloud_enabled": self.is_cloud_enabled,
            "bronze_uri": self.get_spark_uri("bronze"),
            "silver_uri": self.get_spark_uri("silver"),
            "gold_uri": self.get_spark_uri("gold"),
            "last_sync_at": self.last_sync_at,
            "sync_status": self.last_sync_status,
            "last_error": self.last_error,
        }

    def upload_files_sync(self, files: list[tuple[str, Path, str]]) -> bool:
        """Synchronously pushes archive files (blocking on lock) and returns True if uploaded cleanly."""
        if not self.is_cloud_enabled or not files:
            return not self.is_cloud_enabled
        return self._push_worker(list(files), blocking=True)

    def upload_files_async(self, files: list[tuple[str, Path, str]]) -> None:
        """Asynchronously pushes arbitrary archive files (e.g. timestamped Gold/Silver/Bronze .txt) to Cloud Storage."""
        if not self.is_cloud_enabled or not files:
            return
        threading.Thread(
            target=self._push_worker,
            args=(list(files), False),
            daemon=True,
        ).start()

    def sync_medallion_files_async(
        self,
        day: str,
        bronze_file: Path,
        silver_file: Path,
        gold_file: Path,
        extra_archives: list[tuple[str, Path, str]] | None = None,
    ) -> None:
        """Asynchronously pushes Bronze, Silver, Gold, raw active 2-day streams, and seen_urls to Cloud Lakehouse."""
        if not self.is_cloud_enabled:
            return
        files_to_push = [
            (f"bronze/date={day}/{bronze_file.name}", bronze_file, "application/x-ndjson"),
            (f"silver/date={day}/{silver_file.name}", silver_file, "application/x-ndjson"),
            (f"gold/date={day}/{gold_file.name}", gold_file, "application/json"),
        ] + (extra_archives or [])
        threading.Thread(
            target=self._push_worker,
            args=(files_to_push, False),
            daemon=True,
        ).start()

    def _push_worker(self, files_to_push: list[tuple[str, Path, str]], blocking: bool = False) -> bool:
        if not self._lock.acquire(blocking=blocking):
            return False
        try:
            if self.provider == "azure_adls":
                self._upload_to_azure(files_to_push)
            elif self.provider in ("s3", "s3_r2", "cloudflare_r2", "minio"):
                self._upload_to_s3(files_to_push)

            self.last_sync_at = now_dhaka().isoformat()
            self.last_sync_status = "SYNCED_TO_CLOUD"
            self.last_error = None
            return True
        except Exception as exc:
            self.last_sync_status = "CLOUD_SYNC_ERROR"
            self.last_error = str(exc)[:160]
            return False
        finally:
            self._lock.release()

    @staticmethod
    def _merge_jsonl_records(remote_bytes: bytes, local_target: Path) -> tuple[int, str]:
        """Merges R2 backup records with any local records, deduplicated by URL/headline."""
        seen: set[str] = set()
        merged: list[str] = []
        for raw_text in (
            remote_bytes.decode("utf-8", errors="replace"),
            local_target.read_text(encoding="utf-8", errors="replace") if local_target.exists() else "",
        ):
            for ln in raw_text.splitlines():
                ln = ln.strip()
                if not ln:
                    continue
                try:
                    obj = json.loads(ln)
                    key = obj.get("url") or f"{obj.get('source','')}:{obj.get('headline','')}"
                except ValueError:
                    key = ln
                if key not in seen:
                    seen.add(key)
                    merged.append(ln)
        return len(merged), ("\n".join(merged) + "\n" if merged else "")

    def restore_last_48h_from_cloud(
        self, logs_dir: Path, active_days: list[str] | None = None
    ) -> int:
        """
        Restores missing/interrupted news streams for the active 2-day (48h) window and
        seen_urls state from Cloudflare R2 / Cloud Storage, merging cleanly by URL.
        """
        if not self.is_cloud_enabled:
            return 0
        logs_dir.mkdir(parents=True, exist_ok=True)
        days = active_days or list(active_two_day_window())
        restored = 0

        for day in days:
            local_target = logs_dir / f"news_stream_{day}.jsonl"
            for remote_key in (
                f"raw_streams/news_stream_{day}.jsonl",
                f"bronze/date={day}/bronze_articles_{day}.jsonl",
            ):
                try:
                    data = self._download_bytes(remote_key)
                    if not data:
                        continue
                    count, merged_text = self._merge_jsonl_records(data, local_target)
                    local_cnt = sum(
                        1
                        for ln in (
                            local_target.read_text(encoding="utf-8", errors="replace").splitlines()
                            if local_target.exists()
                            else []
                        )
                        if ln.strip()
                    )
                    if count > local_cnt and merged_text:
                        local_target.write_text(merged_text, encoding="utf-8")
                        restored += 1
                        print(
                            f"[CloudLakehouse] Restored {remote_key} ({count} records, was {local_cnt}) -> {local_target.name}"
                        )
                    break
                except Exception:
                    continue

        # Also restore seen_urls.json so scraper resumes without missing/duplicating URLs
        seen_local = logs_dir.parent / "seen_urls.json"
        try:
            seen_bytes = self._download_bytes("state/seen_urls.json")
            if seen_bytes:
                remote_seen = json.loads(seen_bytes.decode("utf-8"))
                local_seen = (
                    json.loads(seen_local.read_text(encoding="utf-8")) if seen_local.exists() else {}
                )
                if isinstance(remote_seen, dict) and isinstance(local_seen, dict):
                    merged_seen = {**remote_seen, **local_seen}
                    if len(merged_seen) > len(local_seen):
                        seen_local.write_text(json.dumps(merged_seen), encoding="utf-8")
        except Exception:
            pass
        return restored

    @staticmethod
    def _merge_crowd_jsonl(remote_bytes: bytes, local_target: Path) -> tuple[int, str]:
        """Merges R2 crowd telemetry JSONL records with local file, deduplicated by device + timestamp."""
        seen: set[str] = set()
        records: list[tuple[float, str]] = []
        for raw_text in (
            remote_bytes.decode("utf-8", errors="replace"),
            local_target.read_text(encoding="utf-8", errors="replace") if local_target.exists() else "",
        ):
            for ln in raw_text.splitlines():
                ln = ln.strip()
                if not ln:
                    continue
                try:
                    obj = json.loads(ln)
                    key = f"{obj.get('device_id','')}|{obj.get('recorded_at','')}|{obj.get('ts','')}"
                    sort_ts = float(obj.get("ts") or 0.0)
                except (ValueError, TypeError):
                    key = ln
                    sort_ts = 0.0
                if key not in seen:
                    seen.add(key)
                    records.append((sort_ts, json.dumps(obj, ensure_ascii=False) if isinstance(locals().get("obj"), dict) else ln))
        records.sort(key=lambda item: item[0])
        lines = [item[1] for item in records]
        return len(lines), ("\n".join(lines) + "\n" if lines else "")

    def restore_crowd_from_cloud(
        self, crowd_dir: Path, profiles_path: Path, active_days: list[str] | None = None
    ) -> int:
        """Restores crowd telemetry JSONL files and aggregated area profiles from R2 on startup."""
        if not self.is_cloud_enabled:
            return 0
        crowd_dir.mkdir(parents=True, exist_ok=True)
        profiles_path.parent.mkdir(parents=True, exist_ok=True)
        restored = 0

        try:
            prof_bytes = self._download_bytes("crowd/gold/crowd_area_profiles.json")
            if prof_bytes:
                remote_prof = json.loads(prof_bytes.decode("utf-8"))
                local_prof = (
                    json.loads(profiles_path.read_text(encoding="utf-8"))
                    if profiles_path.exists()
                    else {}
                )
                r_areas = remote_prof.get("areas") if isinstance(remote_prof, dict) else {}
                l_areas = local_prof.get("areas") if isinstance(local_prof, dict) else {}
                r_total = sum(int(p.get("sample_count", 0)) for p in (r_areas or {}).values() if isinstance(p, dict))
                l_total = sum(int(p.get("sample_count", 0)) for p in (l_areas or {}).values() if isinstance(p, dict))
                if r_total > l_total:
                    profiles_path.write_text(prof_bytes.decode("utf-8"), encoding="utf-8")
                    restored += 1
        except Exception:
            pass

        days = active_days or list(active_two_day_window())
        for day in days:
            local_target = crowd_dir / f"crowd_telemetry_{day}.jsonl"
            try:
                data = self._download_bytes(f"crowd/raw/crowd_telemetry_{day}.jsonl")
                if not data:
                    continue
                count, merged_text = self._merge_crowd_jsonl(data, local_target)
                local_cnt = sum(
                    1
                    for ln in (
                        local_target.read_text(encoding="utf-8", errors="replace").splitlines()
                        if local_target.exists()
                        else []
                    )
                    if ln.strip()
                )
                if count > local_cnt and merged_text:
                    local_target.write_text(merged_text, encoding="utf-8")
                    restored += 1
            except Exception:
                continue
        return restored

    def _download_bytes(self, remote_key: str) -> bytes | None:
        if self.provider == "azure_adls":
            if settings.azure_storage_sas_url:
                base_url, _, sas_token = settings.azure_storage_sas_url.partition("?")
                target_url = f"{base_url.rstrip('/')}/{remote_key}?{sas_token}"
                req = urllib.request.Request(target_url, method="GET")
                with urllib.request.urlopen(req, timeout=12) as resp:
                    return resp.read()
            from azure.storage.blob import BlobServiceClient  # type: ignore

            client = (
                BlobServiceClient.from_connection_string(settings.azure_storage_connection_string)
                if settings.azure_storage_connection_string
                else BlobServiceClient(
                    account_url=f"https://{settings.azure_storage_account}.blob.core.windows.net",
                    credential=settings.azure_storage_key,
                )
            )
            blob = client.get_blob_client(container=settings.azure_container, blob=remote_key)
            if blob.exists():
                return blob.download_blob().readall()
        elif self.provider in ("s3", "s3_r2", "cloudflare_r2", "minio"):
            s3 = self._get_s3_client()
            obj = s3.get_object(Bucket=settings.s3_bucket, Key=remote_key)
            return obj["Body"].read()
        return None

    def _get_s3_client(self):
        if not (settings.aws_access_key_id and settings.aws_secret_access_key and settings.s3_bucket):
            raise RuntimeError("Cloudflare R2 / S3 credentials are not configured on this backend.")
        import boto3  # type: ignore

        s3_kwargs: dict[str, Any] = {
            "aws_access_key_id": settings.aws_access_key_id,
            "aws_secret_access_key": settings.aws_secret_access_key,
            "region_name": settings.s3_region or "auto",
        }
        if settings.s3_endpoint_url:
            u = urlparse(settings.s3_endpoint_url.strip())
            # Strip accidental trailing bucket path (e.g. /bigwarn) so S3 list_objects_v2 works
            s3_kwargs["endpoint_url"] = f"{u.scheme}://{u.netloc}" if u.scheme and u.netloc else settings.s3_endpoint_url
        return boto3.client("s3", **s3_kwargs)

    @staticmethod
    def _classify_layer(key: str) -> str:
        low = key.lower()
        name = Path(low).name
        parts = set(low.split("/"))
        if name == "seen_urls.json" or "state" in parts:
            return "state"
        if "crowd" in parts or name.startswith("crowd_telemetry_") or name == "crowd_area_profiles.json":
            return "crowd"
        if "gold" in parts or name.startswith("gold_alerts"):
            return "gold"
        if "silver" in parts or name.startswith("silver_disruptions"):
            return "silver"
        if "bronze" in parts or name.startswith("bronze_articles"):
            return "bronze"
        if "raw_streams" in parts or "logs" in parts or name.startswith("news_stream_"):
            return "raw_streams"
        if "archives" in parts or "archive_48h" in parts or name.endswith(".txt"):
            return "archives"
        return "other"

    @staticmethod
    def _extract_date_from_key(key: str, fallback_iso: str) -> str:
        m = DATE_IN_KEY_RE.search(key)
        if m:
            return m.group(1)
        return fallback_iso[:10] if len(fallback_iso) >= 10 else "unknown"

    def list_r2_objects(self, prefix: str = "") -> list[dict[str, Any]]:
        """Lists every object in Cloudflare R2 (paginated) preserving exact folder prefixes."""
        s3 = self._get_s3_client()
        paginator = s3.get_paginator("list_objects_v2")
        kwargs: dict[str, Any] = {"Bucket": settings.s3_bucket}
        clean_prefix = prefix.lstrip("/")
        if clean_prefix:
            kwargs["Prefix"] = clean_prefix

        objects: list[dict[str, Any]] = []
        for page in paginator.paginate(**kwargs):
            for obj in page.get("Contents", []) or []:
                key = str(obj.get("Key") or "")
                if not key or key.endswith("/"):
                    continue
                size = int(obj.get("Size") or 0)
                lm = obj.get("LastModified")
                lm_iso = lm.isoformat() if isinstance(lm, datetime) else str(lm or "")
                parts = key.split("/", 1)
                top_folder = parts[0] if len(parts) > 1 else "(root)"
                ext = Path(key).suffix.lower() or "(none)"
                objects.append({
                    "key": key,
                    "name": Path(key).name,
                    "folder": top_folder,
                    "prefix": f"{top_folder}/" if top_folder != "(root)" else "",
                    "size": size,
                    "ext": ext,
                    "last_modified": lm_iso,
                    "date": self._extract_date_from_key(key, lm_iso),
                })
        return objects

    def get_r2_overview(self) -> dict[str, Any]:
        """Returns 10 GB R2 quota telemetry, folder-wise tree, format mix, and timeline."""
        if not (settings.aws_access_key_id and settings.aws_secret_access_key and settings.s3_bucket):
            return {
                "configured": False,
                "provider": self.provider,
                "bucket": settings.s3_bucket,
                "error": "Cloudflare R2 credentials are not configured on this server.",
                "quota_bytes": R2_FREE_QUOTA_BYTES,
                "used_bytes": 0,
                "remaining_bytes": R2_FREE_QUOTA_BYTES,
                "used_percent": 0.0,
                "total_objects": 0,
                "folders": [],
                "by_format": [],
                "by_date": [],
            }

        objs = self.list_r2_objects()
        used_bytes = sum(o["size"] for o in objs)
        remaining = max(0, R2_FREE_QUOTA_BYTES - used_bytes)
        used_pct = round((used_bytes / R2_FREE_QUOTA_BYTES) * 100.0, 4)

        folders_map: dict[str, dict[str, Any]] = {}
        format_map: dict[str, dict[str, int]] = {}
        date_map: dict[str, dict[str, int]] = {}

        for o in objs:
            folder = o["folder"]
            layer = self._classify_layer(o["key"])
            f_bucket = folders_map.setdefault(
                folder,
                {
                    "folder": folder,
                    "prefix": o["prefix"],
                    "file_count": 0,
                    "total_bytes": 0,
                    "latest_modified": "",
                    "subfolders_map": {},
                    "files": [],
                },
            )
            f_bucket["file_count"] += 1
            f_bucket["total_bytes"] += o["size"]
            if o["last_modified"] > f_bucket["latest_modified"]:
                f_bucket["latest_modified"] = o["last_modified"]
            sub_parts = o["key"].split("/")
            if len(sub_parts) > 2:
                # Group into concise 2nd-level subfolder prefix (e.g. retention_archives/date=2026-11-24/)
                sub_key = "/".join(sub_parts[:2]) + "/"
                sf = f_bucket["subfolders_map"].setdefault(
                    sub_key,
                    {
                        "name": sub_parts[1],
                        "prefix": sub_key,
                        "file_count": 0,
                        "total_bytes": 0,
                        "latest_modified": "",
                    },
                )
                sf["file_count"] += 1
                sf["total_bytes"] += o["size"]
                if o["last_modified"] > sf["latest_modified"]:
                    sf["latest_modified"] = o["last_modified"]
            f_bucket["files"].append(o)

            ext = o["ext"]
            fmt_entry = format_map.setdefault(ext, {"count": 0, "bytes": 0})
            fmt_entry["count"] += 1
            fmt_entry["bytes"] += o["size"]

            d = o["date"]
            d_entry = date_map.setdefault(
                d, {"raw_bytes": 0, "bronze_bytes": 0, "silver_bytes": 0, "gold_bytes": 0, "crowd_bytes": 0, "archive_bytes": 0, "total_bytes": 0, "files": 0}
            )
            d_entry["files"] += 1
            d_entry["total_bytes"] += o["size"]
            if layer == "raw_streams":
                d_entry["raw_bytes"] += o["size"]
            elif layer == "bronze":
                d_entry["bronze_bytes"] += o["size"]
            elif layer == "silver":
                d_entry["silver_bytes"] += o["size"]
            elif layer == "gold":
                d_entry["gold_bytes"] += o["size"]
            elif layer == "crowd":
                d_entry["crowd_bytes"] += o["size"]
            elif layer == "archives":
                d_entry["archive_bytes"] += o["size"]

        folders_out = []
        for f in sorted(folders_map.values(), key=lambda x: x["total_bytes"], reverse=True):
            f["files"].sort(key=lambda x: (x["last_modified"], x["key"]), reverse=True)
            subs = sorted(f["subfolders_map"].values(), key=lambda x: x["prefix"], reverse=True)
            folders_out.append({
                "folder": f["folder"],
                "prefix": f["prefix"],
                "file_count": f["file_count"],
                "total_bytes": f["total_bytes"],
                "pct_of_used": round((f["total_bytes"] / used_bytes) * 100.0, 2) if used_bytes else 0.0,
                "latest_modified": f["latest_modified"],
                "subfolders": subs,
                "files": f["files"],
            })

        return {
            "configured": True,
            "provider": self.provider,
            "bucket": settings.s3_bucket,
            "endpoint": settings.s3_endpoint_url,
            "admin_secret_required": bool(settings.admin_secret),
            "last_sync_at": self.last_sync_at,
            "sync_status": self.last_sync_status,
            "quota_bytes": R2_FREE_QUOTA_BYTES,
            "used_bytes": used_bytes,
            "remaining_bytes": remaining,
            "used_percent": used_pct,
            "total_objects": len(objs),
            "folders": folders_out,
            "by_format": [
                {"ext": k, **v} for k, v in sorted(format_map.items(), key=lambda kv: kv[1]["bytes"], reverse=True)
            ],
            "by_date": [
                {"date": d, **v} for d, v in sorted(date_map.items(), key=lambda kv: kv[0], reverse=True)
            ],
            "generated_at": now_dhaka().isoformat(),
        }

    def compute_r2_analytics(self, max_scan_seconds: float = 12.0) -> dict[str, Any]:
        """
        Streams R2 objects line-by-line (tiny RAM footprint) to produce deep content analytics
        across Gold, Silver, Bronze, Raw Streams, Archives, and seen_urls state.
        """
        t0 = time.monotonic()
        s3 = self._get_s3_client()
        objs = self.list_r2_objects()

        gold_clusters_total = 0
        gold_confirmed_total = 0
        veracity_tiers: Counter[str] = Counter()
        event_counts: Counter[str] = Counter()
        area_counts: Counter[str] = Counter()
        source_counts: Counter[str] = Counter()
        lang_counts: Counter[str] = Counter()
        raw_source_counts: Counter[str] = Counter()
        raw_lang_counts: Counter[str] = Counter()
        raw_articles_total = 0
        bronze_records_total = 0
        silver_records_total = 0
        crowd_pings_total = 0
        crowd_tracked_areas = 0
        total_words = 0
        raw_total_words = 0
        seen_urls_total = 0
        seen_by_domain: dict[str, dict[str, int]] = {}
        daily_stats: dict[str, dict[str, int]] = {}
        archives_list: list[dict[str, Any]] = []

        # Identify latest retention_archives snapshot per date so repeated hourly snapshots are not double-counted
        latest_retention_ts: dict[str, str] = {}
        for o in objs:
            rm = RETENTION_TS_RE.match(o["key"])
            if rm:
                r_date, r_ts = rm.group(1), rm.group(2)
                if r_ts > latest_retention_ts.get(r_date, ""):
                    latest_retention_ts[r_date] = r_ts

        # Scan priority:
        # 0: state (seen_urls.json) -> 1: primary gold -> 2: primary silver -> 3: primary bronze/raw -> 4: retention (newest dates first)
        def _priority(o: dict[str, Any]) -> tuple[int, int, str]:
            layer = self._classify_layer(o["key"])
            is_ret = 1 if o["key"].startswith("retention_archives/") else 0
            if layer == "state":
                rank = 0
            elif layer == "gold" and not is_ret:
                rank = 1
            elif layer == "silver" and not is_ret:
                rank = 2
            elif layer in ("bronze", "raw_streams") and not is_ret:
                rank = 3
            else:
                rank = 4 + ({"gold": 0, "silver": 1, "bronze": 2}.get(layer, 3))
            # Negative date ordering via inverted timestamp string? Sort key descending date separately or sort twice cleanly:
            return (rank, o["size"], o["key"])

        ordered = sorted(objs, key=lambda o: o["date"], reverse=True)
        ordered.sort(key=_priority)
        files_scanned = 0
        bytes_scanned = 0
        truncated = False
        primary_layer_dates: set[tuple[str, str]] = set()

        for o in ordered:
            key = o["key"]
            folder = o["folder"]
            layer = self._classify_layer(key)
            d = o["date"]
            d_stat = daily_stats.setdefault(
                d, {"date": d, "raw_articles": 0, "bronze_articles": 0, "silver_disruptions": 0, "gold_clusters": 0, "crowd_pings": 0, "bytes": 0}
            )
            d_stat["bytes"] += o["size"]

            if layer == "archives" or o["ext"] in (".txt", ".log"):
                if o["ext"] == ".txt":
                    archives_list.append({
                        "key": key,
                        "name": o["name"],
                        "folder": folder,
                        "size": o["size"],
                        "last_modified": o["last_modified"],
                        "date": d,
                    })
                files_scanned += 1
                continue

            # Skip duplicate historical retention snapshots if older ts OR primary (non-retention) layer exists for that date
            rm = RETENTION_TS_RE.match(key)
            if rm:
                r_date, r_ts = rm.group(1), rm.group(2)
                if r_ts != latest_retention_ts.get(r_date) or (layer, r_date) in primary_layer_dates:
                    continue
            elif layer in ("gold", "silver", "bronze", "crowd"):
                primary_layer_dates.add((layer, d))

            if (time.monotonic() - t0) > max_scan_seconds:
                truncated = True
                continue

            try:
                resp = s3.get_object(Bucket=settings.s3_bucket, Key=key)
                body = resp["Body"]
                bytes_scanned += o["size"]
                files_scanned += 1

                if layer == "gold" and o["ext"] == ".json":
                    clusters = json.loads(body.read().decode("utf-8", errors="replace"))
                    if isinstance(clusters, list):
                        gold_clusters_total += len(clusters)
                        d_stat["gold_clusters"] += len(clusters)
                        for cl in clusters:
                            if int(cl.get("source_count") or 0) >= 2:
                                gold_confirmed_total += 1
                            tier = str(cl.get("veracity_tier") or "LOW")
                            veracity_tiers[tier] += 1
                            ev = cl.get("event_type")
                            if ev:
                                event_counts[str(ev)] += 1
                            ar = cl.get("area")
                            if ar:
                                area_counts[str(ar)] += 1
                            for src in cl.get("sources") or []:
                                source_counts[str(src)] += 1
                            for lng in cl.get("languages") or []:
                                lang_counts[str(lng).lower()] += 1
                elif layer == "crowd" and o["name"] == "crowd_area_profiles.json":
                    prof_data = json.loads(body.read().decode("utf-8", errors="replace"))
                    if isinstance(prof_data, dict):
                        areas_obj = prof_data.get("areas") if isinstance(prof_data.get("areas"), dict) else {}
                        crowd_tracked_areas = max(crowd_tracked_areas, len(areas_obj))
                elif layer == "state" and o["name"] == "seen_urls.json":
                    seen_data = json.loads(body.read().decode("utf-8", errors="replace"))
                    if isinstance(seen_data, dict):
                        seen_urls_total = max(seen_urls_total, len(seen_data))
                        for k, st in seen_data.items():
                            dom = (
                                k.split(":", 1)[0]
                                if ":" in k and not k.startswith("http")
                                else (urlparse(k).netloc.lower().removeprefix("www.") if k.startswith("http") else "other")
                            )
                            bucket = seen_by_domain.setdefault(dom, {"ok": 0, "other": 0})
                            if str(st).lower() == "ok":
                                bucket["ok"] += 1
                            else:
                                bucket["other"] += 1
                elif o["ext"] == ".jsonl":
                    parsed_lines = 0
                    for raw_ln in body.iter_lines(chunk_size=65536):
                        if not raw_ln:
                            continue
                        if layer == "silver":
                            silver_records_total += 1
                            d_stat["silver_disruptions"] += 1
                        elif layer == "bronze":
                            bronze_records_total += 1
                            d_stat["bronze_articles"] += 1
                        elif layer == "raw_streams":
                            raw_articles_total += 1
                            d_stat["raw_articles"] += 1
                        elif layer == "crowd":
                            crowd_pings_total += 1
                            d_stat["crowd_pings"] += 1

                        # Parse full JSON attributes on up to 3500 lines per huge file to keep R2 analytics fast
                        if parsed_lines < 3500:
                            parsed_lines += 1
                            try:
                                rec = json.loads(raw_ln.decode("utf-8", errors="replace"))
                            except ValueError:
                                continue
                            if layer == "silver":
                                for ev in rec.get("event_types") or []:
                                    event_counts[str(ev)] += 1
                                for loc in rec.get("locations") or []:
                                    area_counts[str(loc)] += 1
                            elif layer == "bronze":
                                src = rec.get("source")
                                if src:
                                    source_counts[str(src)] += 1
                                lng = (rec.get("lang") or rec.get("language") or "unknown").lower()
                                lang_counts[lng] += 1
                                total_words += int(
                                    rec.get("word_count") or len(str(rec.get("body") or "").split())
                                )
                            elif layer == "raw_streams":
                                src = rec.get("source")
                                if src:
                                    raw_source_counts[str(src)] += 1
                                lng = (rec.get("lang") or rec.get("language") or "unknown").lower()
                                raw_lang_counts[lng] += 1
                                raw_total_words += int(
                                    rec.get("word_count") or len(str(rec.get("body") or "").split())
                                )
            except Exception:
                continue

        if bronze_records_total == 0 and raw_articles_total > 0:
            source_counts = raw_source_counts
            lang_counts = raw_lang_counts
            total_words = raw_total_words
        effective_articles = bronze_records_total or raw_articles_total

        # Sort archives newest first
        archives_list.sort(key=lambda a: (a["last_modified"], a["name"]), reverse=True)
        seen_top = sorted(
            [{"domain": dom, "ok": v["ok"], "other": v["other"], "total": v["ok"] + v["other"]} for dom, v in seen_by_domain.items()],
            key=lambda x: x["total"],
            reverse=True,
        )[:25]

        return {
            "generated_at": now_dhaka().isoformat(),
            "scan_duration_ms": int(round((time.monotonic() - t0) * 1000)),
            "truncated": truncated,
            "files_scanned": files_scanned,
            "total_files": len(objs),
            "bytes_scanned": bytes_scanned,
            "summary": {
                "raw_articles": raw_articles_total,
                "bronze_articles": bronze_records_total,
                "silver_disruptions": silver_records_total,
                "gold_clusters": gold_clusters_total,
                "gold_confirmed_multi_source": gold_confirmed_total,
                "total_words": total_words,
                "avg_words_per_article": round(total_words / effective_articles, 1) if effective_articles else 0.0,
                "distinct_sources": len(source_counts),
                "distinct_areas": len(area_counts),
                "seen_urls_total": seen_urls_total,
                "archive_txt_count": len(archives_list),
                "crowd_pings_total": crowd_pings_total,
                "crowd_tracked_areas": crowd_tracked_areas,
            },
            "veracity_tiers": dict(veracity_tiers),
            "by_language": [{"lang": k, "count": v} for k, v in lang_counts.most_common()],
            "by_event_type": [{"event_type": k, "count": v} for k, v in event_counts.most_common(15)],
            "by_area": [{"area": k, "count": v} for k, v in area_counts.most_common(20)],
            "by_source": [{"source": k, "count": v} for k, v in source_counts.most_common(25)],
            "by_date": sorted(daily_stats.values(), key=lambda x: x["date"], reverse=True),
            "seen_urls_by_domain": seen_top,
            "archives": archives_list,
        }

    def build_r2_zip_tempfile(self, prefix: str = "") -> tuple[Any, str, int, int]:
        """
        Streams R2 objects matching prefix (or entire bucket when prefix=='') into a disk-backed
        TemporaryFile ZIP archive preserving exact folder structure (< 15 MB RAM).
        Returns (tmp_file, filename, file_count, zip_size_bytes).
        """
        s3 = self._get_s3_client()
        objs = self.list_r2_objects(prefix=prefix)
        total_raw_bytes = sum(o["size"] for o in objs)
        if total_raw_bytes > MAX_ZIP_SOURCE_BYTES:
            raise ValueError(
                f"Selected folder is {total_raw_bytes / (1024**2):.1f} MB (exceeds {MAX_ZIP_SOURCE_BYTES // (1024**2)} MB single-ZIP limit). "
                "Use 'Save All Folders to PC Folder' or download per-subfolder .zip batches."
            )
        clean_prefix = prefix.strip("/")
        slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", clean_prefix) if clean_prefix else "all_folders"
        ts = now_dhaka().strftime("%Y%m%d_%H%M%S")
        zip_name = f"bigwarn_r2_{slug}_{ts}.zip"

        tmp_f = tempfile.TemporaryFile()
        written = 0
        try:
            with zipfile.ZipFile(tmp_f, mode="w", compression=zipfile.ZIP_DEFLATED, compresslevel=1) as zf:
                for o in objs:
                    key = o["key"]
                    arcname = key.lstrip("/")
                    resp = s3.get_object(Bucket=settings.s3_bucket, Key=key)
                    body = resp["Body"]
                    with zf.open(arcname, mode="w", force_zip64=True) as dst:
                        while True:
                            chunk = body.read(65536)
                            if not chunk:
                                break
                            dst.write(chunk)
                    written += 1
            zip_size = tmp_f.tell()
            tmp_f.seek(0)
            return tmp_f, zip_name, written, zip_size
        except Exception:
            tmp_f.close()
            raise

    def get_r2_object_stream(self, key: str) -> tuple[Any, str, int, str]:
        """Returns (StreamingBody, filename, content_length, content_type) for a single R2 object."""
        s3 = self._get_s3_client()
        clean_key = key.lstrip("/")
        resp = s3.get_object(Bucket=settings.s3_bucket, Key=clean_key)
        return (
            resp["Body"],
            Path(clean_key).name,
            int(resp.get("ContentLength") or 0),
            str(resp.get("ContentType") or "application/octet-stream"),
        )

    def generate_r2_presigned_urls(self, prefix: str = "", expires_in: int = 900) -> list[dict[str, Any]]:
        """Generates short-lived read-only presigned GET URLs for direct CDN/browser downloads."""
        s3 = self._get_s3_client()
        objs = self.list_r2_objects(prefix=prefix)
        out: list[dict[str, Any]] = []
        for o in objs:
            url = s3.generate_presigned_url(
                "get_object",
                Params={"Bucket": settings.s3_bucket, "Key": o["key"]},
                ExpiresIn=expires_in,
            )
            out.append({
                "key": o["key"],
                "name": o["name"],
                "size": o["size"],
                "url": url,
            })
        return out

    def enable_r2_cors(self) -> dict[str, Any]:
        """Configures permissive GET/HEAD CORS on the R2 bucket so browser direct downloads work."""
        s3 = self._get_s3_client()
        cors_cfg = {
            "CORSRules": [
                {
                    "AllowedHeaders": ["*"],
                    "AllowedMethods": ["GET", "HEAD"],
                    "AllowedOrigins": ["*"],
                    "ExposeHeaders": ["Content-Length", "Content-Disposition", "ETag"],
                    "MaxAgeSeconds": 3600,
                }
            ]
        }
        s3.put_bucket_cors(Bucket=settings.s3_bucket, CORSConfiguration=cors_cfg)
        return {"ok": True, "bucket": settings.s3_bucket, "cors_configured": True}

    def purge_r2_objects(self, prefix: str = "") -> dict[str, Any]:
        """
        Batch-deletes ALL objects matching prefix (or entire bucket if prefix=='')
        in chunks of 1,000 keys so Cloudflare R2 returns cleanly to 0 bytes.
        """
        s3 = self._get_s3_client()
        objs = self.list_r2_objects(prefix=prefix)
        deleted_count = 0
        freed_bytes = sum(o["size"] for o in objs)
        keys = [{"Key": o["key"]} for o in objs]

        for i in range(0, len(keys), 1000):
            batch = keys[i : i + 1000]
            resp = s3.delete_objects(Bucket=settings.s3_bucket, Delete={"Objects": batch, "Quiet": True})
            errors = resp.get("Errors") or []
            if errors:
                raise RuntimeError(f"R2 delete error: {errors[0]}")
            deleted_count += len(batch)

        remaining = self.list_r2_objects(prefix=prefix)
        if not prefix.strip("/"):
            self.last_sync_at = None
            self.last_sync_status = "R2_BUCKET_RESET_TO_ZERO"
            self.last_error = None

        return {
            "bucket": settings.s3_bucket,
            "prefix": prefix or "(all)",
            "deleted_count": deleted_count,
            "freed_bytes": freed_bytes,
            "remaining_objects": len(remaining),
            "remaining_bytes": sum(o["size"] for o in remaining),
        }

    def _upload_to_azure(self, items: list[tuple[str, Path, str]]) -> None:
        if settings.azure_storage_sas_url:
            base_url, _, sas_token = settings.azure_storage_sas_url.partition("?")
            base_url = base_url.rstrip("/")
            for remote_key, local_path, content_type in items:
                if not local_path.exists():
                    continue
                target_url = f"{base_url}/{remote_key}?{sas_token}"
                payload = local_path.read_bytes()
                req = urllib.request.Request(
                    target_url,
                    data=payload,
                    method="PUT",
                    headers={
                        "x-ms-blob-type": "BlockBlob",
                        "Content-Type": content_type,
                        "Content-Length": str(len(payload)),
                    },
                )
                with urllib.request.urlopen(req, timeout=15) as resp:
                    _ = resp.status
            return

        from azure.storage.blob import BlobServiceClient  # type: ignore

        if settings.azure_storage_connection_string:
            client = BlobServiceClient.from_connection_string(settings.azure_storage_connection_string)
        else:
            account_url = f"https://{settings.azure_storage_account}.blob.core.windows.net"
            client = BlobServiceClient(account_url=account_url, credential=settings.azure_storage_key)

        container_client = client.get_container_client(settings.azure_container)
        for remote_key, local_path, _ in items:
            if not local_path.exists():
                continue
            with open(local_path, "rb") as data:
                container_client.upload_blob(name=remote_key, data=data, overwrite=True)

    def _upload_to_s3(self, items: list[tuple[str, Path, str]]) -> None:
        s3 = self._get_s3_client()
        for remote_key, local_path, content_type in items:
            if not local_path.exists():
                continue
            s3.upload_file(
                str(local_path),
                settings.s3_bucket,
                remote_key,
                ExtraArgs={"ContentType": content_type},
            )


cloud_connector = CloudLakehouseConnector()
