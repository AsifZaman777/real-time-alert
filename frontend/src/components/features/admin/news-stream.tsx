"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Braces,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  FileText,
  Hash,
  MapPin,
  Search,
  SlidersHorizontal,
  Timer,
  X,
} from "lucide-react";
import type { NewsArticle } from "@/types/news";
import { cn } from "@/lib/utils";
import { EVENT_META, EventIcon, eventMeta } from "@/components/admin/event-meta";
import { useNow } from "@/components/admin/charts";
import { articleLang, getLagMinutes, isDisruption } from "@/lib/stream-analytics";
import { fmtDhaka, fmtDuration } from "@/lib/time";

export type SortOption =
  | "ingested"
  | "updated"
  | "published"
  | "ingested_asc"
  | "words_desc"
  | "words_asc"
  | "lag_desc"
  | "lag_asc";

export interface StreamFilters {
  q: string;
  sort: SortOption;
  lang: string;
  event: string;
  area: string;
  section: string;
  source: string;
  quality: string;
}

export const DEFAULT_FILTERS: StreamFilters = {
  q: "",
  sort: "ingested",
  lang: "all",
  event: "all",
  area: "all",
  section: "all",
  source: "all",
  quality: "all",
};

const PAGE = 100;
const FRESH_MS = 90_000;

function HighlightText({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q || !text) return <>{text}</>;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  return (
    <>
      {parts.map((part, idx) =>
        part.toLowerCase() === q.toLowerCase() ? <mark key={idx}>{part}</mark> : <React.Fragment key={idx}>{part}</React.Fragment>
      )}
    </>
  );
}

function Select({
  value,
  onChange,
  children,
  label,
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  children: React.ReactNode;
  label: string;
  className?: string;
}) {
  return (
    <label className={cn("relative block", className)}>
      <span className="sr-only">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          "h-8 w-full appearance-none rounded-md border bg-[#151b23] pl-2.5 pr-7 text-[12.5px] text-[#e6edf3] outline-none focus:border-[#4c8dff]",
          value !== "all" && value !== "ingested" ? "border-[#4c8dff]/60" : "border-[#2a323d]"
        )}
      >
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8b95a5]" />
    </label>
  );
}

function sortItems(list: NewsArticle[], sort: SortOption): NewsArticle[] {
  const key = (s?: string | null) => (s ? Date.parse(s) || 0 : 0);
  return list.slice().sort((a, b) => {
    switch (sort) {
      case "ingested":
        return key(b.ingested_at || b.crawled_at) - key(a.ingested_at || a.crawled_at) || (b._seq || 0) - (a._seq || 0);
      case "ingested_asc":
        return key(a.ingested_at || a.crawled_at) - key(b.ingested_at || b.crawled_at) || (a._seq || 0) - (b._seq || 0);
      case "updated": {
        const ua = key(a.updated || a.published || a.published_at || a.ingested_at);
        const ub = key(b.updated || b.published || b.published_at || b.ingested_at);
        return ub - ua;
      }
      case "published":
        return key(b.published || b.published_at) - key(a.published || a.published_at);
      case "words_desc":
        return (b.word_count || 0) - (a.word_count || 0);
      case "words_asc":
        return (a.word_count || 0) - (b.word_count || 0);
      case "lag_desc":
        return (getLagMinutes(b) ?? -1e9) - (getLagMinutes(a) ?? -1e9);
      case "lag_asc":
        return (getLagMinutes(a) ?? 1e9) - (getLagMinutes(b) ?? 1e9);
      default:
        return 0;
    }
  });
}

