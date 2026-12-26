# Anonymisation note

| Field | Risk | Action |
|---|---|---|
| `device_id`, `device_label` | Identifies the phone | Replaced by a code (C1–C3); label deleted |
| `detected_models` | Holds household Wi-Fi names and personal device names | Deleted |
| `lat`, `lon` | Shows home and work | Rounded to 2 decimals (about 1 km) |
| Article text, description, author | Copyright and names | Deleted; the link and headline stay |

## Remaining risk
Time and area together still trace collector C1's routine: late-night scans in one area may suggest where they live. **C1 must agree to this in writing before release.** For a public release, consider removing exact times or dropping night scans.

People carrying nearby devices were not asked for consent. Only counts are released, so none can be singled out. Headlines may name people already in the news.

Original files stay in `data/raw_private/`, which must never be shared or committed.
