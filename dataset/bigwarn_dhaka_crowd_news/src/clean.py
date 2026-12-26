"""raw -> interim -> processed, plus the quality audit, collection log and frozen split.

Every cleaning rule states its reason. Raw files are only read.
"""
import json
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.model_selection import StratifiedGroupKFold

ROOT = Path(__file__).resolve().parents[1]
RAW, INTERIM, PROC, DOCS, RES = (ROOT / p for p in ("data/raw", "data/interim", "data/processed", "docs", "results"))
SEED = 42
VISIT_GAP_S = 600          # a pause of 10+ minutes, or a new area, starts a new visit
REPEAT_WINDOW_S = 30
CELL_DEFAULT = (-85, -9)   # values the server writes when the phone sends no cell reading
LEVELS = ["low", "moderate", "high"]
SENSORS = ["raw_ble_count", "bt_classic_count", "wifi_mobile_count", "wifi_ap_count", "filtered_total_count",
           "cell_rsrp_dbm", "cell_rsrq_db", "cell_load_percent", "cell_tower_count", "avg_rssi_dbm", "lat", "lon"]
audit = []


def note(table, check, count, total, action):
    audit.append({"table": table, "check": check, "count": int(count), "rows_checked": int(total),
                  "percent": round(100 * count / total, 2), "action": action})


def in_window(times):
    """Rows inside the approved collection period in docs/collection_window.json (null = no limit)."""
    w = json.loads((DOCS / "collection_window.json").read_text())
    day = times.dt.strftime("%Y-%m-%d")
    return day.ge(w["start"] or "0000") & day.le(w["end"] or "9999")


def load(sub):
    rows = []
    for path in sorted((RAW / sub).glob("*.jsonl")):
        with path.open(encoding="utf-8") as fh:
            rows += [{**json.loads(line), "raw_file": path.name} for line in fh if line.strip()]
    return pd.DataFrame(rows)