export function filterAndSort(items: NewsArticle[], f: StreamFilters): NewsArticle[] {
  const q = f.q.trim().toLowerCase();
  const out = items.filter((it) => {
    if (q) {
      const hay = [
        it.headline || it.title || "",
        it.description || "",
        it.body || it.body_text || "",
        it.url || "",
        it.source || "",
        it.author || "",
        it.section || "",
        ...(it.locations || []),
        ...(it.keywords || []),
        ...(it.event_types || []),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (f.lang !== "all" && articleLang(it) !== f.lang) return false;
    if (f.event === "any_disruption") {
      if (!isDisruption(it)) return false;
    } else if (f.event !== "all" && !(it.event_types || []).includes(f.event as never)) return false;
    if (f.area !== "all" && !(it.locations || []).includes(f.area)) return false;
    if (f.section !== "all" && it.section !== f.section) return false;
    if (f.source !== "all" && it.source !== f.source) return false;
    const wc = it.word_count || 0;
    switch (f.quality) {
      case "missing_body":
        return wc < 30;
      case "missing_pub":
        return !(it.published || it.published_at);
      case "missing_upd":
        return !it.updated;
      case "dups_only":
        return Boolean(it.duplicate_of);
      case "loc_tagged":
        return (it.locations || []).length > 0;
      case "untagged":
        return (it.locations || []).length === 0;
      default:
        return true;
    }
  });
  return sortItems(out, f.sort);
}

interface Props {
  items: NewsArticle[];
  day: string;
  loaded: boolean;
  filters: StreamFilters;
  setFilters: React.Dispatch<React.SetStateAction<StreamFilters>>;
  filtered: NewsArticle[];
}

export function NewsStreamPanel({ items, day, loaded, filters, setFilters, filtered }: Props) {
  const [limit, setLimit] = useState(PAGE);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const now = useNow(15000);

  const set = <K extends keyof StreamFilters>(k: K, v: StreamFilters[K]) => setFilters((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      if (e.key === "/" && tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Reset pagination when the filter set changes (not on live arrivals).
  const filterKey = JSON.stringify(filters) + day;
  useEffect(() => setLimit(PAGE), [filterKey]);

  const facets = useMemo(() => {
    const areas = new Map<string, number>();
    const sources = new Map<string, number>();
    const events = new Map<string, number>();
    const sections = new Set<string>();
    for (const it of items) {
      (it.locations || []).forEach((l) => areas.set(l, (areas.get(l) || 0) + 1));
      (it.event_types || []).forEach((e) => events.set(e, (events.get(e) || 0) + 1));
      if (it.source) sources.set(it.source, (sources.get(it.source) || 0) + 1);
      if (it.section) sections.add(it.section);
    }
    const sorted = (m: Map<string, number>) => Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
    const eventKeys = Array.from(new Set([...Object.keys(EVENT_META), ...Array.from(events.keys())]));
    return {
      areas: sorted(areas),
      sources: sorted(sources),
      events: eventKeys.map((k) => [k, events.get(k) || 0] as [string, number]),
      sections: Array.from(sections).sort(),
    };
  }, [items]);

  const activeFilters = (Object.keys(DEFAULT_FILTERS) as Array<keyof StreamFilters>).filter(
    (k) => k !== "sort" && k !== "q" && filters[k] !== DEFAULT_FILTERS[k]
  );

  const filterLabel = (k: keyof StreamFilters): string => {
    const v = filters[k];
    if (k === "event") return v === "any_disruption" ? "Any disruption" : eventMeta(v).label;
    if (k === "lang") return v === "bn" ? "Bangla" : "English";
    if (k === "quality")
      return (
        {
          missing_body: "Short body",
          missing_pub: "No publish time",
          missing_upd: "No update time",
          dups_only: "Duplicates",
          loc_tagged: "Geo-tagged",
          untagged: "Not geo-tagged",
        } as Record<string, string>
      )[v] || v;
    return v;
  };

  const disruptions = useMemo(() => filtered.filter(isDisruption).length, [filtered]);

  return (
    <div className="space-y-3">
      {/* Toolbar */}
      <div className="rounded-lg border border-[#2a323d] bg-[#151b23] p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8b95a5]" />
            <input
              ref={searchRef}
              type="search"
              value={filters.q}
              onChange={(e) => set("q", e.target.value)}
              placeholder="Search headline, body, source, location, keyword"
              className="h-8 w-full rounded-md border border-[#2a323d] bg-[#0d1117] pl-8 pr-14 text-[12.5px] text-[#e6edf3] outline-none placeholder:text-[#5b6675] focus:border-[#4c8dff]"
            />
            {filters.q ? (
              <button
                type="button"
                onClick={() => set("q", "")}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[#8b95a5] hover:text-[#e6edf3]"
                aria-label="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : (
              <kbd className="absolute right-2 top-1/2 hidden -translate-y-1/2 rounded border border-[#2a323d] px-1.5 text-[10px] text-[#8b95a5] sm:block">
                /
              </kbd>
            )}
          </div>
          <Select label="Sort order" value={filters.sort} onChange={(v) => set("sort", v as SortOption)} className="w-[200px]">
            <option value="ingested">Newest arrivals first</option>
            <option value="ingested_asc">Oldest arrivals first</option>
            <option value="updated">Latest updated</option>
            <option value="published">Latest published</option>
            <option value="lag_asc">Lowest ingestion lag</option>
            <option value="lag_desc">Highest ingestion lag</option>
            <option value="words_desc">Word count, high to low</option>
            <option value="words_asc">Word count, low to high</option>
          </Select>
          <button
            type="button"
            onClick={() => setFiltersOpen((v) => !v)}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[12.5px] font-medium",
              filtersOpen || activeFilters.length
                ? "border-[#4c8dff]/60 bg-[#4c8dff]/10 text-[#8ab4ff]"
                : "border-[#2a323d] text-[#c9d1d9] hover:border-[#3a4452]"
            )}
            aria-expanded={filtersOpen}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Filters
            {activeFilters.length > 0 && (
              <span className="rounded-full bg-[#4c8dff] px-1.5 text-[10.5px] font-semibold text-[#0d1117]">
                {activeFilters.length}
              </span>
            )}
          </button>
        </div>

        {filtersOpen && (
          <div className="mt-3 grid grid-cols-2 gap-2 border-t border-[#222a35] pt-3 md:grid-cols-3 xl:grid-cols-6">
            <Select label="Event type" value={filters.event} onChange={(v) => set("event", v)}>
              <option value="all">All event types</option>
              <option value="any_disruption">Any disruption</option>
              {facets.events.map(([k, n]) => (
                <option key={k} value={k}>
                  {eventMeta(k).label} ({n})
                </option>
              ))}
            </Select>
            <Select label="Location" value={filters.area} onChange={(v) => set("area", v)}>
              <option value="all">All locations</option>
              {facets.areas.map(([k, n]) => (
                <option key={k} value={k}>
                  {k} ({n})
                </option>
              ))}
            </Select>
            <Select label="Source" value={filters.source} onChange={(v) => set("source", v)}>
              <option value="all">All sources</option>
              {facets.sources.map(([k, n]) => (
                <option key={k} value={k}>
                  {k} ({n})
                </option>
              ))}
            </Select>
            <Select label="Language" value={filters.lang} onChange={(v) => set("lang", v)}>
              <option value="all">All languages</option>
              <option value="en">English</option>
              <option value="bn">Bangla</option>
            </Select>
            <Select label="Section" value={filters.section} onChange={(v) => set("section", v)}>
              <option value="all">All sections</option>
              {facets.sections.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
            <Select label="Data quality" value={filters.quality} onChange={(v) => set("quality", v)}>
              <option value="all">All records</option>
              <option value="missing_body">Short body (&lt;30 words)</option>
              <option value="missing_pub">Missing publish time</option>
              <option value="missing_upd">Missing update time</option>
              <option value="dups_only">Duplicates only</option>
              <option value="loc_tagged">Geo-tagged only</option>
              <option value="untagged">Not geo-tagged</option>
            </Select>
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px] text-[#8b95a5]">
          <span>
            Showing <b className="tabular text-[#e6edf3]">{filtered.length.toLocaleString("en-US")}</b> of{" "}
            <span className="tabular">{items.length.toLocaleString("en-US")}</span> articles
          </span>
          <span>
            Disruption-flagged <b className="tabular text-[#e6edf3]">{disruptions.toLocaleString("en-US")}</b>
          </span>
          {activeFilters.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {activeFilters.map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => set(k, DEFAULT_FILTERS[k])}
                  className="inline-flex items-center gap-1 rounded-full border border-[#2a323d] bg-[#1b222c] px-2 py-0.5 text-[11.5px] text-[#c9d1d9] hover:border-[#3a4452]"
                >
                  {filterLabel(k)}
                  <X className="h-3 w-3" />
                </button>
              ))}
              <button
                type="button"
                onClick={() => setFilters((f) => ({ ...DEFAULT_FILTERS, sort: f.sort, q: f.q }))}
                className="text-[11.5px] text-[#8ab4ff] hover:underline"
              >
                Clear all
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Article list */}
      {filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[#2a323d] py-16 text-center text-[13px] text-[#8b95a5]">
          {!loaded ? "Connecting to the news stream…" : items.length === 0 ? `No articles ingested for ${day} yet.` : "No articles match the current filters."}
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.slice(0, limit).map((it) => (
            <ArticleCard
              key={`${it._seq}-${it.url}`}
              it={it}
              query={filters.q}
              day={day}
              fresh={Boolean(it._received_at && now - it._received_at < FRESH_MS)}
              onArea={(a) => set("area", a)}
              onSource={(s) => set("source", s)}
              onEvent={(e) => set("event", e)}
            />
          ))}
          {filtered.length > limit && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={() => setLimit((l) => l + PAGE)}
                className="rounded-md border border-[#2a323d] bg-[#151b23] px-4 py-1.5 text-[12.5px] text-[#c9d1d9] hover:border-[#3a4452]"
              >
                Show {Math.min(PAGE, filtered.length - limit)} more ({(filtered.length - limit).toLocaleString("en-US")} remaining)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ArticleCard({
  it,
  query,
  day,
  fresh,
  onArea,
  onSource,
  onEvent,
}: {
  it: NewsArticle;
  query: string;
  day: string;
  fresh: boolean;
  onArea: (a: string) => void;
  onSource: (s: string) => void;
  onEvent: (e: string) => void;
}) {
  const [open, setOpen] = useState<null | "body" | "json">(null);
  const [copied, setCopied] = useState(false);
  const dis = isDisruption(it);
  const lag = getLagMinutes(it);
  const wc = it.word_count || 0;
  const headline = it.headline || it.title || "(untitled)";
  const desc = it.description || it.body_preview || "";
  const body = it.body || it.body_text || "";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(it, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <article
      className={cn(
        "rounded-lg border border-[#2a323d] bg-[#151b23] transition-colors hover:border-[#3a4452]",
        dis && "border-l-[3px] border-l-[#e76624] hover:border-l-[#e76624]",
        it._received_at && "bw-arrive"
      )}
    >
      <div className="px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-[#8b95a5]">
          <button type="button" onClick={() => onSource(it.source)} className="font-semibold text-[#c9d1d9] hover:underline">
            {it.source}
          </button>
          <span className="rounded border border-[#2a323d] px-1 text-[10px] font-semibold uppercase">{articleLang(it)}</span>
          {it.section && <span className="truncate">{it.section}</span>}
          {fresh && (
            <span className="rounded bg-[#4c8dff]/15 px-1.5 py-px text-[10px] font-semibold tracking-wide text-[#8ab4ff]">NEW</span>
          )}
          <span className="ml-auto inline-flex items-center gap-3 tabular">
            <span title="Published (Dhaka time)">Published {fmtDhaka(it.published || it.published_at, day)}</span>
            {it.updated && <span title="Updated (Dhaka time)">Updated {fmtDhaka(it.updated, day)}</span>}
            <span title="Ingested (Dhaka time)">Ingested {fmtDhaka(it.ingested_at || it.crawled_at, day)}</span>
          </span>
        </div>

        <a
          href={it.url}
          target="_blank"
          rel="noreferrer"
          className="mt-1.5 block text-[15px] font-semibold leading-snug text-[#e6edf3] hover:text-[#8ab4ff]"
        >
          <HighlightText text={headline} query={query} />
        </a>
        {desc && (
          <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-[#9aa4b2]">
            <HighlightText text={desc} query={query} />
          </p>
        )}

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {(it.event_types || []).map((ev) => (
            <button
              key={ev}
              type="button"
              onClick={() => onEvent(ev)}
              className="inline-flex items-center gap-1 rounded border border-[#3a2a22] bg-[#2a1d17] px-1.5 py-0.5 text-[11px] font-medium text-[#f0b49a] hover:border-[#5a3a2c]"
            >
              <EventIcon type={ev} className="h-3 w-3" />
              {eventMeta(ev).label}
            </button>
          ))}
          {(it.locations || []).map((loc) => (
            <button
              key={loc}
              type="button"
              onClick={() => onArea(loc)}
              className="inline-flex items-center gap-1 rounded border border-[#22324a] bg-[#16233a] px-1.5 py-0.5 text-[11px] font-medium text-[#9cc3ff] hover:border-[#2f4a70]"
            >
              <MapPin className="h-3 w-3" />
              {loc}
            </button>
          ))}
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] tabular",
              wc >= 30 ? "border-[#2a323d] text-[#8b95a5]" : "border-[#4a3a12] bg-[#2a2210] text-[#f2c45a]"
            )}
            title="Word count"
          >
            <FileText className="h-3 w-3" />
            {wc.toLocaleString("en-US")} words
          </span>
          {lag !== null && (
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] tabular",
                lag < 0
                  ? "border-[#2a323d] text-[#8b95a5]"
                  : lag <= 20
                  ? "border-[#1d3b26] bg-[#11251a] text-[#6fd08a]"
                  : lag <= 90
                  ? "border-[#4a3a12] bg-[#2a2210] text-[#f2c45a]"
                  : "border-[#4a1f20] bg-[#2a1314] text-[#f08a8a]"
              )}
              title="Ingestion lag (published → ingested)"
            >
              <Timer className="h-3 w-3" />
              {lag < 0 ? "lag n/a" : `${fmtDuration(lag)} lag`}
            </span>
          )}
          {it.duplicate_of && (
            <span className="inline-flex items-center gap-1 rounded border border-[#2a323d] px-1.5 py-0.5 text-[11px] text-[#8b95a5]">
              <Copy className="h-3 w-3" /> Duplicate of {it.duplicate_of}
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1 border-t border-[#222a35] px-2 py-1.5 text-[11.5px]">
        <span className="inline-flex items-center gap-1 px-2 tabular text-[#5b6675]" title="Stream sequence number">
          <Hash className="h-3 w-3" />
          {it._seq}
        </span>
        {body && (
          <button
            type="button"
            onClick={() => setOpen(open === "body" ? null : "body")}
            className={cn(
              "inline-flex items-center gap-1 rounded px-2 py-1 text-[#8b95a5] hover:bg-[#1b222c] hover:text-[#e6edf3]",
              open === "body" && "bg-[#1b222c] text-[#e6edf3]"
            )}
          >
            <FileText className="h-3.5 w-3.5" /> Full text
          </button>
        )}
        <button
          type="button"
          onClick={() => setOpen(open === "json" ? null : "json")}
          className={cn(
            "inline-flex items-center gap-1 rounded px-2 py-1 text-[#8b95a5] hover:bg-[#1b222c] hover:text-[#e6edf3]",
            open === "json" && "bg-[#1b222c] text-[#e6edf3]"
          )}
        >
          <Braces className="h-3.5 w-3.5" /> Raw JSON
        </button>
        <button
          type="button"
          onClick={copy}
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-[#8b95a5] hover:bg-[#1b222c] hover:text-[#e6edf3]"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-[#53c556]" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? "Copied" : "Copy JSON"}
        </button>
        <a
          href={it.url}
          target="_blank"
          rel="noreferrer"
          className="ml-auto inline-flex max-w-[50%] items-center gap-1 truncate rounded px-2 py-1 text-[#8b95a5] hover:bg-[#1b222c] hover:text-[#e6edf3]"
          title={it.url}
        >
          <span className="truncate">{it.url.replace(/^https?:\/\//, "")}</span>
          <ExternalLink className="h-3.5 w-3.5 shrink-0" />
        </a>
      </div>

      {open === "body" && body && (
        <div className="max-h-[380px] overflow-auto whitespace-pre-line border-t border-[#222a35] bg-[#0f141b] px-4 py-3 text-[13px] leading-relaxed text-[#c9d1d9]">
          <HighlightText text={body} query={query} />
        </div>
      )}
      {open === "json" && (
        <pre className="m-0 max-h-[380px] overflow-auto whitespace-pre-wrap break-all border-t border-[#222a35] bg-[#0f141b] px-4 py-3 font-mono text-[11.5px] leading-relaxed text-[#9cc3ff]">
          {JSON.stringify(it, null, 2)}
        </pre>
      )}
    </article>
  );
}
