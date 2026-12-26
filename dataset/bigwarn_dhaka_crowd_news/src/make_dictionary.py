"""Write docs/data_dictionary.csv. Ranges are computed from the released files; stops if a column has no description."""
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
D = {
 "crowd_scans.csv": {
  "scan_id": ("ID", "", "Unique scan ID (hash of collector code and time)"), "collector": ("nominal", "", "Phone that made the scan, as a code"),
  "source": ("nominal", "", "Collection instrument"), "visit_id": ("nominal", "", "Unbroken stay in one area; a 10-minute pause or a new area starts a new one. Use for grouping"),
  "recorded_at": ("datetime", "Dhaka time", "Time the server received the scan"), "day": ("date", "", "Calendar day"),
  "hour_dhaka": ("numeric", "hour", "Hour of day"), "part_of_day": ("ordinal", "", "night 0-5, morning 6-11, afternoon 12-16, evening 17-20, late_evening 21-23"),
  "weekday": ("nominal", "", "Day of week"), "is_weekend": ("binary", "", "Friday or Saturday"),
  "area": ("nominal", "", "Nearest place in area_gazetteer.csv"), "is_major_hub": ("binary", "", "Area is on the app's list of major hubs"),
  "lat": ("numeric", "degrees", "Latitude, rounded to about 1 km for privacy"), "lon": ("numeric", "degrees", "Longitude, rounded to about 1 km for privacy"),
  "gps_low_accuracy": ("binary", "", "accuracy_m is above 100"), "accuracy_m": ("numeric", "metres", "GPS error radius reported by the phone"),
  "speed_kmh": ("numeric", "km/h", "Phone speed from GPS"), "mobility_state": ("ordinal", "", "App rule from static share and speed. STATIC if at least 68% of devices are static or speed is under 3.5; SLOW_MOVING if at least 42% or under 10; otherwise MOVING"),
  "raw_ble_count": ("numeric", "devices", "Bluetooth Low Energy phones and unidentified devices, after filtering accessories"), "bt_classic_count": ("numeric", "devices", "Bluetooth Classic devices; not added to the total"),
  "wifi_mobile_count": ("numeric", "devices", "Phones seen by Wi-Fi = hotspot + peer-to-peer + LAN"), "wifi_hotspot_count": ("numeric", "devices", "Mobile hotspots"),
  "wifi_p2p_count": ("numeric", "devices", "Wi-Fi Direct peers"), "wifi_lan_count": ("numeric", "devices", "Phones on the same Wi-Fi network"),
  "wifi_ap_count": ("numeric", "routers", "Fixed Wi-Fi routers; not counted as crowd"), "filtered_audio_count": ("numeric", "devices", "Earbuds, watches and tags left out of the total"),
  "filtered_other_count": ("numeric", "devices", "TVs, PCs and similar left out of the total"), "avg_rssi_dbm": ("numeric", "dBm", "Mean signal strength of detected devices"),
  "cell_rsrp_dbm": ("numeric", "dBm", "4G signal power"), "cell_rsrq_db": ("numeric", "dB", "4G signal quality"),
  "cell_load_percent": ("numeric", "%", "Estimated cell tower load; an estimate, not an operator figure"), "cell_tower_count": ("numeric", "towers", "Visible cell towers"),
  "cell_network_type": ("nominal", "", "Mobile network type"), "cell_signal_defaulted": ("binary", "", "Cell signal equalled the server default and was set to missing"),
  "static_devices": ("numeric", "devices", "Devices judged not moving, including the phone itself when still"), "moving_devices": ("numeric", "devices", "Total minus static devices"),
  "static_percent": ("numeric", "%", "Static share of all devices"), "total_crowd_around_me": ("numeric", "devices", "1 (own phone) + raw_ble_count + wifi_mobile_count. A count of devices, not people"),
  "density_per_100m2": ("numeric", "devices per 100 m2", "Total over a circle with an assumed 50 m radius"), "peak_threshold": ("numeric", "devices", "App alert threshold: 45 in major hubs, 25 elsewhere"),
  "exceeds_peak": ("binary", "", "Total is at or above peak_threshold, or cell load is at least 75%"),
  "news_events_24h_3km": ("numeric", "place mentions", "Disruption-news place mentions within 3 km of the area centre in the 24 h before the scan"),
  "news_events_24h_dhaka": ("numeric", "articles", "Disruption articles naming a Dhaka place in the 24 h before the scan"),
  "crowd_level": ("ordinal, TARGET", "", "low 1-9, moderate 10-24, high 25 or more devices")},
 "news_articles.csv": {
  "article_id": ("ID", "", "Unique article ID (hash of URL)"), "source": ("nominal", "", "News portal"), "site_key": ("nominal", "", "Portal code"), "lang": ("nominal", "", "bn = Bangla, en = English"),
  "url": ("text", "", "Link to the original article"), "headline": ("text", "", "Headline as published; rights stay with the publisher"), "section": ("nominal", "", "Section taken from the URL"),
  "published": ("datetime", "Dhaka time", "Publish time, with the 6-hour Google News error corrected"), "ingested_at": ("datetime", "Dhaka time", "Time collected"),
  "word_count": ("numeric", "words", "Length of the text collected"), "has_full_text": ("binary", "", "Tags were made from the article text, not only the headline"),
  "via_google_news": ("binary", "", "Collected through the Google News feed"), "publish_time_suspect": ("binary", "", "Publish time is after collection time"),
  "repeat_headline": ("binary", "", "Same headline already seen under another URL"), "is_disruption": ("binary, RULE LABEL", "", "Keyword rule found an event and a place; not checked by a person"),
  "event_primary": ("nominal, RULE LABEL", "", "First event type found, or none"), "event_types": ("nominal set", "", "All event types found, separated by |"),
  "locations": ("nominal set", "", "All places found, separated by |"), "in_dhaka": ("binary", "", "At least one place is in Dhaka")},
 "crowd_area_hourly.csv": {
  "area": ("nominal", "", "Area name"), "day": ("date", "", "Calendar day"), "hour_dhaka": ("numeric", "hour", "Hour of day"), "scans": ("numeric", "scans", "Scans in the group"),
  "visits": ("numeric", "visits", "Separate visits in the group"), "median_devices": ("numeric", "devices", "Median of total_crowd_around_me"), "max_devices": ("numeric", "devices", "Maximum of total_crowd_around_me"),
  "mean_cell_load": ("numeric", "%", "Mean estimated cell load"), "news_events_24h_3km": ("numeric", "place mentions", "Highest value in the group")}}
