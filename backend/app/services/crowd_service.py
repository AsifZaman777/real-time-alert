"""
Single-Phone Multi-Radio Surroundings & Traffic Detection Service for Bangladesh.

How It Works:
  1. When 1 or 2 people with the BigWarn mobile app are at a strike or road blockade,
     each open phone scans four hardware sensors:
       - Radio A: Bluetooth Low Energy (`ble_count`, 40m radius)
       - Radio B: Wi-Fi Mobile Peers & Hotspots (`wifi_mobile_count`, 50m radius —
         detects surrounding phones/vehicles even when they have Bluetooth turned OFF!)
       - Radio C: 4G/LTE Cell-Tower Sector Load (`cell_rsrp_dbm`, `cell_rsrq_db`,
         `cell_load_percent` — measures SIM-card saturation on the local cell tower)
       - Radio D: Hardware GPS Velocity (`speed_kmh` — measures whether traffic is
         STATIC / BLOCKED vs. MOVING)
  2. The server fuses all four hardware signals (`1 Self + BLE Peers + Wi-Fi Mobile Peers
     + Nearby Open App Phones within 50m`), enforces a strict 30-second live TTL, and
     determines the traffic & crowd state for both the Mobile Map HUD and Frontend Table.
"""
from __future__ import annotations

import csv
import io
import json
import math
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

try:
    from app.core.config import BACKEND_ROOT, now_dhaka
except ImportError:
    from backend.app.core.config import BACKEND_ROOT, now_dhaka

try:
    from ingestion.enrichment.taxonomy import AREA_METADATA
except ImportError:
    from backend.ingestion.enrichment.taxonomy import AREA_METADATA

# Geographic bounding box of Bangladesh
BD_MIN_LAT = 20.50
BD_MAX_LAT = 26.70
BD_MIN_LON = 88.00
BD_MAX_LON = 92.80

# Strict 30-second live TTL for opened app users (open apps ping every 6 seconds)
PING_TTL_SECONDS = 30.0
PROXIMITY_RADIUS_KM = 0.050  # 50 meters
STATIC_SPEED_THRESHOLD_KMH = 3.5
SLOW_SPEED_THRESHOLD_KMH = 10.0
PROFILE_FLUSH_INTERVAL_SEC = 15.0
R2_CROWD_SYNC_INTERVAL_SEC = 120.0
HISTOGRAM_MAX_DEVICES = 500
MAX_TRACKED_SCANNERS_PER_AREA = 500
CSV_EXPORT_COLUMNS = [
    "recorded_at",
    "day",
    "hour_dhaka",
    "weekday",
    "area",
    "city",
    "device_id",
    "device_label",
    "lat",
    "lon",
    "speed_kmh",
    "mobility_state",
    "total_crowd_around_me",
    "raw_ble_count",
    "bt_classic_count",
    "wifi_mobile_count",
    "wifi_hotspot_count",
    "wifi_p2p_count",
    "wifi_lan_count",
    "wifi_ap_count",
    "cell_load_percent",
    "cell_rsrp_dbm",
    "cell_rsrq_db",
    "filtered_routers_count",
    "filtered_audio_count",
    "filtered_other_count",
    "static_percent",
    "density_per_100m2",
    "peak_threshold",
    "exceeds_peak",
    "news_corroborated",
    "crowd_pattern",
]

MAJOR_URBAN_HUBS = {
    "Mirpur-10", "Motijheel", "Farmgate", "Shahbagh", "Gulistan",
    "New Market", "Karwan Bazar", "Jatrabari", "Mohakhali", "Uttara",
    "Paltan", "Chattogram", "Sadarghat", "Old Dhaka", "Gabtoli",
    "Sayedabad", "Science Lab", "Malibagh", "Rampura", "Badda",
    "Mohammadpur", "Dhanmondi", "Banani", "Gulshan", "Gazipur",
    "Narayanganj", "Sylhet", "Rajshahi", "Khulna", "Cumilla",
    "Bogura", "Mymensingh", "Rangpur", "Barishal", "Cox's Bazar",
}


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2) ** 2
    )
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


def snap_to_bangladesh_area(lat: float, lon: float, max_dist_km: float = 20.0) -> tuple[str, str, float]:
    best_area = "Dhaka"
    best_city = "Dhaka"
    best_dist = 999999.0
    for area, meta in AREA_METADATA.items():
        d = _haversine_km(lat, lon, float(meta["lat"]), float(meta["lon"]))
        if d < best_dist:
            best_dist = d
            best_area = area
            best_city = str(meta.get("city") or area)
    if best_dist <= max_dist_km:
        return best_area, best_city, round(best_dist, 2)
    return f"BD Sector ({lat:.2f}°N, {lon:.2f}°E)", "Bangladesh", round(best_dist, 2)


def classify_crowd_pattern(
    total_crowd: int,
    static_pct: int,
    speed_kmh: float,
    peak_threshold: int,
    cell_load_pct: int = 25,
) -> tuple[str, str]:
    is_dense = total_crowd >= peak_threshold or cell_load_pct >= 75
    is_very_dense = total_crowd >= int(peak_threshold * 1.45) or (total_crowd >= 15 and cell_load_pct >= 82)

    if static_pct >= 68 or speed_kmh < STATIC_SPEED_THRESHOLD_KMH:
        mobility_state = "STATIC"
        if is_very_dense:
            pattern = "Strike / Standstill Blockade (High Multi-Radio & Cell Density)"
        elif is_dense:
            pattern = "High-Density Static Crowd / Traffic Bottleneck"
        elif total_crowd >= 10:
            pattern = "Stationary Traffic Queue / Commuter Cluster"
        else:
            pattern = f"Localized Static Presence ({total_crowd} device{'s' if total_crowd != 1 else ''})"
    elif static_pct >= 42 or speed_kmh < SLOW_SPEED_THRESHOLD_KMH:
        mobility_state = "SLOW_MOVING"
        if is_dense:
            pattern = "Slow-Moving Procession / Congested Traffic Surge"
        else:
            pattern = "Slow Crawling Traffic Corridor"
    else:
        mobility_state = "MOVING"
        if is_dense:
            pattern = "High-Volume Moving Transit Flow"
        else:
            pattern = "Normal Free-Flowing Traffic"

    return mobility_state, pattern


def _histogram_percentile(histogram: dict[str, int], total_count: int, q: float) -> int:
    """Computes an exact integer percentile from a bucketed crowd-size frequency map."""
    if total_count <= 0 or not histogram:
        return 0
    target_rank = max(1, int(math.ceil(q * total_count)))
    cumulative = 0
    sorted_keys = sorted((int(k), int(v)) for k, v in histogram.items() if int(v) > 0)
    for bucket, freq in sorted_keys:
        cumulative += freq
        if cumulative >= target_rank:
            return bucket
    return sorted_keys[-1][0] if sorted_keys else 0


