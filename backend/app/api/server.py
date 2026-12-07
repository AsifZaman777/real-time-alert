"""
REST & Stream API Server for the BigWarn Platform.
Serves CORS-enabled endpoints for the Next.js Browser + Mobile Edge PWA Frontend,
as well as the standalone embedded debug dashboard.
"""
from __future__ import annotations

import argparse
import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT_DIR = Path(__file__).resolve().parents[3]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from backend.app.core.config import settings  # noqa: E402
from backend.app.services.crowd_service import crowd_service  # noqa: E402
from backend.app.services.r2_archive_service import R2ArchiveService, start_r2_archive_worker  # noqa: E402
from backend.app.services.stream_service import DAY_RE, StreamService  # noqa: E402
from backend.ingestion.sources.registry import get_all_sources_metadata  # noqa: E402
from backend.lakehouse.elt.cloud_lakehouse import cloud_connector  # noqa: E402


def make_api_handler(service: StreamService, archive_service: R2ArchiveService | None = None):
    class ApiHandler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            print(f"[BigWarn API] {self.client_address[0]} - {format % args}")

        def _send(self, code: int, body: bytes, ctype: str) -> None:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Admin-Key")
            self.end_headers()
            self.wfile.write(body)

        def _is_authorized(self, q: dict[str, list[str]]) -> bool:
            expected = settings.feed_access_token
            if not expected:
                return True
            auth = self.headers.get("Authorization", "")
            if auth.startswith("Bearer ") and auth[7:].strip() == expected:
                return True
            if (q.get("token") or [""])[0] == expected:
                return True
            return False

        def do_OPTIONS(self):
            self._send(204, b"", "text/plain")

        def do_DELETE(self):
            u = urlparse(self.path)
            q = parse_qs(u.query)
            path = u.path.rstrip("/") or "/"
            if not self._is_authorized(q):
                self._json({"error": "unauthorized"}, code=401)
                return
            if path in ("/api/admin/r2/purge", "/api/v1/admin/r2/purge"):
                self._handle_r2_purge()
            else:
                self._send(404, b"not found", "text/plain")

        def _json(self, obj, code: int = 200) -> None:
            self._send(
                code,
                json.dumps(obj, ensure_ascii=False).encode("utf-8"),
                "application/json; charset=utf-8",
            )

        def do_GET(self):
            u = urlparse(self.path)
            q = parse_qs(u.query)
            path = u.path.rstrip("/") or "/"

            if path in ("/", "/index.html", "/api/health", "/api/v1/health"):
                self._json({"status": "ok", "service": settings.app_name, "version": settings.version})
                return

            if not self._is_authorized(q):
                self._json({"error": "unauthorized"}, code=401)
                return

            if path in ("/api/days", "/api/v1/days"):
                self._json({"today": service.today_str(), "days": service.list_days()})
            elif path in ("/api/items", "/api/v1/items"):
                day = (q.get("date") or [service.today_str()])[0]
                if not DAY_RE.match(day):
                    return self._send(400, b"bad date", "text/plain")
                try:
                    after = max(0, int((q.get("after") or ["0"])[0]))
                except ValueError:
                    after = 0
                total, items = service.read_items(day, after)
                self._json({"date": day, "total": total, "items": items})
            elif path in ("/api/debug", "/api/v1/debug"):
                day = (q.get("date") or [service.today_str()])[0]
                if not DAY_RE.match(day):
                    return self._send(400, b"bad date", "text/plain")
                self._json(service.read_debug_info(day))
            elif path in ("/api/sources", "/api/v1/sources"):
                self._json({"total": 45, "sources": get_all_sources_metadata()})
            elif path in ("/api/lakehouse", "/api/v1/lakehouse"):
                day = (q.get("date") or ["latest"])[0]
                if day not in ("latest", "48h") and not DAY_RE.match(day):
                    return self._send(400, b"bad date", "text/plain")
                self._json(service.get_lakehouse_elt(day))
            elif path in ("/api/cities", "/api/v1/cities"):
                day = (q.get("date") or ["latest"])[0]
                if day not in ("latest", "48h") and not DAY_RE.match(day):
                    return self._send(400, b"bad date", "text/plain")
                self._json(service.get_available_cities(day))
            elif path in ("/api/alerts/map", "/api/v1/alerts/map"):
                day = (q.get("date") or ["latest"])[0]
                if day not in ("latest", "48h") and not DAY_RE.match(day):
                    return self._send(400, b"bad date", "text/plain")
                city = (q.get("city") or [None])[0]
                self._json(service.get_map_alerts(day, city=city))
            elif path in ("/api/alerts/route", "/api/v1/alerts/route"):
                day = (q.get("date") or ["latest"])[0]
                if day not in ("latest", "48h") and not DAY_RE.match(day):
                    return self._send(400, b"bad date", "text/plain")
                try:
                    cur_lat = float((q.get("cur_lat") or ["23.7461"])[0])
                    cur_lon = float((q.get("cur_lon") or ["90.3742"])[0])
                    dest_lat = float((q.get("dest_lat") or ["23.7330"])[0])
                    dest_lon = float((q.get("dest_lon") or ["90.4172"])[0])
                    radius_km = float((q.get("radius_km") or ["2.5"])[0])
                except ValueError:
                    return self._send(400, b"bad coordinates", "text/plain")
                todo = (q.get("todo") or [""])[0]
                include_map = (q.get("include_map") or ["0"])[0] in ("1", "true", "yes")
                city = (q.get("city") or [None])[0]
                self._json(
                    service.get_route_alerts(
                        day=day,
                        cur_lat=cur_lat,
                        cur_lon=cur_lon,
                        dest_lat=dest_lat,
                        dest_lon=dest_lon,
                        todo=todo,
                        radius_km=radius_km,
                        include_map=include_map,
                        city=city,
                    )
                )
            elif path in ("/api/archive/48h", "/api/v1/archive/48h"):
                archive_dir = service.lakehouse.archive_48h_dir
                txt_files = sorted(archive_dir.glob("*.txt"), reverse=True)
                if txt_files and (q.get("format") or [""])[0] == "txt":
                    return self._send(200, txt_files[0].read_bytes(), "text/plain; charset=utf-8")
                self._json({
                    "archive_dir": str(archive_dir),
                    "files": [{"name": p.name, "bytes": p.stat().st_size} for p in sorted(archive_dir.glob("*"), reverse=True)],
                })
            elif path in ("/api/archive/status", "/api/v1/archive/status"):
                self._json(archive_service.get_status() if archive_service else {"r2_configured": False})
            elif path in ("/api/stream/alerts", "/api/v1/stream/alerts"):
                self._handle_sse_alerts(q)
            elif path in ("/api/stream/feed", "/api/v1/stream/feed", "/feed"):
                self._handle_public_feed(q)
            elif path in ("/api/feed.rss", "/api/v1/feed.rss", "/feed.rss"):
                self._handle_public_feed(q, default_format="rss", default_layer="gold")
            elif path in ("/api/feed.jsonl", "/api/v1/feed.jsonl", "/feed.jsonl"):
                self._handle_public_feed(q, default_format="ndjson", default_layer="silver")
            elif path in ("/api/stream/live", "/api/v1/stream/live"):
                self._handle_public_feed(q, default_format="sse", default_layer="silver")
            elif path in ("/api/crowd/heatmap", "/api/v1/crowd/heatmap"):
                self._json(crowd_service.get_live_crowd_snapshot())
            elif path in ("/api/crowd/analytics", "/api/v1/crowd/analytics"):
                self._json(crowd_service.get_crowd_analytics())
            elif path in ("/api/crowd/export", "/api/v1/crowd/export"):
                day = (q.get("date") or [""])[0]
                if day and day.lower() != "all" and not DAY_RE.match(day):
                    return self._send(400, b"bad date", "text/plain")
                area_filter = (q.get("area") or [""])[0]
                fmt = (q.get("format") or ["jsonl"])[0]
                payload_bytes, ctype, filename = crowd_service.export_primary_telemetry(
                    day=day or None,
                    area=area_filter or None,
                    fmt=fmt,
                )
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
                self.send_header("Content-Length", str(len(payload_bytes)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Expose-Headers", "Content-Disposition, Content-Length")
                self.end_headers()
                self.wfile.write(payload_bytes)
            elif path in ("/api/crowd/ping", "/api/v1/crowd/ping"):
                try:
                    device_id = (q.get("device_id") or [""])[0]
                    device_label = (q.get("device_label") or [""])[0]
                    lat = float((q.get("lat") or ["0"])[0])
                    lon = float((q.get("lon") or ["0"])[0])
                    speed_kmh = float((q.get("speed_kmh") or ["0"])[0])
                    accuracy_m = float((q.get("accuracy_m") or ["20"])[0])
                    network_type = (q.get("network_type") or ["NATIVE_MULTI_RADIO"])[0]
                    ble_count = int((q.get("ble_count") or ["0"])[0])
                    ble_static = int((q["ble_static_count"])[0]) if "ble_static_count" in q else None
                    ble_moving = int((q["ble_moving_count"])[0]) if "ble_moving_count" in q else None
                    bt_classic_count = int((q.get("bt_classic_count") or ["0"])[0])
                    wifi_mobile_count = int((q.get("wifi_mobile_count") or ["0"])[0])
                    wifi_hotspot_count = int((q.get("wifi_hotspot_count") or ["0"])[0])
                    wifi_p2p_count = int((q.get("wifi_p2p_count") or ["0"])[0])
                    wifi_lan_count = int((q.get("wifi_lan_count") or ["0"])[0])
                    wifi_ap_count = int((q.get("wifi_ap_count") or ["0"])[0])
                    wifi_static = int((q["wifi_static_count"])[0]) if "wifi_static_count" in q else None
                    wifi_moving = int((q["wifi_moving_count"])[0]) if "wifi_moving_count" in q else None
                    cell_rsrp_dbm = int((q.get("cell_rsrp_dbm") or ["-85"])[0])
                    cell_rsrq_db = int((q.get("cell_rsrq_db") or ["-9"])[0])
                    cell_load_percent = int((q.get("cell_load_percent") or ["0"])[0])
                    cell_tower_count = int((q.get("cell_tower_count") or ["0"])[0])
                    cell_network_type = (q.get("cell_network_type") or ["4G_LTE"])[0]
                    filtered_routers_count = int((q.get("filtered_routers_count") or ["0"])[0])
                    filtered_audio_count = int((q.get("filtered_audio_count") or ["0"])[0])
                    filtered_other_count = int((q.get("filtered_other_count") or ["0"])[0])
                    detected_models = [s.strip() for s in (q.get("detected_models") or [""])[0].split(",") if s.strip()][:24]
                    avg_rssi_dbm = int((q.get("avg_rssi_dbm") or ["-65"])[0])
                    scan_radius_m = int((q.get("scan_radius_m") or ["50"])[0])
                except ValueError:
                    return self._json({"status": "rejected", "verified": False, "reason": "invalid_params"}, code=400)
                self._json(
                    crowd_service.record_verified_ping(
                        device_id=device_id,
                        device_label=device_label,
                        lat=lat,
                        lon=lon,
                        speed_kmh=speed_kmh,
                        accuracy_m=accuracy_m,
                        network_type=network_type,
                        ble_count=ble_count,
                        ble_static_count=ble_static,
                        ble_moving_count=ble_moving,
                        bt_classic_count=bt_classic_count,
                        wifi_mobile_count=wifi_mobile_count,
                        wifi_hotspot_count=wifi_hotspot_count,
                        wifi_p2p_count=wifi_p2p_count,
                        wifi_lan_count=wifi_lan_count,
                        wifi_ap_count=wifi_ap_count,
                        filtered_routers_count=filtered_routers_count,
                        filtered_audio_count=filtered_audio_count,
                        filtered_other_count=filtered_other_count,
                        detected_models=detected_models,
                        wifi_static_count=wifi_static,
                        wifi_moving_count=wifi_moving,
                        cell_rsrp_dbm=cell_rsrp_dbm,
                        cell_rsrq_db=cell_rsrq_db,
                        cell_load_percent=cell_load_percent,
                        cell_tower_count=cell_tower_count,
                        cell_network_type=cell_network_type,
                        avg_rssi_dbm=avg_rssi_dbm,
                        scan_radius_m=scan_radius_m,
                    )
                )
            elif path in ("/api/crowd/report", "/api/v1/crowd/report"):
                self._json({"status": "ok"})
            elif path in ("/api/crowd/vote", "/api/v1/crowd/vote"):
                self._json({"status": "ok"})
            elif path in ("/api/admin/r2/overview", "/api/v1/admin/r2/overview"):
                try:
                    self._json(cloud_connector.get_r2_overview())
                except Exception as exc:
                    self._json({"configured": False, "error": str(exc)}, code=500)
            elif path in ("/api/admin/r2/analytics", "/api/v1/admin/r2/analytics"):
                try:
                    self._json(cloud_connector.compute_r2_analytics())
                except Exception as exc:
                    self._json({"error": str(exc)}, code=500)
            elif path in ("/api/admin/r2/presign-batch", "/api/v1/admin/r2/presign-batch"):
                prefix = (q.get("prefix") or [""])[0]
                try:
                    items = cloud_connector.generate_r2_presigned_urls(prefix=prefix)
                    self._json({"bucket": settings.s3_bucket, "prefix": prefix or "", "count": len(items), "items": items})
                except Exception as exc:
                    self._json({"error": str(exc)}, code=500)
            elif path in ("/api/admin/r2/download-zip", "/api/v1/admin/r2/download-zip"):
                prefix = (q.get("prefix") or [""])[0]
                self._handle_r2_download_zip(prefix)
            elif path in ("/api/admin/r2/download-file", "/api/v1/admin/r2/download-file"):
                key = (q.get("key") or [""])[0]
                if not key:
                    return self._send(400, b"missing key", "text/plain")
                self._handle_r2_download_file(key)
            else:
                self._send(404, b"not found", "text/plain")

        def _handle_r2_download_zip(self, prefix: str) -> None:
            tmp_f = None
            try:
                tmp_f, zip_name, file_count, zip_size = cloud_connector.build_r2_zip_tempfile(prefix=prefix)
                self.send_response(200)
                self.send_header("Content-Type", "application/zip")
                self.send_header("Content-Disposition", f'attachment; filename="{zip_name}"')
                self.send_header("Content-Length", str(zip_size))
                self.send_header("X-R2-File-Count", str(file_count))
                self.send_header("Cache-Control", "no-store")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Expose-Headers", "Content-Disposition, Content-Length, X-R2-File-Count")
                self.end_headers()
                while True:
                    chunk = tmp_f.read(65536)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            except ValueError as exc:
                self._json({"error": str(exc)}, code=413)
            except Exception as exc:
                self._json({"error": str(exc)}, code=500)
            finally:
                if tmp_f is not None:
                    try:
                        tmp_f.close()
                    except Exception:
                        pass

        def _handle_r2_download_file(self, key: str) -> None:
            body = None
            try:
                body, fname, length, ctype = cloud_connector.get_r2_object_stream(key)
                self.send_response(200)
                self.send_header("Content-Type", ctype or "application/octet-stream")
                self.send_header("Content-Disposition", f'attachment; filename="{fname}"')
                if length > 0:
                    self.send_header("Content-Length", str(length))
                self.send_header("Cache-Control", "no-store")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Expose-Headers", "Content-Disposition, Content-Length")
                self.end_headers()
                while True:
                    chunk = body.read(65536)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            except Exception as exc:
                self._json({"error": str(exc)}, code=404 if "NoSuchKey" in str(exc) else 500)
            finally:
                if body is not None and hasattr(body, "close"):
                    try:
                        body.close()
                    except Exception:
                        pass

        def _handle_r2_purge(self) -> None:
            if settings.admin_secret:
                provided = (self.headers.get("X-Admin-Key") or "").strip()
                if provided != settings.admin_secret:
                    return self._json({"error": "Unauthorized: invalid X-Admin-Key"}, code=401)
            try:
                clen = int(self.headers.get("Content-Length") or "0")
                raw = self.rfile.read(min(clen, 65536)) if clen > 0 else b"{}"
                payload = json.loads(raw.decode("utf-8")) if raw.strip() else {}
            except (ValueError, UnicodeDecodeError):
                return self._json({"error": "Invalid JSON body"}, code=400)

            confirm = str(payload.get("confirm") or "")
            prefix = str(payload.get("prefix") or "")
            clear_local = bool(payload.get("clear_local", not bool(prefix.strip("/"))))
            if confirm not in ("DELETE_ALL_R2_DATA", "DELETE_FOLDER_R2_DATA"):
                return self._json({"error": "Missing confirmation phrase"}, code=400)

            try:
                result = cloud_connector.purge_r2_objects(prefix=prefix)
                cleared_local = service.reset_local_stream_data() if clear_local else 0
                result["cleared_local_files"] = cleared_local
                self._json(result)
            except Exception as exc:
                self._json({"error": str(exc)}, code=500)

        def do_POST(self):
            u = urlparse(self.path)
            q = parse_qs(u.query)
            path = u.path.rstrip("/") or "/"
            if path in ("/api/admin/r2/purge", "/api/v1/admin/r2/purge"):
                if not self._is_authorized(q):
                    return self._json({"error": "unauthorized"}, code=401)
                return self._handle_r2_purge()
            if path in ("/api/admin/r2/enable-cors", "/api/v1/admin/r2/enable-cors"):
                if not self._is_authorized(q):
                    return self._json({"error": "unauthorized"}, code=401)
                try:
                    return self._json(cloud_connector.enable_r2_cors())
                except Exception as exc:
                    return self._json({"error": str(exc)}, code=500)
            if path in ("/api/crowd/ping", "/api/v1/crowd/ping"):
                try:
                    length = int(self.headers.get("Content-Length") or "0")
                    body = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
                    res = crowd_service.record_verified_ping(
                        device_id=str(body.get("device_id") or ""),
                        device_label=str(body.get("device_label") or ""),
                        lat=float(body.get("lat") or 0.0),
                        lon=float(body.get("lon") or 0.0),
                        speed_kmh=float(body.get("speed_kmh") or 0.0),
                        accuracy_m=float(body.get("accuracy_m") or 20.0),
                        network_type=str(body.get("network_type") or "NATIVE_MULTI_RADIO"),
                        ble_count=int(body["ble_count"]) if "ble_count" in body and body["ble_count"] is not None else 0,
                        ble_static_count=int(body["ble_static_count"]) if "ble_static_count" in body and body["ble_static_count"] is not None else None,
                        ble_moving_count=int(body["ble_moving_count"]) if "ble_moving_count" in body and body["ble_moving_count"] is not None else None,
                        bt_classic_count=int(body["bt_classic_count"]) if "bt_classic_count" in body and body["bt_classic_count"] is not None else 0,
                        wifi_mobile_count=int(body["wifi_mobile_count"]) if "wifi_mobile_count" in body and body["wifi_mobile_count"] is not None else 0,
                        wifi_hotspot_count=int(body["wifi_hotspot_count"]) if "wifi_hotspot_count" in body and body["wifi_hotspot_count"] is not None else 0,
                        wifi_p2p_count=int(body["wifi_p2p_count"]) if "wifi_p2p_count" in body and body["wifi_p2p_count"] is not None else 0,
                        wifi_lan_count=int(body["wifi_lan_count"]) if "wifi_lan_count" in body and body["wifi_lan_count"] is not None else 0,
                        wifi_ap_count=int(body["wifi_ap_count"]) if "wifi_ap_count" in body and body["wifi_ap_count"] is not None else 0,
                        filtered_routers_count=int(body["filtered_routers_count"]) if "filtered_routers_count" in body and body["filtered_routers_count"] is not None else 0,
                        filtered_audio_count=int(body["filtered_audio_count"]) if "filtered_audio_count" in body and body["filtered_audio_count"] is not None else 0,
                        filtered_other_count=int(body["filtered_other_count"]) if "filtered_other_count" in body and body["filtered_other_count"] is not None else 0,
                        detected_models=[str(x)[:64] for x in (body.get("detected_models") or [])][:24] if isinstance(body.get("detected_models"), list) else [],
                        wifi_static_count=int(body["wifi_static_count"]) if "wifi_static_count" in body and body["wifi_static_count"] is not None else None,
                        wifi_moving_count=int(body["wifi_moving_count"]) if "wifi_moving_count" in body and body["wifi_moving_count"] is not None else None,
                        cell_rsrp_dbm=int(body.get("cell_rsrp_dbm") or -85),
                        cell_rsrq_db=int(body.get("cell_rsrq_db") or -9),
                        cell_load_percent=int(body.get("cell_load_percent") or 0),
                        cell_tower_count=int(body.get("cell_tower_count") or 0),
                        cell_network_type=str(body.get("cell_network_type") or "4G_LTE"),
                        avg_rssi_dbm=int(body.get("avg_rssi_dbm") or -65),
                        scan_radius_m=int(body.get("scan_radius_m") or 50),
                    )
                    if res.get("status") == "ok":
                        res["snapshot"] = crowd_service.get_live_crowd_snapshot()
                    return self._json(res)
                except (ValueError, KeyError):
                    return self._json({"status": "rejected", "verified": False}, code=400)
            self._json({"status": "ok"})

        def _handle_public_feed(
            self,
            q: dict[str, list[str]],
            default_format: str = "json",
            default_layer: str = "gold",
        ) -> None:
            day = (q.get("date") or ["latest"])[0]
            layer = (q.get("layer") or [default_layer])[0]
            fmt = (q.get("format") or [default_format])[0].lower().strip()
            area = (q.get("area") or [None])[0]
            city = (q.get("city") or [None])[0]
            event_type = (q.get("event_type") or [None])[0]
            lang = (q.get("lang") or [None])[0]
            try:
                recent_hours = float(q["recent_hours"][0]) if "recent_hours" in q else None
                after = max(0, int((q.get("after") or ["0"])[0]))
                limit = max(1, min(1000, int((q.get("limit") or ["100"])[0])))
            except ValueError:
                return self._send(400, b"invalid query parameters", "text/plain")

            if fmt == "sse":
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Connection", "keep-alive")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()

                seen_ids: set[str] = set()
                try:
                    for _ in range(180):
                        feed_data = service.get_public_feed(
                            day=day,
                            layer=layer,
                            area=area,
                            city=city,
                            event_type=event_type,
                            lang=lang,
                            recent_hours=recent_hours,
                            after=0,
                            limit=limit,
                        )
                        emitted = 0
                        for item in feed_data.get("items", []):
                            uid = str(item.get("cluster_id") or item.get("url") or item.get("headline") or "")
                            if uid and uid not in seen_ids:
                                seen_ids.add(uid)
                                msg = f"event: {feed_data['layer']}_item\ndata: {json.dumps(item, ensure_ascii=False)}\n\n"
                                self.wfile.write(msg.encode("utf-8"))
                                emitted += 1
                        if emitted == 0:
                            self.wfile.write(b": keepalive\n\n")
                        self.wfile.flush()
                        time.sleep(3.0)
                except (BrokenPipeError, ConnectionResetError, OSError):
                    pass
                return

            feed_data = service.get_public_feed(
                day=day,
                layer=layer,
                area=area,
                city=city,
                event_type=event_type,
                lang=lang,
                recent_hours=recent_hours,
                after=after,
                limit=limit,
            )

            if fmt in ("ndjson", "jsonl"):
                lines = "\n".join(json.dumps(it, ensure_ascii=False) for it in feed_data.get("items", [])) + "\n"
                self._send(200, lines.encode("utf-8"), "application/x-ndjson; charset=utf-8")
            elif fmt in ("rss", "xml"):
                xml_str = service.format_rss_xml(feed_data)
                self._send(200, xml_str.encode("utf-8"), "application/rss+xml; charset=utf-8")
            else:
                self._json(feed_data)

        def _handle_sse_alerts(self, q: dict[str, list[str]]) -> None:
            day = (q.get("date") or ["latest"])[0]
            city = (q.get("city") or [None])[0]
            has_route = "cur_lat" in q and "cur_lon" in q and "dest_lat" in q and "dest_lon" in q
            try:
                cur_lat = float((q.get("cur_lat") or ["23.7461"])[0])
                cur_lon = float((q.get("cur_lon") or ["90.3742"])[0])
                dest_lat = float((q.get("dest_lat") or ["23.7330"])[0])
                dest_lon = float((q.get("dest_lon") or ["90.4172"])[0])
                radius_km = float((q.get("radius_km") or ["2.5"])[0])
            except ValueError:
                return self._send(400, b"bad coordinates", "text/plain")
            todo = (q.get("todo") or [""])[0]

            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()

            last_sig = None
            try:
                for _ in range(120):
                    if has_route:
                        payload = service.get_route_alerts(day, cur_lat, cur_lon, dest_lat, dest_lon, todo, radius_km, include_map=True, city=city)
                        event_name = "route_alerts"
                    else:
                        payload = service.get_map_alerts(day, city=city)
                        event_name = "map_alerts"

                    sig = (payload.get("date"), payload.get("layers", {}).get("bronze", {}).get("record_count"))
                    if sig != last_sig:
                        last_sig = sig
                        msg = f"event: {event_name}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"
                        self.wfile.write(msg.encode("utf-8"))
                    else:
                        self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
                    time.sleep(3.0)
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass

    return ApiHandler


def create_server(logdir: Path | None = None, port: int = settings.api_port, host: str = settings.api_host) -> ThreadingHTTPServer:
    service = StreamService(primary_logdir=logdir)
    archive_service = R2ArchiveService(logs_dir=service.primary_logdir)
    start_r2_archive_worker(archive_service, interval_seconds=3600)
    try:
        restored_crowd = cloud_connector.restore_crowd_from_cloud(
            crowd_service.crowd_dir, crowd_service.profiles_path
        )
        if restored_crowd > 0:
            crowd_service.reload_profiles()
    except Exception:
        pass
    # Pre-warm latest Medallion Lakehouse snapshot so first mobile request is instant
    try:
        snap = service.get_lakehouse_elt("latest")
        print(
            f"[BigWarn ELT] Warmed {snap['date']}: "
            f"Bronze={snap['layers']['bronze']['record_count']} -> "
            f"Silver={snap['layers']['silver']['record_count']} -> "
            f"Gold={snap['layers']['gold']['alert_clusters']} clusters"
        )
    except Exception as exc:
        print(f"[BigWarn ELT] Warmup skipped: {exc}")
    return ThreadingHTTPServer((host, port), make_api_handler(service, archive_service))


def start_api_in_thread(logdir: Path | None = None, port: int = settings.api_port) -> str:
    srv = create_server(logdir=logdir, port=port)
    threading.Thread(target=srv.serve_forever, daemon=True, name="bigwarn-api").start()
    return f"http://127.0.0.1:{port}"


def main():
    p = argparse.ArgumentParser(description="BigWarn Backend REST & Stream API Server")
    p.add_argument("--logs", default=str(settings.logs_dir), help="folder holding news_stream_YYYY-MM-DD.jsonl")
    p.add_argument("--port", type=int, default=settings.api_port)
    p.add_argument("--host", default=settings.api_host)
    a = p.parse_args()
    srv = create_server(Path(a.logs), port=a.port, host=a.host)
    print(f"BigWarn Backend API running on http://{a.host}:{a.port} (reading {Path(a.logs).resolve()}). Ctrl+C to stop.")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()

