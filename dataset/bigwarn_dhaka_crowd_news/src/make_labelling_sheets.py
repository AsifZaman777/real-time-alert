"""Draw a fixed random sample of news for two people to label independently.

The rule's own label is hidden from the annotators and kept in labelling_key.csv. Existing sheets are
never overwritten, so finished work cannot be lost.
"""
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs" / "labelling"


def main() -> None:
    n = pd.read_csv(ROOT / "data/processed/news_articles.csv")
    n = n[~n.repeat_headline]
    hits, rest = n[n.is_disruption], n[~n.is_disruption]
    # At least 10% of rule-tagged disruptions, plus the same number of the others to find missed events.
    size = -(-len(hits) // 10)
    pick = pd.concat([hits.sample(size, random_state=42), rest.sample(size, random_state=42)]).sample(frac=1, random_state=42)
    OUT.mkdir(parents=True, exist_ok=True)
    pick[["article_id", "is_disruption", "event_primary"]].to_csv(OUT / "labelling_key.csv", index=False)
    for who in ("annotator_1", "annotator_2"):
        path = OUT / f"{who}.csv"
        if path.exists():
            print(f"kept existing {path.name}")
            continue
        pick[["article_id", "lang", "headline", "url"]].assign(label="", comment="").to_csv(path, index=False, encoding="utf-8-sig")
    print(f"{len(pick)} articles to label")


if __name__ == "__main__":
    main()
