"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Calendar,
  ChevronDown,
  Cloud,
  Download,
  FileDown,
  Layers,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  Newspaper,
  Pause,
  Play,
  RadioTower,
  RefreshCw,
  ServerCog,
  Smartphone,
  UserCircle2,
  X,
  type LucideIcon,
} from "lucide-react";
import type { DebugPayload, LakehouseSnapshot } from "@/types/news";
import { cn } from "@/lib/utils";
import { useLiveStream, type LinkStatus } from "@/hooks/use-live-stream";
import { usePolling } from "@/hooks/use-polling";
import { useNow } from "@/components/admin/charts";
import { fmtClock, fmtRelative } from "@/lib/time";
import { MedallionExplorer } from "@/components/features/lakehouse/medallion-explorer";
import { MobileEdgeSimulator } from "@/components/features/edge-pwa/mobile-edge-simulator";
import { SiteMatrixAndLogs } from "@/components/features/debug/site-matrix-and-logs";
import { BleCrowdDashboard } from "@/components/features/crowd/ble-crowd-dashboard";
import { R2StorageAdmin } from "@/components/features/admin/r2-storage-admin";
import { OverviewDashboard } from "@/components/features/admin/overview-dashboard";
import {
  DEFAULT_FILTERS,
  NewsStreamPanel,
  filterAndSort,
  type StreamFilters,
} from "@/components/features/admin/news-stream";

type ActiveTab = "overview" | "stream" | "lakehouse" | "crowd" | "matrix" | "edge" | "r2";

interface NavItem {
  id: ActiveTab;
  label: string;
  icon: LucideIcon;
  description: string;
}

const NAV_GROUPS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: "Monitoring",
    items: [
      { id: "overview", label: "Overview", icon: LayoutDashboard, description: "Live ingestion, disruption and pipeline metrics" },
      { id: "stream", label: "News stream", icon: Newspaper, description: "Every ingested article, searchable and filterable in real time" },
      { id: "crowd", label: "Crowd telemetry", icon: RadioTower, description: "Multi-radio proximity crowd sensing and mobility heatmap" },
    ],
  },
  {
    title: "Data platform",
    items: [
      { id: "lakehouse", label: "Lakehouse", icon: Layers, description: "Bronze → Silver → Gold medallion ELT and corroborated alerts" },
      { id: "matrix", label: "Sources & logs", icon: ServerCog, description: "Publisher crawl health matrix and scraper log console" },
      { id: "r2", label: "Cloud storage", icon: Cloud, description: "Cloudflare R2 usage, analytics and lifecycle management" },
    ],
  },
  {
    title: "Tools",
    items: [
      { id: "edge", label: "Edge simulator", icon: Smartphone, description: "Simulate on-device proximity and route alerts" },
    ],
  },
];

const ALL_NAV = NAV_GROUPS.flatMap((g) => g.items);

interface AdminDashboardProps {
  adminId: string;
  /** Today's date in Asia/Dhaka, computed on the server so the first fetch can start instantly. */
  initialDay: string;
}

