"""raw_private -> raw: same rows, same order, with identifying or copyrighted fields removed.

Crowd: device_id -> collector code (C1..Cn); device_label and detected_models dropped (they hold
phone names and household Wi-Fi names); lat/lon rounded to 2 decimals (about 1 km).
News: article body, description, author and keywords dropped; the link, headline and tags stay.
"""
import hashlib
import json
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PRIV, RAW = ROOT / "data" / "raw_private", ROOT / "data" / "raw"
CROWD_DROP = ("device_id", "device_label", "detected_models")
NEWS_DROP = ("body", "description", "author", "keywords")


def read(path):
    with path.open(encoding="utf-8") as fh:
        return [json.loads(line) for line in fh if line.strip()]


def write(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        path.chmod(0o644)
    with path.open("w", encoding="utf-8") as fh:
        fh.writelines(json.dumps(r, ensure_ascii=False) + "\n" for r in rows)
    path.chmod(0o444)


def main() -> None:
    crowd = {p: read(p) for p in sorted((PRIV / "crowd").glob("*.jsonl"))}
    counts = Counter(r["device_id"] for rows in crowd.values() for r in rows)
    # Codes are saved, so a phone keeps the same code when more phones join later.
    book = PRIV / "collector_codes.json"
    code = json.loads(book.read_text()) if book.exists() else {}
    for dev, _ in counts.most_common():
        code.setdefault(dev, f"C{len(code) + 1}")
    book.write_text(json.dumps(code, indent=1))
    for path, rows in crowd.items():
        out = []
        for r in rows:
            clean = {k: v for k, v in r.items() if k not in CROWD_DROP}
            clean["lat"], clean["lon"] = round(r["lat"], 2), round(r["lon"], 2)
            key = f"{code[r['device_id']]}|{r['ts']}"
            clean = {"scan_id": "S" + hashlib.sha256(key.encode()).hexdigest()[:12],
                     "collector": code[r["device_id"]], "source": "bigwarn_android_app",
                     **{k: v for k, v in clean.items() if k != "scan_id"}}
            out.append(clean)
        write(RAW / "crowd" / path.name, out)
    n = 0
    for path in sorted((PRIV / "news").glob("*.jsonl")):
        out = []
        for r in read(path):
            clean = {"article_id": "N" + hashlib.sha256(r["url"].encode()).hexdigest()[:12],
                     "has_full_text": bool((r.get("body") or "").strip()) and "news.google.com" not in r["url"]}
            clean.update({k: v for k, v in r.items() if k not in NEWS_DROP})
            out.append(clean)
        n += len(out)
        write(RAW / "news" / path.name, out)
    print(f"de-identified {sum(counts.values())} scans from {len(counts)} collectors and {n} articles")


if __name__ == "__main__":
    main()