FREE = {"url", "headline", "section", "locations", "event_types", "source", "site_key", "area"}


def main() -> None:
    out = []
    for name, spec in D.items():
        d = pd.read_csv(ROOT / "data/processed" / name)
        if set(d.columns) != set(spec):
            raise SystemExit(f"{name}: dictionary and columns differ: {sorted(set(d.columns) ^ set(spec))}")
        for col, (kind, unit, text) in spec.items():
            s = d[col].dropna()
            if kind.startswith("ID") or kind.startswith("text"):
                valid = "unique" if s.is_unique else "free text"
            elif s.dtype == bool or kind.startswith("binary"):
                valid = "True / False"
            elif pd.api.types.is_numeric_dtype(s) or kind.startswith("date"):
                valid = f"{s.min()} to {s.max()}"
            elif col in FREE and s.nunique() > 16 or s.nunique() > 20:
                valid = f"{s.nunique()} distinct values"
            else:
                valid = " / ".join(sorted(map(str, s.unique())))
            out.append([name, col, kind, unit, valid, "empty cell" if d[col].isna().any() else "none missing", int(d[col].isna().sum()), text])
    pd.DataFrame(out, columns=["file", "attribute", "type", "unit", "observed_values", "missing_code", "missing_count", "meaning"]).to_csv(ROOT / "docs/data_dictionary.csv", index=False)
    print(f"{len(out)} attributes described")


if __name__ == "__main__":
    main()
