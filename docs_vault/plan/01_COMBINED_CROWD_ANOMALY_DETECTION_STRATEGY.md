# 📊 Plan: Empirical Crowd Telemetry Analysis & Combined Multi-Signal Anomaly Detection Strategy

**Status:** Proposed Architecture & Calibration Plan (`2026-12-07`)  
**Goal:** Eliminate single-scanner false crowd/congestion triggers (`56.4%` false-alarm rate observed in baseline data) by combining adaptive area-hourly baselines, close-proximity RSSI compression, sustained dwell persistence, stale-GPS speed stabilization, multi-radio + 4G co-rise, and multi-scanner/news corroboration — **while preserving 100% of current raw `crowd_telemetry_*.jsonl` logging**.

---

## 1. Datasets Audited

| Source | Path / Endpoint | Records & Size | Scope & Context |
|---|---|---|---|
| **Local Workspace Disk** | [crowd_telemetry_2026-12-07.jsonl](file:///Users/sabihakhairohi/Projects/news-alert/real-time-alert/backend/data/crowd/crowd_telemetry_2026-12-07.jsonl), [crowd_area_profiles.json](file:///Users/sabihakhairohi/Projects/news-alert/real-time-alert/backend/lakehouse/storage/gold/crowd_area_profiles.json) | `1` row (`1,069` bytes), `1` profile (`880` bytes) | Local synthetic verification ping (`bw-rt-1`, `Mirpur-10`) |
| **Live VM Telemetry Export** | `/api/v1/crowd/export?date=all&format=jsonl` (`crowd/raw/crowd_telemetry_2026-12-07.jsonl`) | `354` rows (`752,513` bytes) | **`353` real Android pings** (`bw-android-aeyzot`, `BigWarn ANDROID (yzot)`) in **Mirpur-13, Dhaka** (`21:09:17`–`21:40:42 +06:00`, `31.41` min) + `1` test ping (`bw-rt-1`) |

> [!IMPORTANT]
> **Logging Retention Policy:** Every raw field currently written by `_build_primary_telemetry_entry()` (`43` JSONL fields including raw radio counts, filtered device noise, cell RSRP/RSRQ, `avg_rssi_dbm`, and `detected_models`) MUST remain intact so future recordings can continuously recalibrate thresholds and backtest new detectors offline.

---

## 2. Empirical Findings from Real Mirpur-13 Telemetry (`n = 353`)

Across `31.41` minutes in **Mirpur-13, Dhaka**, the scanner remained essentially stationary (`23.80849–23.80852, 90.37600–90.37603`) during a normal evening with **`0` active news events**. Yet the current rule engine flagged **`199 / 353` (`56.4%`)** scans as `exceeds_peak = true` (`false_alert_risk_score = 91 HIGH`):

| Telemetry Pattern Emitted | Count (`n = 353`) | Share | Why False Trigger Fired |
|---|---:|---:|---|
| `Strike / Standstill Blockade (High Multi-Radio & Cell Density)` | `39` | `11.0%` | `total >= 36` (`int(25 * 1.45)`) while `static`, despite calm cell (`33–62%`) and faint `-89 dBm` RSSI |
| `High-Density Static Crowd / Traffic Bottleneck` | `93` | `26.3%` | `total >= 25` hardcoded cutoff sits below Mirpur-13's normal median (`26`) |
| `Slow-Moving Procession / Congested Traffic Surge` | `67` | `19.0%` | Stale GPS `speed_kmh = 3.6–6.2` flipped stationary neighbors into `45–47 moving` (`0% static`) |
| `Stationary Traffic Queue / Commuter Cluster` | `121` | `34.3%` | Normal `10–24` device band |
| `Localized Static Presence (...)` / `Slow Crawling` | `33` | `9.3%` | Warmup/cold-reset scans (`total <= 5`) or transient low-speed drift |

### Observed Baseline Distribution (`Mirpur-13`, `n = 353`)

| Metric | Min | P25 | P50 (Median) | Mean (Stdev) | P75 | P90 | Max |
|---|---:|---:|---:|---:|---:|---:|---:|
| `total_crowd_around_me` | `1` | `20` | **`26`** | `26.80` (`10.91`) | `34` | **`41`** | **`53`** |
| `raw_ble_count` | `0` | `12` | `18` | `18.01` (`8.53`) | `23` | `29` | `40` |
| `bt_classic_count` | `0` | `0` | `0` | `0.91` (`1.16`) | `2` | `3` | `4` |
| `wifi_mobile_count` | `0` | `6` | `8` | `7.80` (`3.17`) | `10` | `12` | `13` |
| `wifi_hotspot_count` | `0` | `1` | `3` | `2.99` (`2.03`) | `5` | `6` | `7` |
| `wifi_lan_count` | `0` | `5` | **`5`** | `4.81` (`1.70`) | `6` | `6` | `6` |
| `filtered_total_count` | `2` | `30` | `38` | `37.29` (`12.65`) | `44` | `56` | `64` |
| `cell_load_percent` | `12` | `39` | `45` | `45.14` (`8.14`) | `50` | `57` | **`66`** |
| `avg_rssi_dbm` | `-93` | `-87` | **`-84`** | `-82.78` (`6.39`) | `-80` | `-75` | `-51` |
| `static_percent` | `0` | `80` | `89` | `71.41` (`37.49`) | `93` | `100` | `100` |
| `speed_kmh` | `0.0` | `0.0` | `0.0` | `1.46` (`2.38`) | `2.0` | `6.2` | `6.2` |

### Six Root Causes Confirmed in Logs & Code

1. **Fixed Cutoff Below Normal Urban Baseline:** `Mirpur-13` defaults to `peak_threshold = 25` (`MAJOR_URBAN_HUBS` fallback) while routine `P50 = 26` and `P90 = 41`. Notice `_score_area_profile()` already computes `suggested_adaptive_threshold = 52`, but `get_live_crowd_snapshot()` and `classify_crowd_pattern()` still gate on fixed `25/45` ([crowd_service.py](file:///Users/sabihakhairohi/Projects/news-alert/real-time-alert/backend/app/services/crowd_service.py#L127-L160)).
2. **Negative Correlation With Signal Strength (`r = -0.544`):** On warm scans (`dt >= 1s, total > 5, n = 327`), peak scans (`total >= 40, n = 50`) had **weaker** median RSSI (**`-89.0 dBm`**) than normal scans (`total < 40, n = 277`, **`-83 dBm`**), while `filtered_audio_count` climbed from `7` to `12` (`r = +0.792`). Because `ensureBleScanningStarted` in [BigWarnBleScannerModule.kt](file:///Users/sabihakhairohi/Projects/news-alert/real-time-alert/mobile/plugins/android/BigWarnBleScannerModule.kt#L408) accepts BLE beacons down to **`-98 dBm`**, peaks reflect distant wall-penetrating / street ambient noise rather than tight physical crowding around the observer.
3. **Smart Appliances, Wearables, TVs, Vehicles & Home LAN Leaking Into Phone Counts:** Unrecognized named devices and `CAT_UNKNOWN` fall back into `phoneBtPeers` / `phoneLan` ([BigWarnBleScannerModule.kt](file:///Users/sabihakhairohi/Projects/news-alert/real-time-alert/mobile/plugins/android/BigWarnBleScannerModule.kt#L360-L361), [L821-L828](file:///Users/sabihakhairohi/Projects/news-alert/real-time-alert/mobile/plugins/android/BigWarnBleScannerModule.kt#L821-L828), [L994-L1000](file:///Users/sabihakhairohi/Projects/news-alert/real-time-alert/mobile/plugins/android/BigWarnBleScannerModule.kt#L994-L1000)), averaging `3.53` (max `8`) visible non-phone labels per scan across `52` unique unfiltered labels:
   - **Smart ACs / IoT:** `TY (BLE)` (`309/353`), `U-ACG1F61` / `U-ACG47E0` / `U-ACG49AE`, 4 separate Gree ACs (`GR-AC_10001_09_*_SC`), `LEDDMX-00-ce3d`, `FSC-BT901-LE-986C`, `YSCCU_00000020753877`
   - **Audio / Watches / TVs / Vehicles:** `HOCO EQ34 Plus ANC`, `OnePlus Bullets Wireless Z2`, `Traffie A9pro_BLE`, `Forerunner 735XT`, `BSW020`, `HUAWEI Band 9-ED2`, `DIRECT-DR-BRAVIA`, `Family Room TV`, `43" FHD`, `CarLinkAP305`, `BYD BLE3`, `70mai_A810_7eca`, `NinebotMini3526`
   - **Home Wi-Fi LAN (`wifi_lan_count` `5–6`):** `Room Phone (Wi-Fi LAN)` (`319/353`) + `iPad` (`138/353`) stay pinned around `5–6` on a private home router.
   - **Unnamed/Rotating BLE:** `Unidentified BLE` appeared in `324/353` scans while `raw_ble_count` tracked `total_crowd_around_me` with `r = +0.973`.
4. **Stale GPS Speed Poisoning `static` vs `moving`:** For `57` consecutive rows (`21:35:03–21:40:30`), coordinates stayed pinned at **1 exact point (`23.808507, 90.376019`, `accuracy_m = 11.5`)**, yet Android emitted `speed_kmh = 6.2`. Because `countStaticAndMoving()` checks `speedKmh < 3.5` ([BigWarnBleScannerModule.kt](file:///Users/sabihakhairohi/Projects/news-alert/real-time-alert/mobile/plugins/android/BigWarnBleScannerModule.kt#L965)), **`static_percent` collapsed from `~90%` to `0%`** and **`moving_devices` spiked to `45–47`** (matching `tot=46, ble=34, mov=46` observed live).
5. **No 4G LTE Co-Congestion (`r = +0.177`):** Cellular load hovered at `39–57%` (`max = 66%`), showing zero cell-tower pressure even during device-count peaks (`45–53`).
6. **Raw Stream Jitter:** `16` sub-second duplicate bursts (`dt < 1.0s`, min `0.9 ms`) and `12` cold-start/reset drops (`total <= 5`) create fake ramp-up/surge velocities if scored directly.

---

## 3. Target Architecture: Combined 6-Signal Anomaly Detection Engine

Instead of triggering on a single static threshold, score each deduplicated location window across **six independent physical signals (`0–100` Anomaly Confidence Score)** while keeping raw JSONL logging untouched:

```mermaid
flowchart TD
    Raw["Raw Multi-Radio Pings\n(logged 100% unchanged to crowd_telemetry_*.jsonl)"] --> Hygiene["Stage A: Stream Hygiene (Analysis Layer Only)\n1. Dedup dt < 2s & skip cold-reset scans\n2. Clamp stale speed_kmh if GPS displacement < 5m / 10s\n3. Partition Close BLE (>= -75 dBm) vs Ambient (< -75 dBm)\n4. Exclude WIFI_LAN from street score & expand IoT regex"]
    Hygiene --> S1["1. Area-Hourly Robust Z-Score (0-30 pts)\nExcess over P50_area_hr & P90 adaptive ceiling"]
    Hygiene --> S2["2. Close-Range RSSI Compression (0-20 pts)\navg_rssi >= -75 dBm & close_ble ratio"]
    Hygiene --> S3["3. Sustained Dwell Gate (0-20 pts)\nHolds >= 60-90s across >= 70% clean pings"]
    Hygiene --> S4["4. 4G Cell + Hotspot Co-Rise (0-15 pts)\ncell_load >= max(65, P50_cell+15) + hotspot >= 5"]
    Hygiene --> S5["5. Verified Mobility Consistency (0-10 pts)\nStatic dwell vs verified slow procession"]
    S1 & S2 & S3 & S4 & S5 --> Gate{"Combined Score >= 65\nAND >= 3 Signals Agree?"}
    Gate -->|No| Normal["NORMAL / AMBIENT NOISE\n(Log only, no alert)"]
    Gate -->|Yes| Corr{"Stage B: Corroboration\n>= 2 BigWarn Scanners (<150m)\nOR Active <= 3h Area News?"}
    Corr -->|No| Local["LOCAL_ELEVATED (+0 pts)\nMonitor internally / single-device flag"]
    Corr -->|Yes| Verified["VERIFIED_CROWD_ANOMALY (+15 pts)\nPush map hotspot & route warning"]
```

---

## 4. Concrete Signal Formulas & Thresholds

### Stage A — Pre-Scoring Hygiene (Analyzer Only — Keep Raw Logs)
- **Burst & Cold-Reset Filter:** Ignore consecutive pings from the same `device_id` with `dt < 2.0s`, and exclude warmup/reset scans where `total_crowd_around_me < 0.30 * trailing_30s_median`.
- **Displacement-Verified Speed (`gps_displaced_speed_kmh`):** Track last `10s` GPS anchor per scanner. If geodesic displacement `< 5.0m` (`accuracy_m <= 25m` or stationary coords), override reported `speed_kmh -> 0.0` before calling `countStaticAndMoving()` / `classify_crowd_pattern()`.
- **Radio & Non-Phone Cleanup:**
  - Treat `wifi_lan_count` as indoor-context metadata only (do not count `Room Phone (Wi-Fi LAN)` toward outdoor crowd anomalies).
  - Expand non-phone BLE/Wi-Fi regex in [BigWarnBleScannerModule.kt](file:///Users/sabihakhairohi/Projects/news-alert/real-time-alert/mobile/plugins/android/BigWarnBleScannerModule.kt) to filter smart ACs/appliances/wearables/cars (`gr-ac`, `u-acg`, `ty`, `leddmx`, `bravia`, `43" fhd`, `anc`, `forerunner`, `bsw`, `band`, `carlink`, `70mai`, `byd`, `ninebot`, `fsc-bt`).
  - Split BLE counts into **`close_ble_count` (`rssi >= -75 dBm`)** and **`ambient_ble_count` (`-98 <= rssi < -75 dBm`)**, and gate surge checks on **persistent peers (`packetCount >= 3` seen across `>= 2` scans)** so 1-packet drive-bys or MAC flashes do not inflate static counts.

### Stage B — 6-Signal Scoring Matrix (`0–100` Points)

1. **Hourly & Area Baseline Excess (`0–30 pts`):**
   Compute rolling baseline per `(area, hour_dhaka)` from persisted `crowd_area_profiles.json` + JSONL:
   $$z_{\text{rob}} = \frac{\text{crowd}_{\text{outdoor}} - P_{50,\text{area,hr}}}{\max(3.0,\; 1.4826 \cdot \text{MAD}_{\text{area,hr}})}$$
   - Threshold floor: `adaptive_thresh = max(hub_floor, ceil(max(P90 * 1.25, mean + 12)))` (e.g. `52` for `Mirpur-13`, rather than `25`).
   - Award `30 pts` if `z_rob >= 2.5` and `crowd_outdoor >= adaptive_thresh`; `15 pts` if `1.8 <= z_rob < 2.5`; `0 pts` otherwise.

2. **Close-Proximity RSSI Compression (`0–20 pts`):**
   - `20 pts` if `avg_rssi_dbm >= -72` (or `close_ble_share >= 45%` once `close_ble_count` is logged).
   - `10 pts` if `-78 <= avg_rssi_dbm < -72`.
   - `0 pts` if `avg_rssi_dbm <= -82` (multi-apartment/far ambient bleed).

3. **Sustained Dwell Persistence (`0–20 pts`):**
   - Require the elevated window (`z_rob >= 1.8`) to persist across **`>= 60–90s`** (`>= 6` clean pings and `>= 70%` duty cycle inside a 2-minute sliding window).
   - Brief spikes (like the `7.5s` / `4`-ping peak at `>= 52` in Mirpur-13) score `0 pts` on dwell.

4. **Independent Multi-Radio + 4G Cellular Stress (`0–15 pts`):**
   - Require concurrent physical tower congestion alongside mobile carry radios:
     - `cell_load_percent >= max(65, P50_cell_hr + 15)`
     - `wifi_hotspot_count >= 5` AND `raw_ble_count >= P90_ble`
   - Co-rise across cellular + hotspot + BLE awards `15 pts`; single-radio BLE spike alone with calm 4G (`<= 58%`) awards `0 pts`.

5. **Verified Mobility Coherence (`0–10 pts`):**
   - With displacement-verified `speed_kmh`:
     - `STATIC_BLOCKADE`: `static_percent >= 75%` held `>= 90s` + cellular stress (`>= 65%`) -> `10 pts`.
     - `PROCESSION_SURGE`: scanner displacement `1.5–8.0 km/h` + high `close_ble_count` turnover -> `10 pts`.

6. **Cross-Source Corroboration (`+15 pts` & Alert Tier Gate):**
   - Single app meeting Score `>= 65` (with `>= 3` active signals) -> emit `LOCAL_ELEVATED` (visible in admin telemetry diagnostics, suppressed from public/mobile push map alerts).
   - **`>= 2` independent scanners within `150m` OR active `<= 3h` Gold/Silver news alert** (`news_corroborated == true`) -> escalate to `VERIFIED_CROWD_ANOMALY` (`+15 pts`, `>= 80` total) and trigger route/map disruption warnings.

---

## 5. Backtest Result on Logged Mirpur-13 Data (`337` Deduplicated Pings)

| Rule Evaluated on Mirpur-13 Logs (`2026-12-07 21:09–21:40`) | Triggered Scans | False Positive Rate |
|---|---:|---:|
| Current production rule (`total >= 25` or `cell >= 75%`) | `196 / 337` (`199 / 353` raw) | **`58.2%`** (`56.4%` raw) |
| Adaptive threshold / Robust Z `>= 2.5` only (`total >= 52`) | `4 / 337` (max `7.5s` streak) | `1.2%` |
| Adaptive (`>= 52`) + Close RSSI (`avg_rssi >= -75 dBm`) | **`0 / 337`** | **`0.0%`** |
| Adaptive (`>= 52`) + Cell Stress (`cell_load >= 65%`) | **`0 / 337`** | **`0.0%`** |
| Adaptive + Dwell (`>= 60s`) + Cell + Hotspot Co-Rise | **`0 / 337`** | **`0.0%`** |

---

## 6. Phased Implementation Plan & Verification Steps

### Phase 1 — Backend Rolling Anomaly Engine (No App Rebuild Needed First)
1. **File:** [crowd_service.py](file:///Users/sabihakhairohi/Projects/news-alert/real-time-alert/backend/app/services/crowd_service.py)
   - Keep `_build_primary_telemetry_entry()` and `crowd_telemetry_*.jsonl` appends **100% intact**.
   - Add per-scanner sliding `2-min` ring buffer (`dedup dt < 2s`, exclude cold-reset drops `< 0.30 * trailing_median`, GPS displacement speed check).
   - Wire `_score_area_profile()` hourly/area `P50`, `MAD`, `P90`, and `suggested_adaptive_threshold` directly into `get_live_crowd_snapshot()` and `classify_crowd_pattern()`.
   - Add additive response/telemetry fields: `anomaly_score`, `anomaly_tier` (`NORMAL | LOCAL_ELEVATED | VERIFIED_ANOMALY`), and `anomaly_reasons` (`<= 5` compact strings).
2. **File:** [ble-crowd-dashboard.tsx](file:///Users/sabihakhairohi/Projects/news-alert/real-time-alert/frontend/src/components/features/crowd/ble-crowd-dashboard.tsx)
   - Display `Anomaly Score / Tier` alongside `False Alert Risk` so admins can audit why borderline events were suppressed or escalated.

### Phase 2 — Android Scanner Signal Purity & Additive JSONL Fields
1. **File:** [BigWarnBleScannerModule.kt](file:///Users/sabihakhairohi/Projects/news-alert/real-time-alert/mobile/plugins/android/BigWarnBleScannerModule.kt)
   - Expand `tvComputerIotRegex` / wearable matchers to filter smart ACs (`GR-AC`, `U-ACG`, `TY`), TVs (`BRAVIA`, `43" FHD`), smartwatches/bands (`Forerunner`, `BSW`, `Band`), and dashcams/scooters (`70mai`, `CarLink`, `Ninebot`, `LEDDMX`).
   - Add GPS displacement guard so stale `lastLocation.speed` is zeroed when coordinates move `< 5m` in `10s`.
   - Emit 3 additive JSONL/API metrics while keeping all existing counts unchanged:
     - `close_ble_count` (`rssi >= -75 dBm`)
     - `persistent_ble_count` (`packetCount >= 3` across `>= 2` scans)
     - `gps_displaced_speed_kmh`

### Phase 3 — Positive Ground-Truth Field Calibration
- Using the unchanged JSONL logger, capture `2` short field sessions (`5–10 min` each):
  1. **True Crowd / Traffic Bottleneck** (packed evening bus stand / signal chokepoint in Dhaka)
  2. **Moving Transit Flow** (bus/rickshaw corridor at `12–25 km/h`)
- Replay combined positive + negative JSONL files offline to lock the final ROC threshold weights (`>= 65` `LOCAL_ELEVATED`, `>= 80` `VERIFIED_ANOMALY`) before tightening mobile alert push triggers.
