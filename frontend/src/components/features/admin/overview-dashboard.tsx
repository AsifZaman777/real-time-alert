"use client";

import React, { useMemo } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Building2,
  Clock,
  ExternalLink,
  FileWarning,
  Gauge,
  Languages,
  Layers,
  MapPin,
  Newspaper,
  ShieldCheck,
  Timer,
} from "lucide-react";
import type { LakehouseSnapshot, NewsArticle } from "@/types/news";
import {
  BarList,
  ChartCard,
  ColumnChart,
  MeterRow,
  SegmentedBar,
  StatTile,
  VIZ,
  fmtNum,
  fmtPct,
  useNow,
} from "@/components/admin/charts";
import { EventIcon, eventMeta } from "@/components/admin/event-meta";
import { computeAnalytics, isDisruption, LAG_BUCKETS } from "@/lib/stream-analytics";
import { dhakaHour, fmtDhaka, fmtDuration, fmtRelative, parseTs } from "@/lib/time";

interface OverviewProps {
  items: NewsArticle[];
  day: string;
  today: string;
  loaded: boolean;
  stale: boolean;
  lakehouse: LakehouseSnapshot | null;
  onSelectArea: (area: string) => void;
  onSelectSource: (source: string) => void;
  onSelectEvent: (event: string) => void;
  onOpenStream: () => void;
}

const HOUR_LABELS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, "0"));

