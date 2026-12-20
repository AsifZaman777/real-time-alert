import type { NewsArticle } from "@/types/news";
import { dhakaDate, dhakaHour, parseTs } from "@/lib/time";

export function isDisruption(it: NewsArticle): boolean {
  return Boolean(it.is_disruption || (it.event_types && it.event_types.length > 0));
}

export function articleLang(it: NewsArticle): "en" | "bn" {
  const l = (it.lang || it.language || "en").toString().toLowerCase();
  return l === "bn" ? "bn" : "en";
}

/** Minutes between publication and ingestion; null when either is missing. */
export function getLagMinutes(art: NewsArticle): number | null {
  if (typeof art.lag_minutes === "number") return art.lag_minutes;
  const p = parseTs(art.published_at || art.published);
  const i = parseTs(art.crawled_at || art.ingested_at);
  if (p === null || i === null) return null;
  return Math.round((i - p) / 60000);
}

export function quantile(sorted: number[], q: number): number | null {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export const LAG_BUCKETS: Array<{ key: string; label: string; max: number }> = [
  { key: "5", label: "≤5m", max: 5 },
  { key: "15", label: "5–15m", max: 15 },
  { key: "30", label: "15–30m", max: 30 },
  { key: "60", label: "30–60m", max: 60 },
  { key: "120", label: "1–2h", max: 120 },
  { key: "360", label: "2–6h", max: 360 },
  { key: "inf", label: ">6h", max: Infinity },
];

export interface StreamAnalytics {
  total: number;
  disruptions: number;
  en: number;
  bn: number;
  sources: Array<[string, number]>;
  areas: Array<[string, number]>;
  events: Array<[string, number]>;
  sections: string[];
  /** 24 Dhaka-hour buckets of ingestion: [disruption, other]. */
  hourly: Array<{ hour: number; disruption: number; other: number }>;
  lastHour: number;
  prevHour: number;
  lag: {
    measured: number;
    excludedNegative: number;
    missing: number;
    median: number | null;
    p90: number | null;
    buckets: number[];
  };
  quality: {
    shortBody: number;
    missingPublished: number;
    duplicates: number;
    locationTagged: number;
  };
  latestIngestMs: number | null;
}

function countMap(map: Map<string, number>): Array<[string, number]> {
  return Array.from(map.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export function computeAnalytics(items: NewsArticle[], day: string, now: number = Date.now()): StreamAnalytics {
  const sources = new Map<string, number>();
  const areas = new Map<string, number>();
  const events = new Map<string, number>();
  const sections = new Set<string>();
  const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, disruption: 0, other: 0 }));
  const lags: number[] = [];
  const buckets = new Array(LAG_BUCKETS.length).fill(0);
  let disruptions = 0;
  let en = 0;
  let excludedNegative = 0;
  let missingLag = 0;
  let lastHour = 0;
  let prevHour = 0;
  let shortBody = 0;
  let missingPublished = 0;
  let duplicates = 0;
  let locationTagged = 0;
  let latestIngestMs: number | null = null;

  for (const it of items) {
    const dis = isDisruption(it);
    if (dis) disruptions += 1;
    if (articleLang(it) === "en") en += 1;
    if (it.source) sources.set(it.source, (sources.get(it.source) || 0) + 1);
    if (it.section) sections.add(it.section);
    for (const loc of it.locations || []) areas.set(loc, (areas.get(loc) || 0) + 1);
    for (const ev of it.event_types || []) events.set(ev, (events.get(ev) || 0) + 1);
    if ((it.locations || []).length) locationTagged += 1;
    if ((it.word_count || 0) < 30) shortBody += 1;
    if (!(it.published || it.published_at)) missingPublished += 1;
    if (it.duplicate_of) duplicates += 1;

    const ing = parseTs(it.ingested_at || it.crawled_at);
    if (ing !== null) {
      if (latestIngestMs === null || ing > latestIngestMs) latestIngestMs = ing;
      if (dhakaDate(ing) === day) {
        const h = dhakaHour(ing);
        if (dis) hourly[h].disruption += 1;
        else hourly[h].other += 1;
      }
      const age = now - ing;
      if (age >= 0 && age < 3600_000) lastHour += 1;
      else if (age >= 3600_000 && age < 7200_000) prevHour += 1;
    }

    const lag = getLagMinutes(it);
    if (lag === null) missingLag += 1;
    else if (lag < 0) excludedNegative += 1;
    else {
      lags.push(lag);
      const bi = LAG_BUCKETS.findIndex((b) => lag <= b.max);
      buckets[bi === -1 ? buckets.length - 1 : bi] += 1;
    }
  }

  lags.sort((a, b) => a - b);

  return {
    total: items.length,
    disruptions,
    en,
    bn: items.length - en,
    sources: countMap(sources),
    areas: countMap(areas),
    events: countMap(events),
    sections: Array.from(sections).sort(),
    hourly,
    lastHour,
    prevHour,
    lag: {
      measured: lags.length,
      excludedNegative,
      missing: missingLag,
      median: quantile(lags, 0.5),
      p90: quantile(lags, 0.9),
      buckets,
    },
    quality: { shortBody, missingPublished, duplicates, locationTagged },
    latestIngestMs,
  };
}