export function AdminDashboard({ adminId, initialDay }: AdminDashboardProps) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<ActiveTab>("overview");
  const [selectedDay, setSelectedDay] = useState<string>(initialDay);
  const [paused, setPaused] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [filters, setFilters] = useState<StreamFilters>(DEFAULT_FILTERS);

  const handleUnauthorized = useCallback(() => router.refresh(), [router]);

  // --- Real-time article stream (starts immediately, incremental) ---------
  const stream = useLiveStream({ day: selectedDay, paused, onUnauthorized: handleUnauthorized });

  // --- Available days (also detects Dhaka midnight rollover) --------------
  const daysPoll = usePolling<{ today?: string; days?: string[] }>("/api/days", {
    intervalMs: 60000,
    onUnauthorized: handleUnauthorized,
  });
  const today = daysPoll.data?.today || initialDay;
  const lastTodayRef = useRef(initialDay);
  useEffect(() => {
    const prev = lastTodayRef.current;
    if (today !== prev) {
      lastTodayRef.current = today;
      // Follow the live day across midnight if the admin was watching "today".
      setSelectedDay((d) => (d === prev ? today : d));
    }
  }, [today]);
  const days = useMemo(() => {
    const set = new Set<string>([today, initialDay, selectedDay, ...(daysPoll.data?.days || [])]);
    return Array.from(set).filter(Boolean).sort().reverse();
  }, [daysPoll.data, today, initialDay, selectedDay]);

  // --- Lakehouse snapshot (overview KPIs, lakehouse tab, edge simulator) --
  const lakeEnabled = !paused && (activeTab === "overview" || activeTab === "lakehouse" || activeTab === "edge");
  const lake = usePolling<LakehouseSnapshot>(`/api/lakehouse?date=${selectedDay}`, {
    intervalMs: 30000,
    enabled: lakeEnabled,
    onUnauthorized: handleUnauthorized,
  });

  // --- Debug logs: only polled while that tab is open ----------------------
  const debug = usePolling<DebugPayload>(`/api/debug?date=${selectedDay}`, {
    intervalMs: 15000,
    enabled: !paused && activeTab === "matrix",
    onUnauthorized: handleUnauthorized,
  });

  const filtered = useMemo(() => filterAndSort(stream.items, filters), [stream.items, filters]);

  const goToStream = (patch: Partial<StreamFilters>) => {
    setFilters((f) => ({ ...DEFAULT_FILTERS, sort: f.sort, ...patch }));
    setActiveTab("stream");
    window.scrollTo({ top: 0 });
  };

  const handleSignOut = async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      router.refresh();
    }
  };

  const exportFilteredJsonl = () => {
    const content = filtered.map(({ _received_at, ...it }) => JSON.stringify(it)).join("\n") + "\n";
    const blob = new Blob([content], { type: "application/x-ndjson" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `bigwarn_stream_${selectedDay}.jsonl`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const refreshAll = () => {
    stream.refresh();
    if (activeTab === "matrix") debug.refresh();
    if (lakeEnabled || activeTab === "lakehouse") lake.refresh();
  };

  const current = ALL_NAV.find((n) => n.id === activeTab)!;
  const isArchive = selectedDay !== today;
  const busy = stream.status === "connecting" || (activeTab === "matrix" && debug.loading) || lake.loading;

  const selectTab = (id: ActiveTab) => {
    setActiveTab(id);
    setNavOpen(false);
  };

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2.5 border-b border-[#222a35] px-4 py-4">
        <img src="/icon.svg" alt="" className="h-8 w-8 rounded-md border border-[#2a323d]" />
        <div className="min-w-0">
          <div className="text-[14px] font-semibold leading-tight text-[#e6edf3]">BigWarn</div>
          <div className="text-[11px] text-[#8b95a5]">Operations Console</div>
        </div>
        <button
          type="button"
          className="ml-auto rounded p-1 text-[#8b95a5] hover:text-[#e6edf3] lg:hidden"
          onClick={() => setNavOpen(false)}
          aria-label="Close navigation"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4" aria-label="Console sections">
        {NAV_GROUPS.map((g) => (
          <div key={g.title}>
            <div className="mb-1.5 px-2 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#5b6675]">{g.title}</div>
            <ul className="space-y-0.5">
              {g.items.map((n) => {
                const Icon = n.icon;
                const active = n.id === activeTab;
                return (
                  <li key={n.id}>
                    <button
                      type="button"
                      onClick={() => selectTab(n.id)}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] font-medium transition-colors",
                        active
                          ? "bg-[#1f2a3a] text-[#e6edf3]"
                          : "text-[#9aa4b2] hover:bg-[#1b222c] hover:text-[#e6edf3]"
                      )}
                    >
                      <Icon className={cn("h-4 w-4", active ? "text-[#8ab4ff]" : "text-[#6b7685]")} />
                      {n.label}
                      {n.id === "stream" && stream.arrivedThisSession > 0 && (
                        <span className="ml-auto rounded-full bg-[#4c8dff]/15 px-1.5 text-[10.5px] font-semibold tabular text-[#8ab4ff]">
                          +{stream.arrivedThisSession}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
      <div className="space-y-1 border-t border-[#222a35] px-3 py-3">
        <Link
          href="/download"
          className="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] text-[#9aa4b2] hover:bg-[#1b222c] hover:text-[#e6edf3]"
        >
          <Download className="h-4 w-4 text-[#6b7685]" /> Mobile app downloads
        </Link>
        <div className="flex items-center gap-2.5 rounded-md px-2 py-1.5">
          <UserCircle2 className="h-4 w-4 text-[#6b7685]" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[12.5px] text-[#e6edf3]">{adminId}</div>
            <div className="text-[10.5px] text-[#5b6675]">Administrator</div>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="rounded p-1.5 text-[#8b95a5] hover:bg-[#2a1314] hover:text-[#f08a8a]"
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#0d1117] text-[#e6edf3]">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 border-r border-[#222a35] bg-[#10151c] lg:block">{sidebar}</aside>

      {/* Mobile drawer */}
      {navOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/60" onClick={() => setNavOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-64 border-r border-[#222a35] bg-[#10151c] shadow-xl">{sidebar}</aside>
        </div>
      )}

      <div className="lg:pl-60">
        {/* Top bar */}
        <header className="sticky top-0 z-20 border-b border-[#222a35] bg-[#0d1117]/90 backdrop-blur">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 sm:px-6">
            <button
              type="button"
              className="rounded-md border border-[#2a323d] p-1.5 text-[#c9d1d9] lg:hidden"
              onClick={() => setNavOpen(true)}
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-[16px] font-semibold leading-tight text-[#e6edf3]">{current.label}</h1>
              <p className="hidden truncate text-[12px] text-[#8b95a5] sm:block">{current.description}</p>
            </div>

            <LiveIndicator
              status={stream.status}
              lastSyncAt={stream.lastSyncAt}
              latencyMs={stream.latencyMs}
              error={stream.error}
              archive={isArchive}
            />

            <div className="flex items-center gap-1.5">
              <label className="relative">
                <span className="sr-only">Day</span>
                <Calendar className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8b95a5]" />
                <select
                  value={selectedDay}
                  onChange={(e) => setSelectedDay(e.target.value)}
                  className="h-8 appearance-none rounded-md border border-[#2a323d] bg-[#151b23] pl-7 pr-7 text-[12.5px] tabular text-[#e6edf3] outline-none focus:border-[#4c8dff]"
                >
                  {days.map((d) => (
                    <option key={d} value={d}>
                      {d === today ? `${d} (today)` : d}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8b95a5]" />
              </label>
              <IconButton
                label={paused ? "Resume live updates" : "Pause live updates"}
                onClick={() => setPaused((p) => !p)}
                active={paused}
              >
                {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
              </IconButton>
              <IconButton label="Refresh now" onClick={refreshAll}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              </IconButton>
              {activeTab === "stream" && (
                <button
                  type="button"
                  onClick={exportFilteredJsonl}
                  disabled={!filtered.length}
                  className="hidden h-8 items-center gap-1.5 rounded-md border border-[#2a323d] bg-[#151b23] px-2.5 text-[12.5px] font-medium text-[#c9d1d9] hover:border-[#3a4452] disabled:opacity-40 sm:inline-flex"
                  title="Download the currently filtered articles as JSON Lines"
                >
                  <FileDown className="h-4 w-4" /> Export JSONL
                </button>
              )}
            </div>
          </div>
        </header>

        {(stream.status === "offline" || stream.status === "degraded") && (
          <div className="border-b border-[#4a3a12] bg-[#2a2210] px-4 py-2 text-[12.5px] text-[#f2c45a] sm:px-6">
            {stream.status === "offline" ? "Feed backend unreachable" : "Feed responding slowly"} ({stream.error}). Showing the last
            data received{stream.lastSyncAt ? ` at ${fmtClock(stream.lastSyncAt)} Dhaka` : ""}; retrying automatically.
          </div>
        )}

        <main className="px-4 py-5 sm:px-6">
          {activeTab === "overview" && (
            <OverviewDashboard
              items={stream.items}
              day={selectedDay}
              today={today}
              loaded={stream.initialLoaded}
              stale={stream.status === "connecting" && stream.items.length > 0}
              lakehouse={lake.data}
              onSelectArea={(area) => goToStream({ area })}
              onSelectSource={(source) => goToStream({ source })}
              onSelectEvent={(event) => goToStream({ event })}
              onOpenStream={() => goToStream({})}
            />
          )}

          {activeTab === "stream" && (
            <NewsStreamPanel
              items={stream.items}
              day={selectedDay}
              loaded={stream.initialLoaded}
              filters={filters}
              setFilters={setFilters}
              filtered={filtered}
            />
          )}

          {activeTab === "lakehouse" && (
            <MedallionExplorer
              snapshot={lake.data}
              items={stream.items}
              onSelectArea={(area) => goToStream({ area })}
            />
          )}

          {activeTab === "crowd" && <BleCrowdDashboard />}

          {activeTab === "matrix" &&
            (debug.data ? (
              <SiteMatrixAndLogs
                items={stream.items}
                debugData={debug.data}
                onSelectSource={(source) => goToStream({ source })}
                onRefreshDebug={debug.refresh}
              />
            ) : (
              <PanelPlaceholder text={debug.error ? `Could not load source diagnostics (${debug.error}).` : "Loading source diagnostics…"} />
            ))}

          {activeTab === "edge" && <MobileEdgeSimulator snapshot={lake.data} />}

          {activeTab === "r2" && <R2StorageAdmin />}
        </main>
      </div>
    </div>
  );
}

function IconButton({
  label,
  onClick,
  active,
  children,
}: {
  label: string;
  onClick: () => void;
  active?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        "inline-flex h-8 w-8 items-center justify-center rounded-md border text-[#c9d1d9] transition-colors",
        active ? "border-[#4a3a12] bg-[#2a2210] text-[#f2c45a]" : "border-[#2a323d] bg-[#151b23] hover:border-[#3a4452]"
      )}
    >
      {children}
    </button>
  );
}

const STATUS_STYLE: Record<LinkStatus, { label: string; dot: string; text: string }> = {
  connecting: { label: "Connecting", dot: "bg-[#8b95a5]", text: "text-[#c9d1d9]" },
  live: { label: "Live", dot: "bg-[#0aac23]", text: "text-[#6fd08a]" },
  degraded: { label: "Degraded", dot: "bg-[#fbb315]", text: "text-[#f2c45a]" },
  offline: { label: "Offline", dot: "bg-[#dc3c3d]", text: "text-[#f08a8a]" },
  paused: { label: "Paused", dot: "bg-[#8b95a5]", text: "text-[#c9d1d9]" },
};

/** Self-ticking status pill so the rest of the console doesn't re-render every second. */
function LiveIndicator({
  status,
  lastSyncAt,
  latencyMs,
  error,
  archive,
}: {
  status: LinkStatus;
  lastSyncAt: number | null;
  latencyMs: number | null;
  error: string | null;
  archive: boolean;
}) {
  const now = useNow(1000);
  const s = STATUS_STYLE[status];
  return (
    <div
      className="flex h-8 items-center gap-2 rounded-md border border-[#2a323d] bg-[#151b23] px-2.5 text-[12px]"
      title={error ? `Last error: ${error}` : lastSyncAt ? `Last synced ${fmtClock(lastSyncAt)} Dhaka` : undefined}
      aria-live="polite"
    >
      <span className="relative flex h-2 w-2">
        {status === "live" && <span className={cn("absolute inline-flex h-full w-full animate-ping rounded-full opacity-60", s.dot)} />}
        <span className={cn("relative inline-flex h-2 w-2 rounded-full", s.dot)} />
      </span>
      <span className={cn("font-medium", s.text)}>{archive && status === "live" ? "Archive" : s.label}</span>
      <span className="hidden tabular text-[#8b95a5] md:inline">
        {status === "connecting" ? "loading…" : `synced ${fmtRelative(lastSyncAt, now)}`}
        {latencyMs !== null && status !== "connecting" && ` · ${latencyMs} ms`}
      </span>
    </div>
  );
}

function PanelPlaceholder({ text }: { text: string }) {
  return (
    <div className="flex min-h-[240px] items-center justify-center rounded-lg border border-dashed border-[#2a323d] text-[13px] text-[#8b95a5]">
      {text}
    </div>
  );
}
