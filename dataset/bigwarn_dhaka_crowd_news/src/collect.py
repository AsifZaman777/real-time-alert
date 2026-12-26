"""Download a frozen, read-only snapshot of the collected files from cloud storage.

The scans are recorded by the BigWarn mobile app (backend/app/services/crowd_service.py) and the
news by backend/ingestion/scraper/live_news_stream.py. This script only downloads; it never writes
to the bucket. A local file is replaced only when the cloud copy is larger, such as a day still in
progress. Files are append-only, so a smaller cloud copy is reported and never taken.
"""
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlparse

import boto3
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[1]
# The assignment deployment has its own bucket. The first file loaded wins.
load_dotenv(ROOT.parents[1] / "backend" / ".env.assignment")
load_dotenv(ROOT.parents[1] / "backend" / ".env")
OUT = ROOT / "data" / "raw_private"


def main() -> None:
    u = urlparse(os.environ["S3_ENDPOINT_URL"].strip())
    s3 = boto3.client("s3", endpoint_url=f"{u.scheme}://{u.netloc}",
                      aws_access_key_id=os.environ["AWS_ACCESS_KEY_ID"],
                      aws_secret_access_key=os.environ["AWS_SECRET_ACCESS_KEY"],
                      region_name=os.getenv("AWS_DEFAULT_REGION", "auto"))
    bucket = os.environ["S3_LAKEHOUSE_BUCKET"]
    jobs = []
    for prefix, sub in (("crowd/raw/", "crowd"), ("raw_streams/", "news")):
        for page in s3.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=prefix):
            for obj in page.get("Contents", []):
                target = OUT / sub / Path(obj["Key"]).name
                have = target.stat().st_size if target.exists() else -1
                if obj["Size"] > have:
                    jobs.append((obj["Key"], target))
                elif obj["Size"] < have:
                    print(f"WARNING: cloud copy of {target.name} is smaller than yours; kept yours")

    def fetch(job):
        key, target = job
        target.parent.mkdir(parents=True, exist_ok=True)
        part = target.with_suffix(".part")
        s3.download_file(bucket, key, str(part))
        part.chmod(0o444)
        part.replace(target)

    with ThreadPoolExecutor(8) as pool:
        list(pool.map(fetch, jobs))
    print(f"downloaded {len(jobs)} new or updated files into {OUT}")


if __name__ == "__main__":
    main()