def _empty_area_profile(area: str, city: str, peak_threshold: int, now_iso: str) -> dict[str, Any]:
    return {
        "area": area,
        "city": city,
        "peak_threshold": peak_threshold,
        "sample_count": 0,
        "first_seen_iso": now_iso,
        "last_seen_iso": now_iso,
        "sum_total_crowd": 0,
        "sum_ble": 0,
        "sum_bt_classic": 0,
        "sum_wifi_mob": 0,
        "sum_wifi_ap": 0,
        "sum_cell_load": 0,
        "sum_speed_kmh": 0.0,
        "sum_static_pct": 0,
        "sum_density": 0.0,
        "sum_filtered_routers": 0,
        "sum_filtered_audio": 0,
        "sum_filtered_other": 0,
        "max_crowd": 0,
        "max_cell_load": 0,
        "exceeds_peak_count": 0,
        "static_samples": 0,
        "static_exceeds_count": 0,
        "uncorroborated_peak_count": 0,
        "corroborated_peak_count": 0,
        "unique_scanners": [],
        "crowd_histogram": {},
        "hourly_stats": {},
    }


def _score_area_profile(prof: dict[str, Any]) -> dict[str, Any]:
    """Derives busiest-area baselines and false-alert risk diagnostics for one area."""
    n = max(1, int(prof.get("sample_count", 0)))
    peak_threshold = max(1, int(prof.get("peak_threshold", 25)))
    avg_crowd = round(float(prof.get("sum_total_crowd", 0)) / n, 1)
    avg_ble = round(float(prof.get("sum_ble", 0)) / n, 1)
    avg_bt_classic = round(float(prof.get("sum_bt_classic", 0)) / n, 1)
    avg_wifi_mob = round(float(prof.get("sum_wifi_mob", 0)) / n, 1)
    avg_wifi_ap = round(float(prof.get("sum_wifi_ap", 0)) / n, 1)
    avg_cell_load = round(float(prof.get("sum_cell_load", 0)) / n, 1)
    avg_speed_kmh = round(float(prof.get("sum_speed_kmh", 0.0)) / n, 1)
    avg_static_pct = round(float(prof.get("sum_static_pct", 0)) / n, 1)
    avg_density = round(float(prof.get("sum_density", 0.0)) / n, 2)
    avg_routers = round(float(prof.get("sum_filtered_routers", 0)) / n, 1)
    avg_audio = round(float(prof.get("sum_filtered_audio", 0)) / n, 1)
    avg_other = round(float(prof.get("sum_filtered_other", 0)) / n, 1)
    avg_filtered_total = round(avg_routers + avg_audio + avg_other, 1)

    hist = prof.get("crowd_histogram") or {}
    p50_devices = _histogram_percentile(hist, int(prof.get("sample_count", 0)), 0.50)
    p90_devices = _histogram_percentile(hist, int(prof.get("sample_count", 0)), 0.90)
    max_devices = int(prof.get("max_crowd", 0))

    exceeds_peak_count = int(prof.get("exceeds_peak_count", 0))
    static_samples = int(prof.get("static_samples", 0))
    static_exceeds_count = int(prof.get("static_exceeds_count", 0))
    uncorr_count = int(prof.get("uncorroborated_peak_count", 0))
    corr_count = int(prof.get("corroborated_peak_count", 0))

    exceeds_rate = exceeds_peak_count / n
    static_exceeds_rate = static_exceeds_count / n
    static_sample_pct = round((static_samples / n) * 100.0, 1)
    uncorr_peak_ratio = (uncorr_count / exceeds_peak_count) if exceeds_peak_count > 0 else 0.0

    noise_ratio = avg_filtered_total / max(1.0, avg_crowd)
    noise_component = min(30.0, (avg_filtered_total / 25.0) * 18.0 + min(12.0, noise_ratio * 6.0))
    static_component = min(30.0, static_exceeds_rate * 40.0 + (avg_static_pct / 100.0) * (exceeds_rate * 15.0))
    uncorr_component = min(
        25.0,
        (uncorr_count / n) * 35.0 + (uncorr_peak_ratio * 15.0 if exceeds_peak_count >= 2 else 0.0),
    )
    baseline_excess = max(0.0, (p90_devices / peak_threshold) - 0.70)
    saturation_component = min(15.0, baseline_excess * 25.0)

    sample_confidence = min(1.0, (int(prof.get("sample_count", 0)) + 1) / 4.0)
    raw_score = noise_component + static_component + uncorr_component + saturation_component
    risk_score = int(round(max(0.0, min(100.0, raw_score * sample_confidence))))

    if risk_score >= 60:
        risk_tier = "HIGH"
    elif risk_score >= 32:
        risk_tier = "MODERATE"
    else:
        risk_tier = "LOW"

    reasons: list[str] = []
    if p90_devices >= int(peak_threshold * 0.85):
        reasons.append(
            f"Routine P90 baseline ({p90_devices} devices) approaches/exceeds default threshold ({peak_threshold})"
        )
    if static_exceeds_rate >= 0.30:
        reasons.append(
            f"Chronic static dwell ({int(round(static_exceeds_rate * 100))}% of scans stay static above peak)"
        )
    if uncorr_count >= 2 and uncorr_peak_ratio >= 0.60:
        reasons.append(
            f"Uncorroborated peak spikes ({uncorr_count}/{exceeds_peak_count} peaks occurred with no active news alert)"
        )
    if avg_filtered_total >= 10.0 or noise_ratio >= 1.25:
        reasons.append(
            f"Heavy ambient router/audio clutter (~{avg_filtered_total:.1f} filtered devices per scan)"
        )
    if not reasons:
        reasons.append("Normal transient traffic pattern within baseline bounds")

    suggested_threshold = min(
        200,
        max(
            peak_threshold,
            int(math.ceil(max(p90_devices * 1.25, avg_crowd + 12.0)))
            if risk_score >= 32
            else peak_threshold,
        ),
    )

    hourly_raw = prof.get("hourly_stats") or {}
    hourly_profile: list[dict[str, Any]] = []
    peak_hour_dhaka: int | None = None
    best_hour_avg = -1.0
    for h in range(24):
        key = f"{h:02d}"
        slot = hourly_raw.get(key)
        if not isinstance(slot, dict) or int(slot.get("count", 0)) <= 0:
            continue
        hc = int(slot["count"])
        h_avg = round(float(slot.get("sum_crowd", 0)) / hc, 1)
        h_cell = round(float(slot.get("sum_cell_load", 0)) / hc, 1)
        h_static_pct = round((int(slot.get("static_count", 0)) / hc) * 100.0, 1)
        hourly_profile.append(
            {
                "hour": h,
                "label": f"{key}:00",
                "samples": hc,
                "avg_devices": h_avg,
                "max_devices": int(slot.get("max_crowd", 0)),
                "avg_cell_load": h_cell,
                "static_pct": h_static_pct,
                "exceeds_count": int(slot.get("exceeds_count", 0)),
            }
        )
        if h_avg > best_hour_avg:
            best_hour_avg = h_avg
            peak_hour_dhaka = h

    return {
        "area": prof.get("area"),
        "city": prof.get("city"),
        "sample_count": int(prof.get("sample_count", 0)),
        "unique_scanners_count": len(prof.get("unique_scanners") or []),
        "first_seen_iso": prof.get("first_seen_iso"),
        "last_seen_iso": prof.get("last_seen_iso"),
        "peak_threshold": peak_threshold,
        "suggested_adaptive_threshold": suggested_threshold,
        "avg_devices": avg_crowd,
        "p50_devices": p50_devices,
        "p90_devices": p90_devices,
        "max_devices": max_devices,
        "avg_ble_peers": avg_ble,
        "avg_bt_classic": avg_bt_classic,
        "avg_wifi_mobile": avg_wifi_mob,
        "avg_wifi_ap": avg_wifi_ap,
        "avg_cell_load_percent": avg_cell_load,
        "max_cell_load_percent": int(prof.get("max_cell_load", 0)),
        "avg_speed_kmh": avg_speed_kmh,
        "avg_static_percent": avg_static_pct,
        "static_sample_percent": static_sample_pct,
        "avg_density_per_100m2": avg_density,
        "avg_filtered_routers": avg_routers,
        "avg_filtered_audio": avg_audio,
        "avg_filtered_other": avg_other,
        "avg_filtered_devices": avg_filtered_total,
        "exceeds_peak_count": exceeds_peak_count,
        "exceeds_peak_percent": round(exceeds_rate * 100.0, 1),
        "uncorroborated_peak_count": uncorr_count,
        "corroborated_peak_count": corr_count,
        "false_alert_risk_score": risk_score,
        "false_alert_risk_tier": risk_tier,
        "false_alert_reasons": reasons,
        "peak_hour_dhaka": peak_hour_dhaka,
        "hourly_profile": hourly_profile,
    }