def km(lat1, lon1, lat2, lon2):
    lat1, lon1, lat2, lon2 = map(np.radians, (lat1, lon1, lat2, lon2))
    a = np.sin((lat2 - lat1) / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin((lon2 - lon1) / 2) ** 2
    return 2 * 6371 * np.arcsin(np.sqrt(a))


def clean_news(gaz):
    n = load("news")
    n = n[in_window(pd.to_datetime(n.ingested_at, utc=True, format="ISO8601").dt.tz_convert("Asia/Dhaka"))]
    t = len(n)
    if not t:
        raise SystemExit("No news inside docs/collection_window.json yet.")
    note("news", "missing headline, URL or publish time", n[["headline", "url", "published"]].isna().any(axis=1).sum(), t, "none needed")
    note("news", "duplicate URL", n.duplicated("url").sum(), t, "keep first")
    n = n.drop_duplicates("url").copy()
    n["via_google_news"] = n.url.str.contains("news.google.com", regex=False)
    n["ingested_at"] = pd.to_datetime(n.ingested_at, utc=True, format="ISO8601").dt.tz_convert("Asia/Dhaka")
    pub = pd.to_datetime(n.published, utc=True, format="ISO8601").dt.tz_convert("Asia/Dhaka")
    # Collector bug: GMT times from Google News were stored as Dhaka time, 6 hours early.
    # Records written after the fix carry time_schema 2 and must not be shifted again.
    schema = n["time_schema"] if "time_schema" in n else pd.Series(np.nan, index=n.index)
    wrong = n.via_google_news & schema.isna()
    fixed = pub.where(~wrong, pub + pd.Timedelta(hours=6))
    late = fixed > n.ingested_at + pd.Timedelta(minutes=15)
    note("news", "publish time 6 h early (GMT read as Dhaka time)", wrong.sum(), t, "add 6 hours")
    note("news", "publish time after collection, once corrected", late.sum(), t, "flag in publish_time_suspect")
    n["published"], n["publish_time_suspect"] = fixed, late
    note("news", "headline-only record (no article text)", (~n.has_full_text).sum(), t, "keep; flag in has_full_text")
    norm = n.headline.str.lower().str.replace(r"\W+", " ", regex=True).str.strip()
    n["repeat_headline"] = norm.duplicated()
    note("news", "same headline under another URL", n.repeat_headline.sum(), t, "keep (separate reports); flag in repeat_headline")
    note("news", "disruption articles", n.is_disruption.sum(), t, "none; class imbalance is reported")
    n["event_types"] = n.event_types.map(lambda v: "|".join(v or []))
    locs = n.locations.map(lambda v: v or [])
    n["locations"] = locs.map("|".join)
    n["event_primary"] = n.event_types.str.split("|").str[0].replace("", "none")
    n["in_dhaka"] = locs.map(lambda v: any(gaz.city.get(x) == "Dhaka" for x in v))
    keep = ["article_id", "source", "site_key", "lang", "url", "headline", "section", "published", "ingested_at", "word_count",
            "has_full_text", "via_google_news", "publish_time_suspect", "repeat_headline", "is_disruption",
            "event_primary", "event_types", "locations", "in_dhaka"]
    return n[keep].sort_values("ingested_at"), t


def clean_crowd(news, gaz):
    c = load("crowd")
    c = c[in_window(pd.to_datetime(c.ts, unit="s", utc=True).dt.tz_convert("Asia/Dhaka"))]
    if c.empty:
        raise SystemExit("No crowd scans inside docs/collection_window.json yet.")
    c = c.sort_values(["collector", "ts"]).reset_index(drop=True)
    flag = c["cell_signal_defaulted"] if "cell_signal_defaulted" in c else pd.Series(np.nan, index=c.index)
    c = c.drop(columns="cell_signal_defaulted", errors="ignore")
    t = len(c)
    note("crowd", "missing values (any column)", c.drop(columns="scan_id").isna().any(axis=1).sum(), t, "none needed")
    note("crowd", "duplicate scan ID", c.scan_id.duplicated().sum(), t, "none needed")
    bad = (c.total_crowd_around_me != 1 + c.raw_ble_count + c.wifi_mobile_count) | \
          (c.static_devices + c.moving_devices != c.total_crowd_around_me)
    note("crowd", "device totals do not add up", bad.sum(), t, "none needed")
    note("crowd", "outside Bangladesh", (~(c.lat.between(20.5, 26.7) & c.lon.between(88, 92.8))).sum(), t, "none needed")
    # Newer scans say whether the phone sent a reading; older ones are recognised by the default pair.
    guess = c.cell_rsrp_dbm.eq(CELL_DEFAULT[0]) & c.cell_rsrq_db.eq(CELL_DEFAULT[1])
    c["cell_signal_defaulted"] = guess.where(flag.isna(), flag.eq(True))
    note("crowd", "cell signal equals the server default (hidden missing value)", c.cell_signal_defaulted.sum(), t, "set cell signal fields to missing")
    note("crowd", "GPS accuracy worse than 100 m", c.accuracy_m.gt(100).sum(), t, "keep; flag in gps_low_accuracy")
    q1, q3 = c.total_crowd_around_me.quantile([.25, .75])
    note("crowd", "crowd count above Q3 + 1.5 IQR", c.total_crowd_around_me.gt(q3 + 1.5 * (q3 - q1)).sum(), t, "keep; real busy places, not errors")
    gap = c.groupby("collector").ts.diff()
    new = gap.isna() | gap.gt(VISIT_GAP_S) | c.area.ne(c.groupby("collector").area.shift())
    c["visit_id"] = "V" + new.cumsum().astype(str).str.zfill(3)
    same = (c[SENSORS] == c.groupby("collector")[SENSORS].shift()).all(axis=1) & gap.lt(REPEAT_WINDOW_S)
    note("crowd", "repeats the previous scan exactly within 30 s (cached sensor reading)", same.sum(), t, "drop; it adds no new measurement")
    INTERIM.mkdir(parents=True, exist_ok=True)
    c.assign(repeated_reading=same).to_csv(INTERIM / "crowd_merged.csv", index=False)
    before = c.copy()

    # Collection log: one line per visit, taken from the scans themselves.
    c["when"] = pd.to_datetime(c.ts, unit="s", utc=True).dt.tz_convert("Asia/Dhaka")
    log = c.assign(rep=same).groupby("visit_id").agg(
        collector=("collector", "first"), area=("area", "first"), start=("when", "min"), end=("when", "max"),
        scans=("scan_id", "size"), repeated_dropped=("rep", "sum"), raw_file=("raw_file", "first")).reset_index()
    for col in ("start", "end"):
        log[col] = log[col].dt.strftime("%Y-%m-%d %H:%M:%S")
    log.to_csv(DOCS / "collection_log.csv", index=False)

    c = c[~same].copy()
    c.loc[c.cell_signal_defaulted, ["cell_rsrp_dbm", "cell_rsrq_db", "cell_load_percent"]] = np.nan
    c["recorded_at"] = c.when.dt.strftime("%Y-%m-%dT%H:%M:%S%z")
    c["is_weekend"] = c.weekday.isin(["Fri", "Sat"])
    c["part_of_day"] = pd.cut(c.hour_dhaka, [-1, 5, 11, 16, 20, 23], labels=["night", "morning", "afternoon", "evening", "late_evening"])
    c["is_major_hub"] = c.peak_threshold.eq(45)
    c["gps_low_accuracy"] = c.accuracy_m.gt(100)
    c["crowd_level"] = pd.cut(c.total_crowd_around_me, [0, 9, 24, np.inf], labels=LEVELS)

    # Integration: disruption news in the 24 hours before each scan.
    ev = news[news.is_disruption]
    start = news.ingested_at.min()
    pts = [(i, x) for i, v in zip(ev.ingested_at, ev.locations) for x in v.split("|") if x in gaz.index and x != "Dhaka"]
    ptime = pd.Series(pd.to_datetime([p[0] for p in pts]))
    plat, plon = (gaz.loc[[p[1] for p in pts], k].to_numpy() for k in ("lat", "lon"))
    ev_dhaka = ev[ev.in_dhaka].ingested_at
    near_by_area = {a: km(gaz.lat[a], gaz.lon[a], plat, plon) <= 3 for a in c.area.unique()}
    near, city = [], []
    for when, area in zip(c.when, c.area):
        lo = when - pd.Timedelta(hours=24)
        if lo < start:
            near.append(np.nan); city.append(np.nan)
            continue
        near.append(int((near_by_area[area] & ptime.between(lo, when, inclusive="left").to_numpy()).sum()))
        city.append(int(ev_dhaka.between(lo, when, inclusive="left").sum()))
    c["news_events_24h_3km"], c["news_events_24h_dhaka"] = near, city
    note("crowd", "no 24 h of news before the scan", pd.isna(near).sum(), len(c), "leave missing")
    keep = ["scan_id", "collector", "source", "visit_id", "recorded_at", "day", "hour_dhaka", "part_of_day", "weekday", "is_weekend",
            "area", "is_major_hub", "lat", "lon", "gps_low_accuracy", "accuracy_m", "speed_kmh", "mobility_state",
            "raw_ble_count", "bt_classic_count", "wifi_mobile_count", "wifi_hotspot_count", "wifi_p2p_count", "wifi_lan_count",
            "wifi_ap_count", "filtered_audio_count", "filtered_other_count", "avg_rssi_dbm",
            "cell_rsrp_dbm", "cell_rsrq_db", "cell_load_percent", "cell_tower_count", "cell_network_type", "cell_signal_defaulted",
            "static_devices", "moving_devices", "static_percent", "total_crowd_around_me", "density_per_100m2",
            "peak_threshold", "exceeds_peak", "news_events_24h_3km", "news_events_24h_dhaka", "crowd_level"]
    return c[keep].reset_index(drop=True), before, t


def main() -> None:
    gaz = pd.read_csv(DOCS / "area_gazetteer.csv").set_index("area")
    PROC.mkdir(parents=True, exist_ok=True)
    news, n_raw = clean_news(gaz)
    crowd, before, c_raw = clean_crowd(news, gaz)
    news.to_csv(PROC / "news_articles.csv", index=False)
    crowd.to_csv(PROC / "crowd_scans.csv", index=False)

    crowd.groupby(["area", "day", "hour_dhaka"]).agg(
        scans=("scan_id", "size"), visits=("visit_id", "nunique"), median_devices=("total_crowd_around_me", "median"),
        max_devices=("total_crowd_around_me", "max"), mean_cell_load=("cell_load_percent", "mean"),
        news_events_24h_3km=("news_events_24h_3km", "max")).round(2).reset_index().to_csv(PROC / "crowd_area_hourly.csv", index=False)

    # Whole visits go to one side only: scans 2.5 s apart are near copies, so a random split would leak.
    # Visits differ in size, so take the most class-balanced fold. Chosen on class mix, never on model scores.
    overall = crowd.crowd_level.value_counts(normalize=True)

    def imbalance(fold):
        mix = crowd.iloc[fold[1]].crowd_level.value_counts(normalize=True)
        return (mix - overall).abs().sum() + abs(len(fold[1]) / len(crowd) - 0.2)

    candidates = [f for s in range(SEED, SEED + 40)
                  for f in StratifiedGroupKFold(5, shuffle=True, random_state=s).split(crowd, crowd.crowd_level, crowd.visit_id)]
    train, test = min(candidates, key=imbalance)
    crowd.iloc[train].to_csv(PROC / "train.csv", index=False)
    crowd.iloc[test].to_csv(PROC / "test.csv", index=False)

    pd.DataFrame(audit).to_csv(RES / "quality_audit.csv", index=False)
    cols = ["total_crowd_around_me", "raw_ble_count", "wifi_mobile_count", "wifi_ap_count", "cell_rsrp_dbm", "cell_load_percent", "speed_kmh"]
    stats = pd.concat({"before": before[cols].describe().T, "after": crowd[cols].describe().T}).round(2)
    stats.rename_axis(["stage", "attribute"]).to_csv(RES / "before_after.csv")
    print(f"crowd {c_raw} -> {len(crowd)} scans, {crowd.visit_id.nunique()} visits, {crowd.area.nunique()} areas; news {n_raw} -> {len(news)}")
    print(pd.DataFrame({k: v.crowd_level.value_counts() for k, v in (("all", crowd), ("train", crowd.iloc[train]), ("test", crowd.iloc[test]))}))


if __name__ == "__main__":
    main()
