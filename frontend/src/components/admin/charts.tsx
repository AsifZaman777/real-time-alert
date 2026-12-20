"use client";

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BarChart3, Table2, TrendingDown, TrendingUp } from "lucide-react";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------------------ */
/* Tokens (dark console). Series hues validated with the dataviz validator  */
/* against the card surface #151b23: all checks pass (CVD ΔE ≥ 12.8).       */
/* ------------------------------------------------------------------------ */
export const VIZ = {
  surface: "#151b23",
  textPrimary: "#e6edf3",
  textSecondary: "#8b95a5",
  grid: "#232b36",
  baseline: "#3a4452",
  series: ["#338ced", "#e76624", "#00a888"] as const,
  status: { good: "#0aac23", warning: "#fbb315", serious: "#f18a59", critical: "#dc3c3d" },
};

export function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1)}M`;
  if (abs >= 10_000) return `${(n / 1000).toFixed(abs >= 100_000 ? 0 : 1)}K`;
  return Math.round(n).toLocaleString("en-US");
}

export function fmtPct(part: number, whole: number, digits = 1): string {
  if (!whole) return "0%";
  return `${((part / whole) * 100).toFixed(digits)}%`;
}

/** Clean axis ticks: 0 .. niceMax in 3–5 steps of 1/2/5 × 10^k. */
export function niceTicks(max: number, target = 4): number[] {
  if (max <= 0) return [0, 1];
  const rough = max / target;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= rough) || pow * 10;
  const ticks: number[] = [];
  for (let v = 0; v <= max + step * 0.0001; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

function useElementWidth<T extends HTMLElement>(): [React.RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.getBoundingClientRect().width);
    const ro = new ResizeObserver((entries) => {
      const cw = entries[0]?.contentRect.width;
      if (cw) setW(cw);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/* ------------------------------------------------------------------------ */
/* Tooltip                                                                    */
/* ------------------------------------------------------------------------ */
export interface TooltipRow {
  label: string;
  value: string;
  color?: string;
}

function Tooltip({
  x,
  y,
  containerWidth,
  title,
  rows,
}: {
  x: number;
  y: number;
  containerWidth: number;
  title: string;
  rows: TooltipRow[];
}) {
  const width = 184;
  const left = Math.max(4, Math.min(containerWidth - width - 4, x - width / 2));
  return (
    <div
      role="status"
      className="pointer-events-none absolute z-20 rounded-md border border-white/10 bg-[#0d1117]/95 px-2.5 py-2 text-[11.5px] shadow-lg backdrop-blur"
      style={{ left, top: Math.max(0, y), width }}
    >
      <div className="mb-1 text-[11px] text-[#8b95a5]">{title}</div>
      <div className="space-y-0.5">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center gap-2">
            {r.color && (
              <span className="h-[2px] w-3 shrink-0 rounded-full" style={{ background: r.color }} />
            )}
            <span className="tabular font-semibold text-[#e6edf3]">{r.value}</span>
            <span className="truncate text-[#8b95a5]">{r.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* Card wrapper with chart / table toggle                                    */
/* ------------------------------------------------------------------------ */
export interface TableSpec {
  columns: string[];
  rows: Array<Array<string | number>>;
}

export function ChartCard({
  title,
  subtitle,
  icon: Icon,
  table,
  actions,
  stale,
  className,
  bodyClassName,
  children,
  footer,
}: {
  title: string;
  subtitle?: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  table?: TableSpec;
  actions?: React.ReactNode;
  stale?: boolean;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const [view, setView] = useState<"chart" | "table">("chart");
  return (
    <section
      className={cn(
        "flex flex-col rounded-lg border border-[#2a323d] bg-[#151b23]",
        className
      )}
    >
      <header className="flex items-start justify-between gap-3 border-b border-[#222a35] px-4 py-3">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-[13px] font-semibold text-[#e6edf3]">
            {Icon && <Icon className="h-4 w-4 shrink-0 text-[#8b95a5]" />}
            <span className="truncate">{title}</span>
          </h3>
          {subtitle && <p className="mt-0.5 text-[11.5px] text-[#8b95a5]">{subtitle}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {actions}
          {table && (
            <div className="inline-flex rounded-md border border-[#2a323d] p-0.5" role="group" aria-label="View">
              <button
                type="button"
                onClick={() => setView("chart")}
                aria-pressed={view === "chart"}
                title="Chart view"
                className={cn(
                  "rounded px-1.5 py-1 text-[#8b95a5] hover:text-[#e6edf3]",
                  view === "chart" && "bg-[#222a35] text-[#e6edf3]"
                )}
              >
                <BarChart3 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setView("table")}
                aria-pressed={view === "table"}
                title="Table view"
                className={cn(
                  "rounded px-1.5 py-1 text-[#8b95a5] hover:text-[#e6edf3]",
                  view === "table" && "bg-[#222a35] text-[#e6edf3]"
                )}
              >
                <Table2 className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </header>
      <div
        className={cn(
          "relative flex-1 px-4 py-3 transition-opacity",
          stale && "opacity-60",
          bodyClassName
        )}
      >
        {view === "table" && table ? <DataTable spec={table} /> : children}
      </div>
      {footer && <div className="border-t border-[#222a35] px-4 py-2 text-[11px] text-[#8b95a5]">{footer}</div>}
    </section>
  );
}

export function DataTable({ spec }: { spec: TableSpec }) {
  return (
    <div className="max-h-[320px] overflow-auto rounded border border-[#222a35]">
      <table className="w-full text-[12px]">
        <thead className="sticky top-0 bg-[#1b222c] text-[#8b95a5]">
          <tr>
            {spec.columns.map((c, i) => (
              <th key={c} className={cn("px-2.5 py-1.5 font-medium", i === 0 ? "text-left" : "text-right")}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {spec.rows.length === 0 && (
            <tr>
              <td colSpan={spec.columns.length} className="px-2.5 py-4 text-center text-[#8b95a5]">
                No data
              </td>
            </tr>
          )}
          {spec.rows.map((r, ri) => (
            <tr key={ri} className="border-t border-[#222a35]">
              {r.map((cell, ci) => (
                <td
                  key={ci}
                  className={cn(
                    "px-2.5 py-1.5",
                    ci === 0 ? "text-left text-[#e6edf3]" : "tabular text-right text-[#c9d1d9]"
                  )}
                >
                  {typeof cell === "number" ? cell.toLocaleString("en-US") : cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* Legend                                                                     */
/* ------------------------------------------------------------------------ */
export function Legend({ items }: { items: Array<{ name: string; color: string }> }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-[#8b95a5]">
      {items.map((it) => (
        <span key={it.name} className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-[2px]" style={{ background: it.color }} />
          {it.name}
        </span>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* Column chart (single or stacked series)                                   */
/* ------------------------------------------------------------------------ */
export interface ColumnDatum {
  key: string;
  /** Axis label (may be sparse – return "" to skip). */
  label: string;
  /** Full label for tooltip. */
  title: string;
  values: number[];
  muted?: boolean;
}

export function ColumnChart({
  data,
  series,
  height = 220,
  valueSuffix = "",
  emptyText = "No data yet",
}: {
  data: ColumnDatum[];
  series: Array<{ name: string; color: string }>;
  height?: number;
  valueSuffix?: string;
  emptyText?: string;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);

  const totals = data.map((d) => d.values.reduce((a, b) => a + b, 0));
  const max = Math.max(0, ...totals);
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1] || 1;

  const padL = 36;
  const padR = 8;
  const padT = 8;
  const padB = 22;
  const plotW = Math.max(0, width - padL - padR);
  const plotH = height - padT - padB;
  const band = data.length ? plotW / data.length : 0;
  const barW = Math.max(2, Math.min(24, band * 0.68));
  const y = (v: number) => padT + plotH - (v / top) * plotH;
  const GAP = 2;
  const R = 4;

  const empty = max === 0;

  return (
    <div ref={ref} className="relative w-full" style={{ height }} onMouseLeave={() => setHover(null)}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={`Column chart, ${series.map((s) => s.name).join(", ")}`}>
          {ticks.map((t) => (
            <g key={t}>
              <line
                x1={padL}
                x2={width - padR}
                y1={y(t)}
                y2={y(t)}
                stroke={t === 0 ? VIZ.baseline : VIZ.grid}
                strokeWidth={1}
                shapeRendering="crispEdges"
              />
              <text
                x={padL - 6}
                y={y(t)}
                dy="0.32em"
                textAnchor="end"
                fontSize={10.5}
                fill={VIZ.textSecondary}
                className="tabular"
              >
                {fmtNum(t)}
              </text>
            </g>
          ))}

          {data.map((d, i) => {
            const cx = padL + band * i + band / 2;
            const x = cx - barW / 2;
            let acc = 0;
            const segs = d.values
              .map((v, si) => ({ v, si }))
              .filter((s) => s.v > 0);
            const isHover = hover === i;
            return (
              <g key={d.key} opacity={hover !== null && !isHover ? 0.55 : d.muted ? 0.7 : 1}>
                {segs.map((s, idx) => {
                  const y0 = y(acc);
                  acc += s.v;
                  const y1 = y(acc);
                  const isTop = idx === segs.length - 1;
                  // 2px surface gap between stacked segments (taken from the lower edge of upper segments)
                  const gap = idx > 0 ? GAP : 0;
                  const h = Math.max(0, y0 - y1 - gap);
                  if (h <= 0) return null;
                  const yTop = y1;
                  const r = isTop ? Math.min(R, h, barW / 2) : 0;
                  const path = r
                    ? `M${x},${yTop + h} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + barW - r} Q${x + barW},${yTop} ${x + barW},${yTop + r} V${yTop + h} Z`
                    : `M${x},${yTop + h} V${yTop} H${x + barW} V${yTop + h} Z`;
                  return <path key={s.si} d={path} fill={series[s.si]?.color || VIZ.series[0]} />;
                })}
                {d.label && (
                  <text
                    x={cx}
                    y={height - 6}
                    textAnchor="middle"
                    fontSize={10.5}
                    fill={isHover ? VIZ.textPrimary : VIZ.textSecondary}
                    className="tabular"
                  >
                    {d.label}
                  </text>
                )}
                {/* Hit target: the full band, not just painted pixels */}
                <rect
                  x={padL + band * i}
                  y={padT}
                  width={band}
                  height={plotH}
                  fill="transparent"
                  tabIndex={0}
                  aria-label={`${d.title}: ${totals[i]}${valueSuffix}`}
                  onMouseEnter={() => setHover(i)}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                  style={{ outline: "none", cursor: "default" }}
                />
              </g>
            );
          })}
        </svg>
      )}
      {empty && width > 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[12px] text-[#8b95a5]">
          {emptyText}
        </div>
      )}
      {hover !== null && data[hover] && width > 0 && (
        <Tooltip
          x={padL + band * hover + band / 2}
          y={padT}
          containerWidth={width}
          title={data[hover].title}
          rows={[
            ...(series.length > 1
              ? [{ label: "Total", value: `${totals[hover].toLocaleString("en-US")}${valueSuffix}` }]
              : []),
            ...series.map((s, si) => ({
              label: s.name,
              value: `${(data[hover].values[si] || 0).toLocaleString("en-US")}${valueSuffix}`,
              color: s.color,
            })),
          ]}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* Horizontal bar list (ranked categories, single series)                    */
/* ------------------------------------------------------------------------ */
export interface BarRow {
  key: string;
  label: string;
  value: number;
  icon?: React.ReactNode;
}

export function BarList({
  rows,
  total,
  color = VIZ.series[0],
  onSelect,
  emptyText = "No data yet",
  maxRows = 10,
}: {
  rows: BarRow[];
  /** Denominator for share-of-total in the tooltip. */
  total?: number;
  color?: string;
  onSelect?: (key: string) => void;
  emptyText?: string;
  maxRows?: number;
}) {
  const shown = rows.slice(0, maxRows);
  const max = Math.max(1, ...shown.map((r) => r.value));
  const denom = total ?? rows.reduce((a, r) => a + r.value, 0);
  if (!shown.length) {
    return <div className="flex h-24 items-center justify-center text-[12px] text-[#8b95a5]">{emptyText}</div>;
  }
  return (
    <ul className="space-y-2">
      {shown.map((r) => {
        const pct = (r.value / max) * 100;
        const share = fmtPct(r.value, denom);
        const content = (
          <>
            <div className="mb-1 flex items-baseline justify-between gap-3 text-[12px]">
              <span className="flex min-w-0 items-center gap-1.5 text-[#c9d1d9]">
                {r.icon}
                <span className="truncate">{r.label}</span>
              </span>
              <span className="shrink-0 tabular">
                <span className="font-semibold text-[#e6edf3]">{r.value.toLocaleString("en-US")}</span>
                <span className="ml-1.5 text-[11px] text-[#8b95a5]">{share}</span>
              </span>
            </div>
            <div className="h-2 w-full rounded-r-[4px] bg-[#1d2530]">
              <div
                className="h-2 rounded-r-[4px] transition-[width] duration-500 ease-out"
                style={{ width: `${Math.max(pct, 0.8)}%`, background: color }}
              />
            </div>
          </>
        );
        return (
          <li key={r.key} title={`${r.label}: ${r.value.toLocaleString("en-US")} (${share})`}>
            {onSelect ? (
              <button
                type="button"
                onClick={() => onSelect(r.key)}
                className="block w-full rounded px-1 py-0.5 text-left outline-none hover:bg-[#1b222c] focus-visible:ring-1 focus-visible:ring-[#4c8dff]"
              >
                {content}
              </button>
            ) : (
              <div className="px-1 py-0.5">{content}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/* ------------------------------------------------------------------------ */
/* Tall segmented bar (one whole split into parts)                           */
/* ------------------------------------------------------------------------ */
export function SegmentedBar({
  parts,
}: {
  parts: Array<{ name: string; value: number; color: string; ink?: string }>;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const total = parts.reduce((a, p) => a + p.value, 0);
  const visible = parts.filter((p) => p.value > 0);
  return (
    <div>
      <div
        ref={ref}
        className="flex h-7 w-full gap-[2px]"
        role="img"
        aria-label={parts.map((p) => `${p.name} ${p.value} (${fmtPct(p.value, total)})`).join(", ")}
      >
        {total === 0 && <div className="h-7 w-full rounded bg-[#1d2530]" />}
        {visible.map((p) => {
          const w = (p.value / total) * width;
          const label = fmtPct(p.value, total, 0);
          const fits = w > label.length * 7 + 14;
          return (
            <div
              key={p.name}
              className="flex h-7 items-center rounded px-2 text-[11.5px] font-semibold transition-[flex-grow] duration-500"
              style={{ flexGrow: p.value, flexBasis: 0, background: p.color, color: p.ink || "#ffffff" }}
              title={`${p.name}: ${p.value.toLocaleString("en-US")} (${fmtPct(p.value, total)})`}
            >
              {fits ? label : ""}
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-[#8b95a5]">
        {parts.map((p) => (
          <span key={p.name} className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-[2px]" style={{ background: p.color }} />
            {p.name}
            <span className="tabular text-[#c9d1d9]">{p.value.toLocaleString("en-US")}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* Sparkline                                                                  */
/* ------------------------------------------------------------------------ */
export function Sparkline({ values, color = VIZ.series[0], height = 28 }: { values: number[]; color?: string; height?: number }) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const pts = useMemo(() => {
    if (!values.length || !width) return "";
    const max = Math.max(1, ...values);
    const step = values.length > 1 ? (width - 4) / (values.length - 1) : 0;
    return values
      .map((v, i) => `${(2 + i * step).toFixed(1)},${(height - 3 - (v / max) * (height - 6)).toFixed(1)}`)
      .join(" ");
  }, [values, width, height]);
  const last = pts.split(" ").pop()?.split(",");
  return (
    <div ref={ref} className="w-full" style={{ height }} aria-hidden>
      {width > 0 && pts && (
        <svg width={width} height={height}>
          <polyline points={pts} fill="none" stroke="#3a4452" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
          {last && <circle cx={last[0]} cy={last[1]} r={3} fill={color} stroke={VIZ.surface} strokeWidth={2} />}
        </svg>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* Stat tile                                                                  */
/* ------------------------------------------------------------------------ */
export function StatTile({
  label,
  value,
  sub,
  icon: Icon,
  trend,
  delta,
  stale,
}: {
  label: string;
  value: string;
  sub?: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  trend?: number[];
  /** `good` omitted = neutral (direction has no good/bad meaning). */
  delta?: { text: string; direction: "up" | "down" | "flat"; good?: boolean };
  stale?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex flex-col rounded-lg border border-[#2a323d] bg-[#151b23] px-4 py-3 transition-opacity",
        stale && "opacity-60"
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-medium text-[#8b95a5]">{label}</span>
        {Icon && <Icon className="h-4 w-4 text-[#5b6675]" />}
      </div>
      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-[26px] font-semibold leading-none tracking-tight text-[#e6edf3]">{value}</span>
        {delta && (
          <span
            className={cn(
              "inline-flex items-center gap-0.5 whitespace-nowrap text-[11.5px] font-medium",
              delta.direction === "flat" || delta.good === undefined
                ? "text-[#8b95a5]"
                : delta.good
                ? "text-[#53c556]"
                : "text-[#f07b7b]"
            )}
          >
            {delta.direction === "up" ? (
              <TrendingUp className="h-3.5 w-3.5" />
            ) : delta.direction === "down" ? (
              <TrendingDown className="h-3.5 w-3.5" />
            ) : null}
            {delta.text}
          </span>
        )}
      </div>
      {sub && <div className="mt-1 text-[11.5px] text-[#8b95a5]">{sub}</div>}
      {trend && trend.length > 1 && (
        <div className="mt-auto pt-2">
          <Sparkline values={trend} />
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* Meter row (part of a whole, with severity)                                */
/* ------------------------------------------------------------------------ */
export function MeterRow({
  label,
  value,
  total,
  severity = "neutral",
  hint,
}: {
  label: string;
  value: number;
  total: number;
  severity?: "neutral" | "good" | "warning" | "critical";
  hint?: string;
}) {
  const pct = total ? Math.min(100, (value / total) * 100) : 0;
  const color =
    severity === "good"
      ? VIZ.status.good
      : severity === "warning"
      ? VIZ.status.warning
      : severity === "critical"
      ? VIZ.status.critical
      : VIZ.series[0];
  const track =
    severity === "good"
      ? "#0f2a16"
      : severity === "warning"
      ? "#33270b"
      : severity === "critical"
      ? "#331516"
      : "#13253d";
  return (
    <div title={hint}>
      <div className="mb-1 flex items-baseline justify-between text-[12px]">
        <span className="text-[#c9d1d9]">{label}</span>
        <span className="tabular">
          <span className="font-semibold text-[#e6edf3]">{value.toLocaleString("en-US")}</span>
          <span className="ml-1.5 text-[11px] text-[#8b95a5]">{fmtPct(value, total)}</span>
        </span>
      </div>
      <div className="h-1.5 w-full rounded-full" style={{ background: track }}>
        <div className="h-1.5 rounded-full transition-[width] duration-500" style={{ width: `${pct}%`, background: color }} />
      </div>
    </div>
  );
}

/** Ticks every `ms` — for "synced 3s ago" style labels without re-rendering parents. */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}
