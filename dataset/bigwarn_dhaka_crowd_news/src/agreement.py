"""Cohen's kappa between the two annotators, then the keyword rule against the labels they agree on."""
from pathlib import Path

import pandas as pd
from sklearn.metrics import cohen_kappa_score

DIR = Path(__file__).resolve().parents[1] / "docs" / "labelling"
LABELS = ["none", "gunfire", "murder", "fire", "clash", "blockade", "strike", "procession", "accident", "waterlogging", "power_outage"]


def main() -> None:
    a, b = (pd.read_csv(DIR / f"annotator_{i}.csv", encoding="utf-8-sig", dtype=str).set_index("article_id").label for i in (1, 2))
    d = pd.concat([a, b], axis=1, keys=["a", "b"]).apply(lambda s: s.str.strip().str.lower())
    done = d.dropna()
    if len(done) < len(d):
        raise SystemExit(f"Not finished: both annotators have labelled {len(done)} of {len(d)} articles.")
    unknown = set(done.a) | set(done.b)
    if unknown - set(LABELS):
        raise SystemExit(f"Unknown labels: {sorted(unknown - set(LABELS))}")
    agreed = done[done.a == done.b].join(pd.read_csv(DIR / "labelling_key.csv").set_index("article_id"))
    tagged, truth = agreed.is_disruption, agreed.a != "none"
    lines = [f"articles: {len(done)}", f"raw agreement: {(done.a == done.b).mean():.3f}",
             f"Cohen's kappa (event type): {cohen_kappa_score(done.a, done.b):.3f}",
             f"Cohen's kappa (disruption yes/no): {cohen_kappa_score(done.a != 'none', done.b != 'none'):.3f}",
             f"rule precision, on agreed articles: {(tagged & truth).sum() / max(1, tagged.sum()):.3f}",
             f"rule-untagged articles that are real disruptions: {(~tagged & truth).sum()} of {(~tagged).sum()}"]
    (DIR / "agreement_report.txt").write_text("\n".join(lines) + "\n")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