export function OverviewDashboard({
  items,
  day,
  today,
  loaded,
  stale,
  lakehouse,
  onSelectArea,
  onSelectSource,
  onSelectEvent,
  onOpenStream,
}: OverviewProps) {
  const minuteTick = useNow(30000);
  const a = useMemo(() => computeAnalytics(items, day, minuteTick), [items, day, minuteTick]);
  const isToday = day === today;
  const currentHour = isToday ? dhakaHour(minuteTick) : -1;

  const hourlyData = a.hourly.map((h) => ({
    key: String(h.hour),
    label: h.hour % 3 === 0 ? HOUR_LABELS[h.hour] : "",
    title: `${HOUR_LABELS[h.hour]}:00–${HOUR_LABELS[h.hour]}:59 Dhaka${h.hour === currentHour ? " (in progress)" : ""}`,
    values: [h.other, h.disruption],
    muted: isToday && h.hour > currentHour,
  }));
  const hourlySeries = [
    { name: "Other news", color: VIZ.series[0] },
    { name: "Disruption-flagged", color: VIZ.series[1] },
  ];

  const lagData = LAG_BUCKETS.map((b, i) => ({
    key: b.key,
    label: b.label,
    title: `Ingestion lag ${b.label}`,
    values: [a.lag.buckets[i]],
  }));

  const latestDisruptions = useMemo(
    () =>
      items
        .filter(isDisruption)
        .slice()
        .sort(
          (x, y) =>
            (parseTs(y.ingested_at) || 0) - (parseTs(x.ingested_at) || 0) || (y._seq || 0) - (x._seq || 0)
        )
        .slice(0, 8),
    [items]
  );

  const layers = lakehouse?.layers;
  const loading = !loaded;
  const dash = (v: string) => (loading ? "—" : v);

  const hourDelta =
    isToday && (a.lastHour || a.prevHour)
      ? (() => {
          const diff = a.lastHour - a.prevHour;
          return {
            text: `${diff >= 0 ? "+" : ""}${diff} vs prior hour`,
            direction: diff > 0 ? ("up" as const) : diff < 0 ? ("down" as const) : ("flat" as const),
          };
        })()
      : undefined;

  return (
    <div className="space-y-4">
      {/* KPI row */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatTile
          label="Articles ingested"
          value={dash(fmtNum(a.total))}
          icon={Newspaper}
          stale={stale}
          sub={isToday ? `${a.lastHour} in the last 60 min` : `Archive · ${day}`}
          delta={hourDelta}
          trend={a.hourly.slice(0, isToday ? currentHour + 1 : 24).map((h) => h.disruption + h.other)}
        />
        <StatTile
          label="Disruption-flagged"
          value={dash(fmtNum(a.disruptions))}
          icon={AlertTriangle}
          stale={stale}
          sub={`${fmtPct(a.disruptions, a.total)} of articles`}
          trend={a.hourly.slice(0, isToday ? currentHour + 1 : 24).map((h) => h.disruption)}
        />
        <StatTile
          label="Active sources"
          value={dash(String(a.sources.length))}
          icon={Building2}
          stale={stale}
          sub={a.sources[0] ? `Top: ${a.sources[0][0]}` : "Distinct publishers"}
        />
        <StatTile
          label="Median ingestion lag"
          value={dash(fmtDuration(a.lag.median))}
          icon={Timer}
          stale={stale}
          sub={`p90 ${fmtDuration(a.lag.p90)} · n=${a.lag.measured.toLocaleString("en-US")}`}
        />
        <StatTile
          label="Gold alert clusters"
          value={layers ? fmtNum(layers.gold.alert_clusters) : "—"}
          icon={ShieldCheck}
          stale={stale || !lakehouse}
          sub={layers ? `${layers.gold.confirmed_multi_source} confirmed multi-source` : "Loading lakehouse…"}
        />
        <StatTile
          label="Locations tagged"
          value={dash(String(a.areas.length))}
          icon={MapPin}
          stale={stale}
          sub={`${fmtPct(a.quality.locationTagged, a.total)} of articles geo-tagged`}
        />
      </div>

      {/* Throughput + live disruption feed */}
      <div className="grid gap-4 xl:grid-cols-3">
        <ChartCard
          className="xl:col-span-2"
          title="Articles ingested per hour"
          subtitle={
            <>
              Asia/Dhaka, {day}
              {isToday && " · current hour is partial"}
            </>
          }
          icon={Activity}
          stale={stale}
          table={{
            columns: ["Hour (Dhaka)", "Other news", "Disruption-flagged", "Total"],
            rows: a.hourly.map((h) => [
              `${HOUR_LABELS[h.hour]}:00`,
              h.other,
              h.disruption,
              h.other + h.disruption,
            ]),
          }}
          footer={
            a.latestIngestMs
              ? `Last article ingested ${fmtDhaka(new Date(a.latestIngestMs).toISOString(), today)} Dhaka (${fmtRelative(a.latestIngestMs, minuteTick)})`
              : "No articles ingested for this day yet"
          }
        >
          <div className="mb-2">
            <LegendRow series={hourlySeries} />
          </div>
          <ColumnChart data={hourlyData} series={hourlySeries} height={232} emptyText={loading ? "Loading stream…" : "No articles for this day"} />
        </ChartCard>

        <ChartCard
          title="Latest disruption reports"
          subtitle="Most recently ingested, live"
          icon={AlertTriangle}
          stale={stale}
          bodyClassName="px-0 py-0"
          footer={
            <button
              type="button"
              onClick={() => {
                onSelectEvent("any_disruption");
              }}
              className="inline-flex items-center gap-1 text-[#8ab4ff] hover:underline"
            >
              View all {a.disruptions.toLocaleString("en-US")} in stream <ArrowRight className="h-3 w-3" />
            </button>
          }
        >
          {latestDisruptions.length === 0 ? (
            <div className="flex h-full min-h-[200px] items-center justify-center px-4 text-[12px] text-[#8b95a5]">
              {loading ? "Loading…" : "No disruption-flagged articles"}
            </div>
          ) : (
            <ul className="max-h-[300px] divide-y divide-[#222a35] overflow-auto">
              {latestDisruptions.map((it) => {
                const fresh = it._received_at && minuteTick - it._received_at < 120000;
                return (
                  <li key={`${it._seq}-${it.url}`} className="px-4 py-2.5">
                    <div className="flex items-center gap-2 text-[11px] text-[#8b95a5]">
                      <span className="tabular">{fmtDhaka(it.ingested_at, today)}</span>
                      <span>·</span>
                      <span className="truncate">{it.source}</span>
                      {fresh && (
                        <span className="rounded bg-[#4c8dff]/15 px-1.5 py-px text-[10px] font-semibold text-[#8ab4ff]">
                          NEW
                        </span>
                      )}
                    </div>
                    <a
                      href={it.url}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-0.5 line-clamp-2 text-[12.5px] font-medium leading-snug text-[#e6edf3] hover:underline"
                    >
                      {it.headline || it.title}
                    </a>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {(it.event_types || []).slice(0, 3).map((ev) => (
                        <span
                          key={ev}
                          className="inline-flex items-center gap-1 rounded border border-[#3a2a22] bg-[#2a1d17] px-1.5 py-px text-[10.5px] text-[#f0b49a]"
                        >
                          <EventIcon type={ev} className="h-3 w-3" />
                          {eventMeta(ev).label}
                        </span>
                      ))}
                      {(it.locations || []).slice(0, 2).map((loc) => (
                        <span
                          key={loc}
                          className="inline-flex items-center gap-1 rounded border border-[#22324a] bg-[#16233a] px-1.5 py-px text-[10.5px] text-[#9cc3ff]"
                        >
                          <MapPin className="h-3 w-3" />
                          {loc}
                        </span>
                      ))}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </ChartCard>
      </div>

      {/* Category breakdowns */}
      <div className="grid gap-4 lg:grid-cols-3">
        <ChartCard
          title="Disruption mentions by event type"
          subtitle="An article can carry several types · click to filter"
          icon={AlertTriangle}
          stale={stale}
          table={{
            columns: ["Event type", "Articles"],
            rows: a.events.map(([k, v]) => [eventMeta(k).label, v]),
          }}
        >
          <BarList
            rows={a.events.map(([k, v]) => ({
              key: k,
              label: eventMeta(k).label,
              value: v,
              icon: <EventIcon type={k} className="h-3.5 w-3.5 text-[#8b95a5]" />,
            }))}
            total={a.disruptions}
            onSelect={onSelectEvent}
            emptyText={loading ? "Loading…" : "No disruption events detected"}
          />
        </ChartCard>

        <ChartCard
          title="Most-mentioned locations"
          subtitle="Top 10 by article count · click to filter"
          icon={MapPin}
          stale={stale}
          table={{ columns: ["Location", "Articles"], rows: a.areas.map(([k, v]) => [k, v]) }}
        >
          <BarList
            rows={a.areas.map(([k, v]) => ({ key: k, label: k, value: v }))}
            total={a.quality.locationTagged}
            onSelect={onSelectArea}
            emptyText={loading ? "Loading…" : "No locations tagged"}
          />
        </ChartCard>

        <ChartCard
          title="Articles by source"
          subtitle={`Top 10 of ${a.sources.length} publishers · click to filter`}
          icon={Building2}
          stale={stale}
          table={{ columns: ["Source", "Articles", "Share"], rows: a.sources.map(([k, v]) => [k, v, fmtPct(v, a.total)]) }}
        >
          <BarList
            rows={a.sources.map(([k, v]) => ({ key: k, label: k, value: v }))}
            total={a.total}
            onSelect={onSelectSource}
            emptyText={loading ? "Loading…" : "No sources yet"}
          />
        </ChartCard>
      </div>

      {/* Latency, language, pipeline, quality */}
      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-4">
        <ChartCard
          className="xl:col-span-2"
          title="Ingestion lag distribution"
          subtitle="Time from publication to ingestion, articles per bucket"
          icon={Clock}
          stale={stale}
          table={{
            columns: ["Lag bucket", "Articles", "Share"],
            rows: LAG_BUCKETS.map((b, i) => [b.label, a.lag.buckets[i], fmtPct(a.lag.buckets[i], a.lag.measured)]),
          }}
          footer={`${a.lag.measured.toLocaleString("en-US")} measured · ${a.lag.missing.toLocaleString("en-US")} without publish time · ${a.lag.excludedNegative.toLocaleString("en-US")} excluded (publish time after ingestion)`}
        >
          <ColumnChart
            data={lagData}
            series={[{ name: "Articles", color: VIZ.series[0] }]}
            height={200}
            emptyText={loading ? "Loading…" : "No lag measurements"}
          />
        </ChartCard>

        <ChartCard
          title="Language mix"
          subtitle="Share of ingested articles"
          icon={Languages}
          stale={stale}
          table={{
            columns: ["Language", "Articles", "Share"],
            rows: [
              ["English", a.en, fmtPct(a.en, a.total)],
              ["Bangla", a.bn, fmtPct(a.bn, a.total)],
            ],
          }}
        >
          <SegmentedBar
            parts={[
              { name: "English", value: a.en, color: VIZ.series[0] },
              { name: "Bangla", value: a.bn, color: VIZ.series[1] },
            ]}
          />
          <div className="mt-5 border-t border-[#222a35] pt-3">
            <div className="mb-2 flex items-center gap-2 text-[12px] font-medium text-[#c9d1d9]">
              <Layers className="h-3.5 w-3.5 text-[#8b95a5]" /> Medallion pipeline
            </div>
            <dl className="space-y-1.5 text-[12px]">
              <PipelineRow label="Bronze · raw articles" value={layers?.bronze.record_count} />
              <PipelineRow label="Silver · disruption records" value={layers?.silver.record_count} />
              <PipelineRow label="Gold · alert clusters" value={layers?.gold.alert_clusters} />
            </dl>
          </div>
        </ChartCard>

        <ChartCard
          title="Data quality"
          subtitle="Share of articles affected"
          icon={Gauge}
          stale={stale}
          footer={
            <button
              type="button"
              onClick={onOpenStream}
              className="inline-flex items-center gap-1 text-[#8ab4ff] hover:underline"
            >
              Inspect in stream <ExternalLink className="h-3 w-3" />
            </button>
          }
        >
          <div className="space-y-3">
            <MeterRow
              label="Short or missing body (<30 words)"
              value={a.quality.shortBody}
              total={a.total}
              severity={a.total && a.quality.shortBody / a.total > 0.2 ? "warning" : "good"}
            />
            <MeterRow
              label="Missing publish time"
              value={a.quality.missingPublished}
              total={a.total}
              severity={a.total && a.quality.missingPublished / a.total > 0.2 ? "warning" : "good"}
            />
            <MeterRow label="Flagged duplicates" value={a.quality.duplicates} total={a.total} />
            <MeterRow label="Geo-tagged" value={a.quality.locationTagged} total={a.total} />
          </div>
          <p className="mt-3 flex items-start gap-1.5 text-[11px] text-[#8b95a5]">
            <FileWarning className="mt-px h-3.5 w-3.5 shrink-0" />
            Warning shown when more than 20% of articles are affected.
          </p>
        </ChartCard>
      </div>
    </div>
  );
}

function LegendRow({ series }: { series: Array<{ name: string; color: string }> }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-[#8b95a5]">
      {series.map((s) => (
        <span key={s.name} className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-[2px]" style={{ background: s.color }} />
          {s.name}
        </span>
      ))}
    </div>
  );
}

function PipelineRow({ label, value }: { label: string; value?: number }) {
  return (
    <div className="flex items-baseline justify-between">
      <dt className="text-[#8b95a5]">{label}</dt>
      <dd className="tabular font-semibold text-[#e6edf3]">
        {typeof value === "number" ? value.toLocaleString("en-US") : "—"}
      </dd>
    </div>
  );
}
