# BigWarn ডাটা স্কিমা

![BigWarn ডাটা স্কিমা](./schema.png)

## এক নজরে

- এই প্রজেক্টে **কোনো SQL বা NoSQL ডাটাবেজ নেই**। সব ডাটা JSON আর JSONL ফাইলে থাকে, তারপর Cloudflare R2-তে কপি হয়।
- Kafka-র কোড আছে (`backend/ingestion/sinks/kafka_sink.py`), কিন্তু ডিফল্টে বন্ধ (`BIGWARN_KAFKA_ENABLED=false`)।
- Spark-এর কোড আছে (`backend/streaming/spark/elt_jobs.py`), কিন্তু `requirements.txt`-এ `pyspark` কমেন্ট করা। Silver আর Gold এখন সাধারণ Python দিয়েই তৈরি হয় (`backend/lakehouse/elt/medallion_manager.py`)।
- টেবিলগুলোর সম্পর্ক শুধু কোডে মানা হয়। ভুল `area` বা `url` ঢুকলে ফাইল আটকাবে না।

## কোথায় কী থাকে

| ডাটা | সার্ভারের ফাইল (`backend/` থেকে) | Cloudflare R2 |
|---|---|---|
| Bronze, মূল স্ট্রিম | `data/logs/news_stream_<date>.jsonl` | `raw_streams/`, `logs/<y>/<m>/<d>/` |
| Bronze | `lakehouse/storage/bronze/articles/bronze_articles_<date>.jsonl` | `bronze/date=<date>/` |
| Silver | `lakehouse/storage/silver/disruptions/silver_disruptions_<date>.jsonl` | `silver/date=<date>/` |
| Gold | `lakehouse/storage/gold/area_alerts/gold_alerts_<date>.json` | `gold/date=<date>/` |
| ভিড়ের স্ক্যান | `data/crowd/crowd_telemetry_<date>.jsonl` | `crowd/raw/` |
| এলাকার ভিড়ের হিসাব | `lakehouse/storage/gold/crowd_area_profiles.json` | `crowd/gold/` |
| চালু ফোন | `lakehouse/storage/gold/verified_ble_crowd_pings.json` | নেই |
| দেখা হওয়া লিংক | `data/seen_urls.json` | `state/seen_urls.json` |
| নতুন জায়গা | `data/dynamic_locations_cache.json` | নেই |
| পোর্টাল আর জায়গার তালিকা | কোডের ভেতরে: `SITE_DEFS`, `AREA_METADATA` | নেই |
| ব্যাকআপ | ২ দিন পর সার্ভার থেকে মোছা হয় | `retention_archives/date=<date>/ts=<time>/` |

## সম্পর্ক

```mermaid
erDiagram
    SOURCES ||--o{ BRONZE : "key = site_key"
    SOURCES ||--o{ SEEN_URLS : "key prefix"
    BRONZE ||--o| SILVER : "url"
    SILVER }o--o{ GOLD : "area + event_type"
    GOLD ||--|{ GOLD_ARTICLES : "nested, max 12"
    BRONZE ||--o{ GOLD_ARTICLES : "url"
    AREAS ||--o{ SILVER : "primary_area"
    AREAS ||--o{ GOLD : "area"
    AREAS ||--o{ CROWD_TELEMETRY : "area"
    CROWD_TELEMETRY }o--|| CROWD_AREA_PROFILES : "area"
```

## সার্ভারের অবস্থা (২৫ ডিসেম্বর ২০২৬, রাত ১:৩০)

| বিষয় | সংখ্যা |
|---|---|
| Bronze, ২৪ ডিসেম্বর | ৪,৪৪৬ |
| Silver | ৩৩৩ |
| Gold অ্যালার্ট | ১৫২ (৭৬টায় দুই বা বেশি পত্রিকা) |
| ভিড়ের স্ক্যান | ৪,৬৬৭ (১৬ এলাকা) |
| R2 | ৩,১৯৯ ফাইল, ১৫.১৯ GB (ফ্রি সীমা ১০ GB) |

R2-এর ১৪.৩৪ GB-ই `retention_archives/`, মানে একই দিনের বারবার নেওয়া ব্যাকআপ।

## যেগুলো ঠিক করা দরকার

1. **Google News-এর সময় ৬ ঘণ্টা পিছিয়ে।** `_normalize_article_ts()` শুধু ভবিষ্যতের সময় ঠিক করে, পিছিয়ে থাকা সময় ধরে না। তাই এই খবরগুলো `is_recent_3h` হয় না।
2. **ব্যাকআপ জমে যাচ্ছে।** প্রতি দিনের জন্য শুধু শেষ কপিটা রাখলে R2-এর জায়গা অনেক কমবে।
3. **ব্যক্তিগত তথ্য।** `CROWD_TELEMETRY`-তে `device_id`, `device_label`, `detected_models` আর সঠিক `lat/lon` থাকে। ওপেন সোর্স করার আগে এগুলো সরাতে হবে।