class CrowdIntelligenceService:
    def __init__(
        self,
        storage_path: Path | None = None,
        crowd_dir: Path | None = None,
        profiles_path: Path | None = None,
        enable_cloud_sync: bool = True,
    ) -> None:
        self._lock = threading.Lock()
        self._storage_path: Path = storage_path or (
            BACKEND_ROOT / "lakehouse" / "storage" / "gold" / "verified_ble_crowd_pings.json"
        )
        self._crowd_dir: Path = crowd_dir or (BACKEND_ROOT / "data" / "crowd")
        self._profiles_path: Path = profiles_path or (
            BACKEND_ROOT / "lakehouse" / "storage" / "gold" / "crowd_area_profiles.json"
        )
        self._enable_cloud_sync = enable_cloud_sync
        self._scanner_pings: dict[str, dict[str, Any]] = {}
        self._area_profiles: dict[str, dict[str, Any]] = {}
        self._active_news_areas: set[str] = set()
        self._last_profile_flush_s = 0.0
        self._last_cloud_sync_s = 0.0
        self._pending_profile_dirty = False
        self._load_persisted_pings()
        self._load_area_profiles()

    @property
    def crowd_dir(self) -> Path:
        return self._crowd_dir

    @property
    def profiles_path(self) -> Path:
        return self._profiles_path

    def set_active_news_areas(self, areas: set[str] | list[str] | tuple[str, ...]) -> None:
        """Tracks areas with an active <=3h Gold news event for false-alert corroboration."""
        normalized = {str(a).strip() for a in areas if str(a).strip()}
        with self._lock:
            self._active_news_areas = normalized

    def _telemetry_file_for_day(self, day_str: str) -> Path:
        return self._crowd_dir / f"crowd_telemetry_{day_str}.jsonl"

    def _load_area_profiles(self) -> None:
        loaded: dict[str, dict[str, Any]] = {}
        if self._profiles_path.exists():
            try:
                raw = json.loads(self._profiles_path.read_text(encoding="utf-8"))
                areas = raw.get("areas") if isinstance(raw, dict) and "areas" in raw else raw
                if isinstance(areas, dict):
                    for area, prof in areas.items():
                        if isinstance(prof, dict) and prof.get("area"):
                            loaded[str(area)] = prof
            except (OSError, ValueError):
                loaded = {}

        if loaded:
            with self._lock:
                self._area_profiles = loaded
            return

        self.rebuild_profiles_from_jsonl()

    def reload_profiles(self) -> None:
        """Reloads crowd profiles from disk (used after R2 startup restore)."""
        self._load_area_profiles()

    def rebuild_profiles_from_jsonl(self) -> int:
        """Rebuilds per-area baseline profiles from all local primary crowd JSONL logs."""
        if not self._crowd_dir.exists():
            return 0
        rebuilt: dict[str, dict[str, Any]] = {}
        count = 0
        for fp in sorted(self._crowd_dir.glob("crowd_telemetry_*.jsonl")):
            try:
                with fp.open("r", encoding="utf-8") as fh:
                    for line in fh:
                        text = line.strip()
                        if not text:
                            continue
                        try:
                            entry = json.loads(text)
                        except ValueError:
                            continue
                        if isinstance(entry, dict) and entry.get("area"):
                            self._ingest_entry_into_profiles(rebuilt, entry)
                            count += 1
            except OSError:
                continue

        with self._lock:
            self._area_profiles = rebuilt
            if rebuilt:
                self._persist_profiles_unlocked(force=True)
        return count

    def _persist_profiles_unlocked(self, force: bool = False) -> None:
        now_s = time.time()
        if not force and (now_s - self._last_profile_flush_s) < PROFILE_FLUSH_INTERVAL_SEC:
            self._pending_profile_dirty = True
            return
        try:
            self._profiles_path.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "updated_at": now_dhaka().isoformat(timespec="seconds"),
                "areas_count": len(self._area_profiles),
                "areas": self._area_profiles,
            }
            self._profiles_path.write_text(
                json.dumps(payload, ensure_ascii=False),
                encoding="utf-8",
            )
            self._last_profile_flush_s = now_s
            self._pending_profile_dirty = False
        except OSError:
            pass

    def flush(self) -> None:
        """Forces any pending baseline profile updates to disk immediately."""
        with self._lock:
            self._persist_profiles_unlocked(force=True)

    def _maybe_sync_crowd_to_r2_unlocked(self, telemetry_path: Path, force: bool = False) -> None:
        if not self._enable_cloud_sync:
            return
        now_s = time.time()
        if not force and (now_s - self._last_cloud_sync_s) < R2_CROWD_SYNC_INTERVAL_SEC:
            return
        self._last_cloud_sync_s = now_s
        try:
            try:
                from lakehouse.elt.cloud_lakehouse import cloud_connector
            except ImportError:
                from backend.lakehouse.elt.cloud_lakehouse import cloud_connector
            files: list[tuple[str, Path, str]] = []
            if telemetry_path.exists():
                files.append((f"crowd/raw/{telemetry_path.name}", telemetry_path, "application/x-ndjson"))
            if self._profiles_path.exists():
                files.append(("crowd/gold/crowd_area_profiles.json", self._profiles_path, "application/json"))
            if files:
                cloud_connector.upload_files_async(files)
        except Exception:
            pass

    @staticmethod
    def _ingest_entry_into_profiles(target_profiles: dict[str, dict[str, Any]], entry: dict[str, Any]) -> None:
        area = str(entry.get("area") or "").strip()
        if not area:
            return
        city = str(entry.get("city") or "Bangladesh")
        peak_threshold = max(1, int(entry.get("peak_threshold", 25)))
        now_iso = str(entry.get("recorded_at") or "")
        prof = target_profiles.get(area)
        if prof is None:
            prof = _empty_area_profile(area, city, peak_threshold, now_iso)
            target_profiles[area] = prof

        total_crowd = max(1, int(entry.get("total_crowd_around_me", 1)))
        c_load = int(entry.get("cell_load_percent", 0))
        static_pct = int(entry.get("static_percent", 0))
        exceeds_peak = bool(entry.get("exceeds_peak", False))
        mobility_state = str(entry.get("mobility_state") or "MOVING")
        news_corr = bool(entry.get("news_corroborated", False))

        prof["city"] = city
        prof["peak_threshold"] = peak_threshold
        prof["last_seen_iso"] = now_iso or prof.get("last_seen_iso")
        if not prof.get("first_seen_iso") and now_iso:
            prof["first_seen_iso"] = now_iso

        prof["sample_count"] = int(prof.get("sample_count", 0)) + 1
        prof["sum_total_crowd"] = int(prof.get("sum_total_crowd", 0)) + total_crowd
        prof["sum_ble"] = int(prof.get("sum_ble", 0)) + int(entry.get("raw_ble_count", 0))
        prof["sum_bt_classic"] = int(prof.get("sum_bt_classic", 0)) + int(entry.get("bt_classic_count", 0))
        prof["sum_wifi_mob"] = int(prof.get("sum_wifi_mob", 0)) + int(entry.get("wifi_mobile_count", 0))
        prof["sum_wifi_ap"] = int(prof.get("sum_wifi_ap", 0)) + int(entry.get("wifi_ap_count", 0))
        prof["sum_cell_load"] = int(prof.get("sum_cell_load", 0)) + c_load
        prof["sum_speed_kmh"] = float(prof.get("sum_speed_kmh", 0.0)) + float(entry.get("speed_kmh", 0.0))
        prof["sum_static_pct"] = int(prof.get("sum_static_pct", 0)) + static_pct
        prof["sum_density"] = float(prof.get("sum_density", 0.0)) + float(entry.get("density_per_100m2", 0.0))
        prof["sum_filtered_routers"] = int(prof.get("sum_filtered_routers", 0)) + int(entry.get("filtered_routers_count", 0))
        prof["sum_filtered_audio"] = int(prof.get("sum_filtered_audio", 0)) + int(entry.get("filtered_audio_count", 0))
        prof["sum_filtered_other"] = int(prof.get("sum_filtered_other", 0)) + int(entry.get("filtered_other_count", 0))

        if total_crowd > int(prof.get("max_crowd", 0)):
            prof["max_crowd"] = total_crowd
        if c_load > int(prof.get("max_cell_load", 0)):
            prof["max_cell_load"] = c_load
        if mobility_state == "STATIC":
            prof["static_samples"] = int(prof.get("static_samples", 0)) + 1
        if exceeds_peak:
            prof["exceeds_peak_count"] = int(prof.get("exceeds_peak_count", 0)) + 1
            if mobility_state == "STATIC":
                prof["static_exceeds_count"] = int(prof.get("static_exceeds_count", 0)) + 1
            if news_corr:
                prof["corroborated_peak_count"] = int(prof.get("corroborated_peak_count", 0)) + 1
            else:
                prof["uncorroborated_peak_count"] = int(prof.get("uncorroborated_peak_count", 0)) + 1

        dev_id = str(entry.get("device_id") or "")
        scanners = prof.setdefault("unique_scanners", [])
        if dev_id and dev_id not in scanners and len(scanners) < MAX_TRACKED_SCANNERS_PER_AREA:
            scanners.append(dev_id)

        bucket = str(min(total_crowd, HISTOGRAM_MAX_DEVICES))
        hist = prof.setdefault("crowd_histogram", {})
        hist[bucket] = int(hist.get(bucket, 0)) + 1

        hour_key = f"{max(0, min(23, int(entry.get('hour_dhaka', 0)))):02d}"
        hourly = prof.setdefault("hourly_stats", {})
        slot = hourly.get(hour_key)
        if not isinstance(slot, dict):
            slot = {
                "count": 0,
                "sum_crowd": 0,
                "max_crowd": 0,
                "sum_cell_load": 0,
                "static_count": 0,
                "exceeds_count": 0,
            }
            hourly[hour_key] = slot
        slot["count"] = int(slot.get("count", 0)) + 1
        slot["sum_crowd"] = int(slot.get("sum_crowd", 0)) + total_crowd
        if total_crowd > int(slot.get("max_crowd", 0)):
            slot["max_crowd"] = total_crowd
        slot["sum_cell_load"] = int(slot.get("sum_cell_load", 0)) + c_load
        if mobility_state == "STATIC":
            slot["static_count"] = int(slot.get("static_count", 0)) + 1
        if exceeds_peak:
            slot["exceeds_count"] = int(slot.get("exceeds_count", 0)) + 1

    @staticmethod
    def _build_primary_telemetry_entry(
        record: dict[str, Any],
        now_dt: datetime,
        news_corroborated: bool,
    ) -> dict[str, Any]:
        speed_kmh = float(record.get("speed_kmh", 0.0))
        self_static = 1 if speed_kmh < STATIC_SPEED_THRESHOLD_KMH else 0
        ble_cnt = int(record.get("raw_ble_count", 0))
        ble_st = int(record.get("raw_ble_static", 0))
        wifi_cnt = int(record.get("raw_wifi_mobile_count", 0))
        wifi_st = min(wifi_cnt, int(record.get("raw_wifi_static", 0)))
        static_dev = self_static + ble_st + wifi_st
        total_crowd = max(1, 1 + ble_cnt + wifi_cnt)
        moving_dev = max(0, total_crowd - static_dev)
        static_pct = int(round((static_dev / float(total_crowd)) * 100))
        peak_thresh = int(record.get("peak_threshold", 25))
        c_load = int(record.get("cell_load_percent", 25))
        radius_m = int(record.get("scan_radius_m", 50))
        area_m2 = math.pi * (radius_m ** 2)
        mobility_state, crowd_pattern = classify_crowd_pattern(
            total_crowd=total_crowd,
            static_pct=static_pct,
            speed_kmh=speed_kmh,
            peak_threshold=peak_thresh,
            cell_load_pct=c_load,
        )
        f_routers = int(record.get("filtered_routers_count", 0))
        f_audio = int(record.get("filtered_audio_count", 0))
        f_other = int(record.get("filtered_other_count", 0))
        return {
            "scan_id": uuid.uuid4().hex,
            "recorded_at": record.get("last_ping_iso") or now_dt.isoformat(timespec="seconds"),
            "ts": record.get("ts"),
            "day": now_dt.strftime("%Y-%m-%d"),
            "hour_dhaka": now_dt.hour,
            "weekday": now_dt.strftime("%a"),
            "device_id": record.get("device_id"),
            "device_label": record.get("device_label"),
            "area": record.get("area"),
            "city": record.get("city"),
            "lat": record.get("lat"),
            "lon": record.get("lon"),
            "speed_kmh": speed_kmh,
            "accuracy_m": record.get("accuracy_m"),
            "network_type": record.get("network_type"),
            "raw_ble_count": ble_cnt,
            "bt_classic_count": int(record.get("bt_classic_count", 0)),
            "wifi_mobile_count": wifi_cnt,
            "wifi_hotspot_count": int(record.get("wifi_hotspot_count", 0)),
            "wifi_p2p_count": int(record.get("wifi_p2p_count", 0)),
            "wifi_lan_count": int(record.get("wifi_lan_count", 0)),
            "wifi_ap_count": int(record.get("raw_wifi_ap_count", 0)),
            "filtered_routers_count": f_routers,
            "filtered_audio_count": f_audio,
            "filtered_other_count": f_other,
            "filtered_total_count": f_routers + f_audio + f_other,
            "cell_rsrp_dbm": record.get("cell_rsrp_dbm"),
            "cell_rsrq_db": record.get("cell_rsrq_db"),
            "cell_load_percent": c_load,
            "cell_tower_count": record.get("cell_tower_count"),
            "cell_network_type": record.get("cell_network_type"),
            "avg_rssi_dbm": record.get("avg_rssi_dbm"),
            "cell_signal_defaulted": bool(record.get("cell_signal_defaulted", False)),
            "scan_radius_m": radius_m,
            "static_devices": static_dev,
            "moving_devices": moving_dev,
            "static_percent": static_pct,
            "total_crowd_around_me": total_crowd,
            "density_per_100m2": round((total_crowd / area_m2) * 100.0, 2),
            "peak_threshold": peak_thresh,
            "exceeds_peak": total_crowd >= peak_thresh or c_load >= 75,
            "mobility_state": mobility_state,
            "crowd_pattern": crowd_pattern,
            "news_corroborated": news_corroborated,
            "detected_models": record.get("detected_models") or [],
        }

    def _is_valid_non_legacy_record(self, rec: dict[str, Any], now_s: float) -> bool:
        if (now_s - float(rec.get("ts", 0))) > PING_TTL_SECONDS:
            return False
        if str(rec.get("network_type") or "") == "BLE_5.0 + 4G":
            return False
        return True

    def _load_persisted_pings(self) -> None:
        if not self._storage_path.exists():
            return
        try:
            raw = json.loads(self._storage_path.read_text(encoding="utf-8"))
            now_s = time.time()
            if isinstance(raw, dict):
                for dev_id, rec in raw.items():
                    if isinstance(rec, dict) and self._is_valid_non_legacy_record(rec, now_s):
                        self._scanner_pings[str(dev_id)] = rec
        except (OSError, ValueError):
            pass

    def _persist_pings_unlocked(self) -> None:
        try:
            self._storage_path.parent.mkdir(parents=True, exist_ok=True)
            self._storage_path.write_text(
                json.dumps(self._scanner_pings, ensure_ascii=False),
                encoding="utf-8",
            )
        except OSError:
            pass

    def _prune_stale_unlocked(self, now_s: float) -> None:
        expired = [
            dev_id
            for dev_id, rec in self._scanner_pings.items()
            if not self._is_valid_non_legacy_record(rec, now_s)
        ]
        for dev_id in expired:
            self._scanner_pings.pop(dev_id, None)

    def record_verified_ping(
        self,
        device_id: str,
        lat: float,
        lon: float,
        speed_kmh: float = 0.0,
        accuracy_m: float = 20.0,
        network_type: str = "NATIVE_MULTI_RADIO",
        ble_count: int | None = None,
        ble_static_count: int | None = None,
        ble_moving_count: int | None = None,
        bt_classic_count: int | None = None,
        wifi_mobile_count: int | None = None,
        wifi_hotspot_count: int | None = None,
        wifi_p2p_count: int | None = None,
        wifi_lan_count: int | None = None,
        wifi_ap_count: int | None = None,
        filtered_routers_count: int | None = None,
        filtered_audio_count: int | None = None,
        filtered_other_count: int | None = None,
        detected_models: list[str] | None = None,
        wifi_static_count: int | None = None,
        wifi_moving_count: int | None = None,
        cell_rsrp_dbm: int | None = None,
        cell_rsrq_db: int | None = None,
        cell_load_percent: int | None = None,
        cell_tower_count: int | None = None,
        cell_network_type: str = "",
        avg_rssi_dbm: int = -70,
        scan_radius_m: int = 50,
        device_label: str = "",
    ) -> dict[str, Any]:
        """
        Records a real-time Multi-Radio scan (BLE + Wi-Fi Mobile Peers + 4G Cell Load + GPS Speed)
        from an opened BigWarn mobile app.
        """
        if not (BD_MIN_LAT <= lat <= BD_MAX_LAT and BD_MIN_LON <= lon <= BD_MAX_LON):
            return {
                "status": "rejected",
                "reason": "coordinates_outside_bangladesh",
                "verified": False,
            }

        is_legacy_bundle = (network_type or "") == "BLE_5.0 + 4G"
        if is_legacy_bundle:
            ble_count = 0
            ble_static_count = 0
            ble_moving_count = 0
            wifi_mobile_count = 0
            wifi_static_count = 0
            wifi_moving_count = 0
            network_type = "REAL_GPS_ONLY (Update App for Multi-Radio)"

        clean_speed = max(0.0, min(160.0, float(speed_kmh)))
        area, city, snap_dist_km = snap_to_bangladesh_area(lat, lon)
        is_major = area in MAJOR_URBAN_HUBS
        peak_threshold = 45 if is_major else 25

        clean_id = (device_id or "").strip()
        if not clean_id or clean_id == "mobile-edge":
            clean_id = f"ble-node-{area.lower().replace(' ', '-')}"

        detected_ble = max(0, int(ble_count)) if ble_count is not None else 0
        detected_bt_classic = max(0, int(bt_classic_count)) if bt_classic_count is not None else 0
        st_ble = (
            max(0, int(ble_static_count))
            if ble_static_count is not None
            else (detected_ble if clean_speed < STATIC_SPEED_THRESHOLD_KMH else 0)
        )
        mv_ble = max(0, detected_ble - st_ble)

        detected_wifi_hs = max(0, int(wifi_hotspot_count)) if wifi_hotspot_count is not None else 0
        detected_wifi_p2p = max(0, int(wifi_p2p_count)) if wifi_p2p_count is not None else 0
        detected_wifi_lan = max(0, int(wifi_lan_count)) if wifi_lan_count is not None else 0
        detected_wifi_mob = (
            max(0, int(wifi_mobile_count))
            if wifi_mobile_count is not None
            else (detected_wifi_hs + detected_wifi_p2p + detected_wifi_lan)
        )
        detected_wifi_ap = max(0, int(wifi_ap_count)) if wifi_ap_count is not None else 0
        st_wifi = (
            max(0, int(wifi_static_count))
            if wifi_static_count is not None
            else (detected_wifi_mob if clean_speed < STATIC_SPEED_THRESHOLD_KMH else 0)
        )
        mv_wifi = max(0, detected_wifi_mob - st_wifi)

        c_rsrp = int(cell_rsrp_dbm) if cell_rsrp_dbm is not None else -85
        c_rsrq = int(cell_rsrq_db) if cell_rsrq_db is not None else -9
        c_towers = max(0, int(cell_tower_count)) if cell_tower_count is not None else 0
        c_net_type = (cell_network_type or "4G_LTE").strip() or "4G_LTE"
        c_load = (
            max(0, min(100, int(cell_load_percent)))
            if cell_load_percent is not None
            else max(12, min(98, int(round(((-5.0 - c_rsrq) / 15.0) * 100.0))))
        )

        now_s = time.time()
        now_dt = now_dhaka()
        now_iso = now_dt.isoformat(timespec="seconds")
        day_str = now_dt.strftime("%Y-%m-%d")

        record = {
            "device_id": clean_id,
            "device_label": device_label or f"BigWarn ANDROID ({clean_id[-4:]})",
            "area": area,
            "city": city,
            "lat": round(lat, 6),
            "lon": round(lon, 6),
            "speed_kmh": round(clean_speed, 1),
            "accuracy_m": round(max(1.0, float(accuracy_m)), 1),
            "network_type": network_type or "NATIVE_MULTI_RADIO",
            "raw_ble_count": detected_ble,
            "bt_classic_count": detected_bt_classic,
            "raw_ble_static": st_ble,
            "raw_ble_moving": mv_ble,
            "raw_wifi_mobile_count": detected_wifi_mob,
            "wifi_hotspot_count": detected_wifi_hs,
            "wifi_p2p_count": detected_wifi_p2p,
            "wifi_lan_count": detected_wifi_lan,
            "raw_wifi_ap_count": detected_wifi_ap,
            "filtered_routers_count": max(0, int(filtered_routers_count)) if filtered_routers_count is not None else detected_wifi_ap,
            "filtered_audio_count": max(0, int(filtered_audio_count)) if filtered_audio_count is not None else 0,
            "filtered_other_count": max(0, int(filtered_other_count)) if filtered_other_count is not None else 0,
            "detected_models": [str(m)[:64] for m in (detected_models or [])][:24],
            "raw_wifi_static": st_wifi,
            "raw_wifi_moving": mv_wifi,
            "cell_rsrp_dbm": c_rsrp,
            "cell_rsrq_db": c_rsrq,
            "cell_load_percent": c_load,
            "cell_tower_count": c_towers,
            "cell_network_type": c_net_type,
            "avg_rssi_dbm": int(avg_rssi_dbm or -70),
            "scan_radius_m": max(15, min(100, int(scan_radius_m or 50))),
            "cell_signal_defaulted": cell_rsrp_dbm is None or cell_rsrq_db is None,
            "peak_threshold": peak_threshold,
            "snap_distance_km": snap_dist_km,
            "ts": now_s,
            "last_ping_iso": now_iso,
            "verified": True,
        }

        telemetry_entry: dict[str, Any] | None = None
        with self._lock:
            self._prune_stale_unlocked(now_s)
            self._scanner_pings[clean_id] = record
            self._persist_pings_unlocked()
            if not is_legacy_bundle:
                is_first_area = area not in self._area_profiles
                news_corr = area in self._active_news_areas
                telemetry_entry = self._build_primary_telemetry_entry(record, now_dt, news_corr)
                telemetry_path = self._telemetry_file_for_day(day_str)
                try:
                    self._crowd_dir.mkdir(parents=True, exist_ok=True)
                    with telemetry_path.open("a", encoding="utf-8") as fh:
                        fh.write(json.dumps(telemetry_entry, ensure_ascii=False) + "\n")
                except OSError:
                    pass
                self._ingest_entry_into_profiles(self._area_profiles, telemetry_entry)
                self._persist_profiles_unlocked(force=is_first_area)
                self._maybe_sync_crowd_to_r2_unlocked(telemetry_path)

        return {
            "status": "ok",
            "verified": True,
            "area": area,
            "city": city,
            "scanner": record,
        }

    def get_live_crowd_snapshot(self) -> dict[str, Any]:
        """
        Aggregates all currently open BigWarn mobile app users (active within last 30s).
        For each opened app user, fuses:
          - `ble_count`: Real hardware BLE peers (40m) + nearby open BigWarn phones (50m)
          - `wifi_mobile_count`: Real hardware Wi-Fi mobile peers/hotspots (50m, Bluetooth OFF)
          - `cell_load_percent`: 4G/LTE Cell-Tower Sector RSRQ Congestion (%)
          - `total_crowd_around_me`: 1 (this opened app phone) + `ble_count` + `wifi_mobile_count`
        """
        now_s = time.time()
        with self._lock:
            self._prune_stale_unlocked(now_s)
            raw_scanners = [dict(r) for r in self._scanner_pings.values()]
            self._persist_pings_unlocked()

        raw_scanners.sort(key=lambda r: float(r.get("ts", 0)), reverse=True)

        active_scanners: list[dict[str, Any]] = []
        for sc in raw_scanners:
            lat_i = float(sc["lat"])
            lon_i = float(sc["lon"])
            speed_i = float(sc.get("speed_kmh", 0.0))
            peak_thresh = int(sc.get("peak_threshold", 25))
            radius_m = int(sc.get("scan_radius_m", 50))
            cell_load = int(sc.get("cell_load_percent", 25))

            nearby_open_apps_static = 0
            nearby_open_apps_moving = 0
            for other in raw_scanners:
                if other["device_id"] == sc["device_id"]:
                    continue
                d_km = _haversine_km(lat_i, lon_i, float(other["lat"]), float(other["lon"]))
                if d_km <= PROXIMITY_RADIUS_KM:
                    if float(other.get("speed_kmh", 0.0)) < STATIC_SPEED_THRESHOLD_KMH:
                        nearby_open_apps_static += 1
                    else:
                        nearby_open_apps_moving += 1

            hw_ble = int(sc.get("raw_ble_count", sc.get("ble_count", 0)))
            hw_ble_static = int(sc.get("raw_ble_static", 0))

            hw_wifi_mob = int(sc.get("raw_wifi_mobile_count", sc.get("wifi_mobile_count", 0)))
            hw_wifi_ap = int(sc.get("raw_wifi_ap_count", sc.get("wifi_ap_count", 0)))
            hw_wifi_static = int(sc.get("raw_wifi_static", 0))

            total_ble_peers = max(hw_ble, nearby_open_apps_static + nearby_open_apps_moving)
            ble_peer_static = max(hw_ble_static, nearby_open_apps_static)
            ble_peer_moving = max(0, total_ble_peers - ble_peer_static)

            wifi_peer_static = min(hw_wifi_mob, hw_wifi_static)
            wifi_peer_moving = max(0, hw_wifi_mob - wifi_peer_static)

            self_is_static = 1 if speed_i < STATIC_SPEED_THRESHOLD_KMH else 0
            static_devices = self_is_static + ble_peer_static + wifi_peer_static
            moving_devices = (1 - self_is_static) + ble_peer_moving + wifi_peer_moving
            total_around = max(1, static_devices + moving_devices)

            static_pct = int(round((static_devices / float(total_around)) * 100))
            moving_pct = 100 - static_pct

            mobility_state, crowd_pattern = classify_crowd_pattern(
                total_crowd=total_around,
                static_pct=static_pct,
                speed_kmh=speed_i,
                peak_threshold=peak_thresh,
                cell_load_pct=cell_load,
            )

            area_m2 = math.pi * (radius_m ** 2)
            density_per_100m2 = round((total_around / area_m2) * 100.0, 2)

            enriched = {
                **sc,
                "ble_count": total_ble_peers,
                "wifi_mobile_count": hw_wifi_mob,
                "wifi_ap_count": hw_wifi_ap,
                "total_crowd_around_me": total_around,
                "static_devices": static_devices,
                "moving_devices": moving_devices,
                "static_percent": static_pct,
                "moving_percent": moving_pct,
                "mobility_state": mobility_state,
                "crowd_pattern": crowd_pattern,
                "density_per_100m2": density_per_100m2,
                "exceeds_peak": total_around >= peak_thresh or cell_load >= 75,
                "age_seconds": max(0, int(round(now_s - float(sc.get("ts", now_s))))),
            }
            active_scanners.append(enriched)

        by_area: dict[str, list[dict[str, Any]]] = {}
        for sc in active_scanners:
            by_area.setdefault(str(sc["area"]), []).append(sc)

        heatmaps: list[dict[str, Any]] = []
        for area, nodes in by_area.items():
            meta = AREA_METADATA.get(area)
            avg_lat = sum(float(n["lat"]) for n in nodes) / len(nodes)
            avg_lon = sum(float(n["lon"]) for n in nodes) / len(nodes)
            city = nodes[0].get("city") or (meta.get("city") if meta else "Bangladesh")
            is_major = area in MAJOR_URBAN_HUBS
            peak_threshold = 45 if is_major else 25

            scanner_count = len(nodes)
            max_hw_ble = max(int(n.get("raw_ble_count", 0)) for n in nodes)
            max_wifi_mob = max(int(n.get("wifi_mobile_count", 0)) for n in nodes)
            max_wifi_hs = max(int(n.get("wifi_hotspot_count", 0)) for n in nodes)
            max_wifi_p2p = max(int(n.get("wifi_p2p_count", 0)) for n in nodes)
            max_wifi_lan = max(int(n.get("wifi_lan_count", 0)) for n in nodes)
            max_wifi_ap = max(int(n.get("wifi_ap_count", 0)) for n in nodes)
            max_filt_routers = max(int(n.get("filtered_routers_count", n.get("wifi_ap_count", 0))) for n in nodes)
            max_filt_audio = max(int(n.get("filtered_audio_count", 0)) for n in nodes)
            max_filt_other = max(int(n.get("filtered_other_count", 0)) for n in nodes)
            merged_models: list[str] = []
            for n in nodes:
                for m in (n.get("detected_models") or []):
                    if m not in merged_models and len(merged_models) < 24:
                        merged_models.append(m)
            avg_cell_load = int(round(sum(int(n.get("cell_load_percent", 0)) for n in nodes) / len(nodes)))
            avg_cell_rsrq = int(round(sum(int(n.get("cell_rsrq_db", -9)) for n in nodes) / len(nodes)))
            avg_cell_rsrp = int(round(sum(int(n.get("cell_rsrp_dbm", -85)) for n in nodes) / len(nodes)))
            cell_net = str(nodes[0].get("cell_network_type") or "4G_LTE")
            cell_towers = max(int(n.get("cell_tower_count", 0)) for n in nodes)

            total_mobiles = scanner_count + max_hw_ble + max_wifi_mob

            raw_static_sum = sum(int(n.get("static_devices", 0)) for n in nodes)
            raw_total_sum = max(1, sum(int(n.get("total_crowd_around_me", 1)) for n in nodes))
            stuck_percent = int(round((raw_static_sum / float(raw_total_sum)) * 100))
            moving_percent = 100 - stuck_percent
            mobiles_stuck = int(round(total_mobiles * (stuck_percent / 100.0)))
            mobiles_moving = max(0, total_mobiles - mobiles_stuck)

            avg_speed_kmh = round(
                sum(float(n.get("speed_kmh", 0.0)) for n in nodes) / len(nodes),
                1,
            )
            avg_rssi = int(round(sum(int(n.get("avg_rssi_dbm", -70)) for n in nodes) / len(nodes)))
            max_density = max(float(n.get("density_per_100m2", 0.0)) for n in nodes)

            mobility_state, crowd_pattern = classify_crowd_pattern(
                total_crowd=total_mobiles,
                static_pct=stuck_percent,
                speed_kmh=avg_speed_kmh,
                peak_threshold=peak_threshold,
                cell_load_pct=avg_cell_load,
            )

            exceeds_peak = total_mobiles >= peak_threshold or avg_cell_load >= 75
            # Threshold-based progressive heatmap weights: <20 (0.20), 20-49 (0.40), 50-99 (0.60), 100-149 (0.80), 150+ (1.00)
            if total_mobiles >= 150:
                heat_intensity = 1.0
            elif total_mobiles >= 100:
                heat_intensity = 0.8
            elif total_mobiles >= 50:
                heat_intensity = 0.6
            elif total_mobiles >= 20:
                heat_intensity = 0.4
            else:
                heat_intensity = 0.2

            if mobility_state == "STATIC" and exceeds_peak:
                intensity_label = f"STATIC BLOCKADE ({total_mobiles} Devs)"
            elif mobility_state == "STATIC":
                intensity_label = f"STATIC CROWD ({total_mobiles} Devs)"
            elif mobility_state == "SLOW_MOVING":
                intensity_label = f"SLOW TRAFFIC ({total_mobiles} Devs)"
            else:
                intensity_label = f"MOVING FLOW ({total_mobiles} Devs)"

            heatmaps.append(
                {
                    "area": area,
                    "city": city,
                    "lat": round(avg_lat, 6),
                    "lon": round(avg_lon, 6),
                    "is_verified": True,
                    "verification_basis": (
                        f"Multi-Radio Scan ({scanner_count} opened app{'s' if scanner_count != 1 else ''} • "
                        f"+{max_hw_ble} BLE • +{max_wifi_mob} Wi-Fi Peers • Cell Load {avg_cell_load}%)"
                    ),
                    "scanner_nodes_count": scanner_count,
                    "ble_peers_count": max_hw_ble,
                    "wifi_mobile_count": max_wifi_mob,
                    "wifi_mobile_peers_count": max_wifi_mob,
                    "wifi_hotspot_count": max_wifi_hs,
                    "wifi_p2p_count": max_wifi_p2p,
                    "wifi_lan_count": max_wifi_lan,
                    "wifi_ap_count": max_wifi_ap,
                    "filtered_routers_count": max_filt_routers,
                    "filtered_audio_count": max_filt_audio,
                    "filtered_other_count": max_filt_other,
                    "detected_models": merged_models,
                    "cell_rsrp_dbm": avg_cell_rsrp,
                    "cell_rsrq_db": avg_cell_rsrq,
                    "cell_load_percent": avg_cell_load,
                    "cell_tower_count": cell_towers,
                    "cell_network_type": cell_net,
                    "total_mobiles": total_mobiles,
                    "mobiles_stuck": mobiles_stuck,
                    "mobiles_moving": mobiles_moving,
                    "stuck_percent": stuck_percent,
                    "moving_percent": moving_percent,
                    "avg_speed_kmh": avg_speed_kmh,
                    "mobility_state": mobility_state,
                    "crowd_pattern": crowd_pattern,
                    "avg_rssi_dbm": avg_rssi,
                    "density_per_100m2": max_density,
                    "peak_threshold": peak_threshold,
                    "exceeds_peak": exceeds_peak,
                    "heat_intensity": heat_intensity,
                    "intensity_label": intensity_label,
                    "last_ping_iso": nodes[0].get("last_ping_iso"),
                }
            )

        heatmaps.sort(
            key=lambda h: (
                h["mobility_state"] == "STATIC",
                h["total_mobiles"],
                h["heat_intensity"],
            ),
            reverse=True,
        )

        total_ble = sum(h["ble_peers_count"] for h in heatmaps)
        total_wifi_mob = sum(h["wifi_mobile_count"] for h in heatmaps)
        total_crowd = sum(h["total_mobiles"] for h in heatmaps)
        total_static = sum(h["mobiles_stuck"] for h in heatmaps)
        total_moving = sum(h["mobiles_moving"] for h in heatmaps)
        static_hotspots = sum(1 for h in heatmaps if h["mobility_state"] == "STATIC")

        return {
            "status": "ok",
            "updated_at": now_dhaka().isoformat(timespec="seconds"),
            "summary": {
                "active_scanner_apps": len(active_scanners),
                "total_ble_detected": total_ble,
                "total_wifi_mobile_detected": total_wifi_mob,
                "total_crowd_devices": total_crowd,
                "total_static_devices": total_static,
                "total_moving_devices": total_moving,
                "active_zones_count": len(heatmaps),
                "static_hotspots_count": static_hotspots,
            },
            "scanners": active_scanners,
            "heatmaps": heatmaps,
        }

    def get_all_bangladesh_heatmaps(
        self, gold_alerts: list[dict[str, Any]] | None = None
    ) -> list[dict[str, Any]]:
        return self.get_live_crowd_snapshot()["heatmaps"]

    def get_crowd_storage_files(self) -> list[dict[str, Any]]:
        """Lists all local primary daily crowd telemetry JSONL files with byte size and line count."""
        if not self._crowd_dir.exists():
            return []
        files: list[dict[str, Any]] = []
        for fp in sorted(self._crowd_dir.glob("crowd_telemetry_*.jsonl"), reverse=True):
            try:
                size_bytes = fp.stat().st_size
                with fp.open("r", encoding="utf-8") as fh:
                    records = sum(1 for line in fh if line.strip())
                date_part = fp.stem.replace("crowd_telemetry_", "")
                files.append(
                    {
                        "filename": fp.name,
                        "date": date_part,
                        "records": records,
                        "bytes": size_bytes,
                        "r2_key": f"crowd/raw/{fp.name}",
                    }
                )
            except OSError:
                continue
        return files

    def get_crowd_analytics(self) -> dict[str, Any]:
        """Returns persistent area crowd baselines, busiest rankings, and false-alert diagnostics."""
        with self._lock:
            if self._pending_profile_dirty:
                self._persist_profiles_unlocked(force=True)
            snapshot_profiles = [json.loads(json.dumps(p)) for p in self._area_profiles.values()]

        scored = [_score_area_profile(p) for p in snapshot_profiles]
        busiest_areas = sorted(
            scored,
            key=lambda x: (x["avg_devices"], x["p90_devices"], x["max_devices"], x["sample_count"]),
            reverse=True,
        )
        false_alert_candidates = sorted(
            scored,
            key=lambda x: (
                x["false_alert_risk_score"],
                x["uncorroborated_peak_count"],
                x["avg_filtered_devices"],
            ),
            reverse=True,
        )

        storage_files = self.get_crowd_storage_files()
        total_pings = sum(int(x["sample_count"]) for x in scored)
        high_risk = sum(1 for x in scored if x["false_alert_risk_tier"] == "HIGH")
        mod_risk = sum(1 for x in scored if x["false_alert_risk_tier"] == "MODERATE")
        busiest_top = busiest_areas[0] if busiest_areas else None

        return {
            "status": "ok",
            "updated_at": now_dhaka().isoformat(timespec="seconds"),
            "summary": {
                "tracked_areas_count": len(scored),
                "total_primary_pings": total_pings,
                "busiest_area": busiest_top["area"] if busiest_top else None,
                "busiest_area_avg_devices": busiest_top["avg_devices"] if busiest_top else 0.0,
                "high_false_alert_areas_count": high_risk,
                "moderate_false_alert_areas_count": mod_risk,
                "primary_files_count": len(storage_files),
                "primary_bytes_total": sum(f["bytes"] for f in storage_files),
                "telemetry_dates": [f["date"] for f in storage_files],
            },
            "busiest_areas": busiest_areas,
            "false_alert_candidates": false_alert_candidates,
            "areas": busiest_areas,
            "storage_files": storage_files,
        }

    def export_primary_telemetry(
        self,
        day: str | None = None,
        area: str | None = None,
        fmt: str = "jsonl",
    ) -> tuple[bytes, str, str]:
        """Exports primary crowd-sourcing JSONL records filtered by day/area as jsonl, csv, or json."""
        norm_fmt = (fmt or "jsonl").strip().lower()
        if norm_fmt not in {"jsonl", "csv", "json"}:
            norm_fmt = "jsonl"

        clean_day = (day or "").strip()
        if clean_day.lower() in {"", "all"}:
            clean_day = ""
        clean_area = (area or "").strip().lower()

        records: list[dict[str, Any]] = []
        if self._crowd_dir.exists():
            if clean_day:
                candidates = [self._telemetry_file_for_day(clean_day)]
            else:
                candidates = sorted(self._crowd_dir.glob("crowd_telemetry_*.jsonl"))
            for fp in candidates:
                if not fp.exists():
                    continue
                try:
                    with fp.open("r", encoding="utf-8") as fh:
                        for line in fh:
                            text = line.strip()
                            if not text:
                                continue
                            try:
                                row = json.loads(text)
                            except ValueError:
                                continue
                            if not isinstance(row, dict):
                                continue
                            if clean_area and clean_area not in str(row.get("area") or "").lower():
                                continue
                            records.append(row)
                except OSError:
                    continue

        tag_day = clean_day or "all-dates"
        tag_area = f"-{clean_area.replace(' ', '_')}" if clean_area else ""
        filename = f"bigwarn-crowd-primary-{tag_day}{tag_area}.{norm_fmt}"

        if norm_fmt == "csv":
            buf = io.StringIO()
            writer = csv.DictWriter(buf, fieldnames=CSV_EXPORT_COLUMNS, extrasaction="ignore")
            writer.writeheader()
            for row in records:
                writer.writerow(row)
            return buf.getvalue().encode("utf-8"), "text/csv; charset=utf-8", filename

        if norm_fmt == "json":
            payload = {
                "exported_at": now_dhaka().isoformat(timespec="seconds"),
                "date_filter": clean_day or "all",
                "area_filter": area or "all",
                "count": len(records),
                "records": records,
            }
            return (
                json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8"),
                "application/json; charset=utf-8",
                filename,
            )

        lines = "\n".join(json.dumps(r, ensure_ascii=False) for r in records)
        if lines:
            lines += "\n"
        return lines.encode("utf-8"), "application/x-ndjson; charset=utf-8", filename


crowd_service = CrowdIntelligenceService()
