"""Show what is still missing from the collection. Run it after clean.py, every evening."""
import json
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
MIN_SCANS_PER_VISIT, VISITS, PARTS, AREAS = 10, 5, 2, 16


def main() -> None:
    w = json.loads((ROOT / "docs/collection_window.json").read_text())
    c = pd.read_csv(ROOT / "data/processed/crowd_scans.csv")
    size = c.groupby("visit_id").scan_id.transform("size")
    good = c[size >= MIN_SCANS_PER_VISIT]
    by = good.groupby("area").agg(visits=("visit_id", "nunique"), parts_of_day=("part_of_day", "nunique"), days=("day", "nunique"))
    by = by.reindex(sorted(c.area.unique()), fill_value=0)
    by["still_needed"] = [", ".join(x for x in (f"{VISITS - r.visits} visits" if r.visits < VISITS else "",
                          "another time of day" if r.parts_of_day < PARTS else "") if x) or "done" for r in by.itertuples()]
    print(f"window {w['start'] or 'not set'} to {w['end'] or 'open'}; {c.visit_id.nunique()} visits, {good.visit_id.nunique()} with {MIN_SCANS_PER_VISIT}+ scans\n")
    print(by.sort_values("visits", ascending=False).to_string())
    top, phone = c.area.value_counts(normalize=True).iloc[0], c.collector.value_counts(normalize=True).iloc[0]
    small = c.crowd_level.value_counts(normalize=True).reindex(["low", "moderate", "high"], fill_value=0).min()
    checks = [("collection start date is set", bool(w["start"]), w["start"] or "not set"),
              ("at least 1,000 clean scans", len(c) >= 1000, f"{len(c)}"),
              (f"{AREAS} areas with {VISITS}+ visits at {PARTS}+ times of day", (by.still_needed == "done").sum() >= AREAS, f"{(by.still_needed == 'done').sum()}"),
              ("no area above 25% of scans", top <= .25, f"{top:.0%}"),
              ("no phone above 60% of scans", phone <= .6, f"{phone:.0%}"),
              ("smallest crowd level at least 20%", small >= .2, f"{small:.0%}")]
    print()
    for name, ok, value in checks:
        print(f"[{'OK ' if ok else 'TODO'}] {name}: {value}")


if __name__ == "__main__":
    main()
