"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  R2AnalyticsPayload,
  R2FolderSummary,
  R2OverviewPayload,
} from "@/types/news";
import {
  AlertTriangle,
  BarChart3,
  Building2,
  Calendar,
  CircleCheck,
  Cloud,
  Download,
  FileArchive,
  FileText,
  FolderOpen,
  Globe2,
  Languages,
  MapPin,
  RefreshCw,
  Save,
  Trash2,
} from "lucide-react";
import { eventMeta } from "@/components/admin/event-meta";

const MAX_ZIP_BYTES = 750 * 1024 * 1024; // 750 MB safe container ZIP limit

function fmtBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(2)} ${units[idx]}`;
}

function fmtShortDate(iso?: string | null): string {
  if (!iso) return "—";
  return iso.slice(0, 19).replace("T", " ");
}

function quotaBarColor(pct: number): string {
  if (pct >= 88) return "bg-[#f87171]";
  if (pct >= 68) return "bg-[#facc15]";
  return "bg-[#4c8dff]";
}

export function R2StorageAdmin() {
  const [overview, setOverview] = useState<R2OverviewPayload | null>(null);
  const [analytics, setAnalytics] = useState<R2AnalyticsPayload | null>(null);
  const [loadingOverview, setLoadingOverview] = useState<boolean>(true);
  const [loadingAnalytics, setLoadingAnalytics] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  // Expanded folders & file search
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [fileQuery, setFileQuery] = useState<string>("");

  // Direct PC folder download state (File System Access API for multi-GB backups)
  const [syncingToPc, setSyncingToPc] = useState<boolean>(false);
  const [syncProgress, setSyncProgress] = useState<{
    label: string;
    doneFiles: number;
    totalFiles: number;
    doneBytes: number;
    totalBytes: number;
    currentKey: string;
    skipped: number;
  } | null>(null);
  const cancelSyncRef = useRef<boolean>(false);

  // Backup verification & Delete / Reset confirmation state
  const [backupVerifiedInfo, setBackupVerifiedInfo] = useState<string | null>(null);
  const [confirmBackupOverride, setConfirmBackupOverride] = useState<boolean>(false);
  const [clearLocalToo, setClearLocalToo] = useState<boolean>(true);
  const [resetPhrase, setResetPhrase] = useState<string>("");
  const [adminKey, setAdminKey] = useState<string>("");
  const [purgingTarget, setPurgingTarget] = useState<string | null>(null);
  const [folderDeleteConfirm, setFolderDeleteConfirm] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/r2/overview", { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as Partial<R2OverviewPayload>;
      const normalized: R2OverviewPayload = {
        configured: Boolean(data?.configured),
        provider: data?.provider || "s3_r2",
        bucket: data?.bucket || "bigwarn",
        endpoint: data?.endpoint,
        admin_secret_required: Boolean(data?.admin_secret_required),
        last_sync_at: data?.last_sync_at,
        sync_status: data?.sync_status,
        quota_bytes: Number(data?.quota_bytes) || 10 * 1024 * 1024 * 1024,
        used_bytes: Number(data?.used_bytes) || 0,
        remaining_bytes: Number(data?.remaining_bytes ?? 10 * 1024 * 1024 * 1024),
        used_percent: Number(data?.used_percent) || 0,
        total_objects: Number(data?.total_objects) || 0,
        folders: Array.isArray(data?.folders) ? data.folders : [],
        by_format: Array.isArray(data?.by_format) ? data.by_format : [],
        by_date: Array.isArray(data?.by_date) ? data.by_date : [],
        generated_at: data?.generated_at,
        error: data?.error,
        backend_origin: data?.backend_origin,
      };
      setOverview(normalized);
      if (!res.ok || data?.error) {
        setErrorMsg(data?.error || `R2 overview failed (HTTP ${res.status})`);
      }
    } catch (e: any) {
      setErrorMsg(e?.message || "Failed to fetch R2 storage overview.");
    } finally {
      setLoadingOverview(false);
    }
  }, []);

  const loadAnalytics = useCallback(async () => {
    setLoadingAnalytics(true);
    try {
      const res = await fetch("/api/r2/analytics", { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as Partial<R2AnalyticsPayload>;
      if (res.ok && data && data.summary && !data.error) {
        setAnalytics({
          generated_at: data.generated_at || "",
          scan_duration_ms: Number(data.scan_duration_ms) || 0,
          truncated: Boolean(data.truncated),
          files_scanned: Number(data.files_scanned) || 0,
          total_files: Number(data.total_files) || 0,
          bytes_scanned: Number(data.bytes_scanned) || 0,
          summary: data.summary,
          veracity_tiers: data.veracity_tiers || {},
          by_language: Array.isArray(data.by_language) ? data.by_language : [],
          by_event_type: Array.isArray(data.by_event_type) ? data.by_event_type : [],
          by_area: Array.isArray(data.by_area) ? data.by_area : [],
          by_source: Array.isArray(data.by_source) ? data.by_source : [],
          by_date: Array.isArray(data.by_date) ? data.by_date : [],
          seen_urls_by_domain: Array.isArray(data.seen_urls_by_domain) ? data.seen_urls_by_domain : [],
          archives: Array.isArray(data.archives) ? data.archives : [],
        });
      } else if (data?.error) {
        setErrorMsg(data.error);
      }
    } catch (e: any) {
      setErrorMsg(e?.message || "Failed to compute R2 content analytics.");
    } finally {
      setLoadingAnalytics(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
    loadAnalytics();
  }, [loadOverview, loadAnalytics]);

  const downloadZipUrl = (prefix = "") => {
    const q = prefix ? `?prefix=${encodeURIComponent(prefix)}` : "";
    return `/api/r2/download-zip${q}`;
  };

  const downloadFileUrl = (key: string, streamMode = false) =>
    `/api/r2/download-file?key=${encodeURIComponent(key)}${streamMode ? "&mode=stream" : ""}`;

  const handleZipDownload = (prefix: string, bytes: number, label: string) => {
    if (bytes > MAX_ZIP_BYTES) {
      setErrorMsg(
        `${label} is ${fmtBytes(bytes)} (exceeds ${fmtBytes(
          MAX_ZIP_BYTES
        )} single-ZIP container limit). Use "Save Folders Directly to PC" or download smaller subfolders.`
      );
      return;
    }
    setErrorMsg(null);
    const a = document.createElement("a");
    a.href = downloadZipUrl(prefix);
    a.download = "";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setBackupVerifiedInfo(
      `Triggered folder-preserved ZIP download (${label}, ${fmtBytes(bytes)}) at ${new Date().toLocaleTimeString()}`
    );
  };

  // Multi-GB Folder-Preserved Direct Save to PC (Chrome/Edge File System Access API)
  const saveFilesDirectlyToPc = async (
    files: Array<{ key: string; size: number }>,
    label: string
  ) => {
    const picker = (window as any).showDirectoryPicker;
    if (typeof picker !== "function") {
      setErrorMsg(
        "Direct multi-GB folder save requires Chrome or Edge desktop browser. On other browsers, use per-folder .zip downloads below."
      );
      return;
    }
    if (!files.length) return;

    setErrorMsg(null);
    setStatusBanner(null);
    cancelSyncRef.current = false;

    let rootDir: any;
    try {
      rootDir = await picker({ mode: "readwrite" });
    } catch {
      return; // User cancelled picker
    }

    setSyncingToPc(true);
    const totalBytes = files.reduce((acc, f) => acc + f.size, 0);

    // Best-effort: enable R2 bucket GET/HEAD CORS + fetch direct CDN presigned URLs for zero-limit speed
    const presignedMap = new Map<string, string>();
    try {
      await fetch("/api/r2/enable-cors", { method: "POST" });
      const pRes = await fetch("/api/r2/presign-batch", { cache: "no-store" });
      if (pRes.ok) {
        const pJson = await pRes.json();
        for (const it of pJson.items || []) {
          if (it.key && it.url) presignedMap.set(it.key, it.url);
        }
      }
    } catch {
      // Fallback to authenticated /api/r2/download-file stream seamlessly
    }

    let doneFiles = 0;
    let doneBytes = 0;
    let skipped = 0;

    setSyncProgress({
      label,
      doneFiles: 0,
      totalFiles: files.length,
      doneBytes: 0,
      totalBytes,
      currentKey: files[0]?.key || "",
      skipped: 0,
    });

    const dirCache = new Map<string, any>();
    dirCache.set("", rootDir);

    async function ensureDir(segments: string[]): Promise<any> {
      let curPath = "";
      let curHandle = rootDir;
      for (const seg of segments) {
        if (!seg) continue;
        curPath = curPath ? `${curPath}/${seg}` : seg;
        let cached = dirCache.get(curPath);
        if (!cached) {
          cached = await curHandle.getDirectoryHandle(seg, { create: true });
          dirCache.set(curPath, cached);
        }
        curHandle = cached;
      }
      return curHandle;
    }

    let idx = 0;
    const concurrency = 3;

    async function worker() {
      while (!cancelSyncRef.current) {
        const myIdx = idx++;
        if (myIdx >= files.length) break;
        const item = files[myIdx];
        const parts = item.key.split("/").filter(Boolean);
        const fileName = parts.pop() || "object.dat";
        const dirHandle = await ensureDir(parts);

        // Resume support: skip if existing local file has identical exact byte size
        let alreadyExists = false;
        try {
          const existingHandle = await dirHandle.getFileHandle(fileName, { create: false });
          const existingFile = await existingHandle.getFile();
          if (existingFile.size === item.size && item.size > 0) {
            alreadyExists = true;
          }
        } catch {
          alreadyExists = false;
        }

        if (alreadyExists) {
          skipped += 1;
          doneFiles += 1;
          doneBytes += item.size;
          setSyncProgress({
            label,
            doneFiles,
            totalFiles: files.length,
            doneBytes,
            totalBytes,
            currentKey: `Skipped existing: ${item.key}`,
            skipped,
          });
          continue;
        }

        const directUrl = presignedMap.get(item.key);
        let resp: Response | null = null;
        if (directUrl) {
          try {
            resp = await fetch(directUrl);
          } catch {
            resp = null;
          }
        }
        if (!resp || !resp.ok || !resp.body) {
          resp = await fetch(downloadFileUrl(item.key, true));
        }
        if (!resp.ok || !resp.body) {
          throw new Error(`Failed downloading ${item.key} (HTTP ${resp.status})`);
        }
        const fileHandle = await dirHandle.getFileHandle(fileName, { create: true });
        const writable = await fileHandle.createWritable();
        await resp.body.pipeTo(writable);

        doneFiles += 1;
        doneBytes += item.size;
        setSyncProgress({
          label,
          doneFiles,
          totalFiles: files.length,
          doneBytes,
          totalBytes,
          currentKey: item.key,
          skipped,
        });
      }
    }

    try {
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      if (cancelSyncRef.current) {
        setStatusBanner(
          `Paused folder download (${doneFiles}/${files.length} files saved). Click Save again to resume cleanly.`
        );
      } else {
        const msg = `Saved ${files.length} files (${fmtBytes(totalBytes)}) to local PC preserving all R2 folders (${skipped} skipped).`;
        setBackupVerifiedInfo(msg);
        setStatusBanner(msg);
      }
    } catch (e: any) {
      setErrorMsg(e?.message || "Folder download interrupted — click Save again to resume.");
    } finally {
      setSyncingToPc(false);
    }
  };

  const executePurge = async (prefix: string, clearLocal: boolean) => {
    setPurgingTarget(prefix || "__ALL__");
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (adminKey.trim()) headers["X-Admin-Key"] = adminKey.trim();

      const res = await fetch("/api/r2/purge", {
        method: "POST",
        headers,
        body: JSON.stringify({
          confirm: prefix ? "DELETE_FOLDER_R2_DATA" : "DELETE_ALL_R2_DATA",
          prefix,
          clear_local: clearLocal,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || `Purge failed (HTTP ${res.status})`);
        return;
      }

      setResetPhrase("");
      setFolderDeleteConfirm(null);
      setStatusBanner(
        `Deleted ${data.deleted_count} objects (freed ${fmtBytes(data.freed_bytes)}). Remaining in "${
          data.prefix
        }": ${data.remaining_objects} objects (${fmtBytes(data.remaining_bytes)}).` +
          (data.cleared_local_files ? ` Cleared ${data.cleared_local_files} local cache files.` : "")
      );
      await loadOverview();
      await loadAnalytics();
    } catch (e: any) {
      setErrorMsg(e?.message || "Failed to purge Cloudflare R2 storage.");
    } finally {
      setPurgingTarget(null);
    }
  };

  const allFiles = useMemo(() => {
    return (overview?.folders || []).flatMap((f) => f.files || []);
  }, [overview]);

  const toggleFolder = (folderName: string) => {
    setExpandedFolders((prev) => ({ ...prev, [folderName]: !prev[folderName] }));
  };

  const canFullReset =
    (Boolean(backupVerifiedInfo) || confirmBackupOverride) &&
    resetPhrase.trim().toUpperCase() === "RESET 0 GB" &&
    purgingTarget === null &&
    (overview?.total_objects ?? 0) > 0;

  return (
    <div className="space-y-4 text-[#e6edf3]">
      {/* Error / Status Banners */}
      {errorMsg && (
        <div className="bg-[#381c1c] border border-[#f87171]/60 text-[#fca5a5] rounded-[10px] px-4 py-2.5 text-[13px] flex items-center justify-between gap-3">
          <span className="inline-flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5 shrink-0" />{errorMsg}</span>
          <button
            onClick={() => setErrorMsg(null)}
            className="text-xs bg-transparent border border-[#f87171]/40 px-2 py-0.5 rounded cursor-pointer text-[#fca5a5]"
          >
            Dismiss
          </button>
        </div>
      )}

      {statusBanner && (
        <div className="bg-[#183028] border border-[#4c8dff]/60 text-[#86efac] rounded-[10px] px-4 py-2.5 text-[13px] flex items-center justify-between gap-3">
          <span className="inline-flex items-center gap-1.5"><CircleCheck className="h-3.5 w-3.5 shrink-0" />{statusBanner}</span>
          <button
            onClick={() => setStatusBanner(null)}
            className="text-xs bg-transparent border border-[#4c8dff]/40 px-2 py-0.5 rounded cursor-pointer text-[#86efac]"
          >
            OK
          </button>
        </div>
      )}

      {/* Top Storage Quota & Controls Card */}
      <section className="bg-[#151b23] border border-[#2a323d] rounded-[10px] p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[16px] font-bold text-[#e6edf3] m-0">
                <span className="inline-flex items-center gap-1.5"><Cloud className="h-4 w-4 text-[#8b95a5] shrink-0" />Cloudflare R2 storage and lifecycle</span>
              </h2>
              <span className="text-[11px] font-mono bg-[#1f2630] border border-[#2a323d] text-[#4c8dff] px-2 py-0.5 rounded-full">
                Bucket: {overview?.bucket || "bigwarn"}
              </span>
              <span className="text-[11px] font-mono bg-[#1f2630] border border-[#2a323d] text-[#8b95a5] px-2 py-0.5 rounded-full">
                Source: {overview?.backend_origin || "detecting…"}
              </span>
            </div>
            <p className="text-[12.5px] text-[#8b95a5] mt-1 mb-0">
              Monitor your 10 GB free quota, analyze stored Gold/Silver/Bronze news data, download all folders preserving exact structure to your PC, then wipe R2 back to 0 bytes cleanly.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => {
                loadOverview();
                loadAnalytics();
              }}
              disabled={loadingOverview}
              className="text-[12.5px] font-medium bg-[#1f2630] border border-[#2a323d] hover:border-[#4c8dff] text-[#e6edf3] rounded-[7px] px-3 py-1.5 cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5"><RefreshCw className={`h-3.5 w-3.5 ${loadingOverview ? "animate-spin" : ""}`} />{loadingOverview ? "Scanning R2…" : "Refresh"}</span>
            </button>

            <button
              onClick={() => saveFilesDirectlyToPc(allFiles, "ALL R2 Folders")}
              disabled={syncingToPc || !allFiles.length}
              className="text-[12.5px] font-semibold bg-[#4c8dff] text-[#0d1117] hover:opacity-90 disabled:opacity-45 rounded-[7px] px-3 py-1.5 border-0 cursor-pointer"
              title="Pick a folder on your PC to save ALL R2 folders directly (supports 8+ GB with resume!)"
            >
              <span className="inline-flex items-center gap-1.5"><Save className="h-3.5 w-3.5 shrink-0" />Save all folders ({fmtBytes(overview?.used_bytes || 0)})</span>
            </button>

            <button
              onClick={() =>
                handleZipDownload("", overview?.used_bytes || 0, "All R2 Folders")
              }
              disabled={!allFiles.length || syncingToPc}
              className="text-[12.5px] font-medium bg-[#1f2630] border border-[#2a323d] hover:border-[#4c8dff] disabled:opacity-45 text-[#e6edf3] rounded-[7px] px-3 py-1.5 cursor-pointer"
              title="Download entire bucket as single .zip (supported up to 750 MB; use Save ALL to PC for multi-GB)"
            >
              <span className="inline-flex items-center gap-1.5"><FileArchive className="h-3.5 w-3.5 shrink-0" />Download all (.zip)</span>
            </button>
          </div>
        </div>

        {/* Quota Progress Bar */}
        <div className="bg-[#0d1117] border border-[#2a323d] rounded-[8px] p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
            <div>
              <span className="text-[#8b95a5]">Free Tier Used: </span>
              <b className="font-mono text-[14px] text-[#e6edf3]">
                {fmtBytes(overview?.used_bytes || 0)}
              </b>
              <span className="text-[#8b95a5] font-mono">
                {" "}
                / 10.00 GB ({(overview?.used_percent || 0).toFixed(2)}%)
              </span>
            </div>
            <div className="flex flex-wrap gap-3 font-mono text-[12px]">
              <span className="text-[#4c8dff]">
                Free Left: {fmtBytes(overview?.remaining_bytes ?? 10 * 1024 ** 3)}
              </span>
              <span className="text-[#8b95a5]">
                Objects: <b className="text-[#e6edf3]">{overview?.total_objects || 0}</b>
              </span>
              <span className="text-[#8b95a5]">
                Folders: <b className="text-[#e6edf3]">{overview?.folders?.length || 0}</b>
              </span>
            </div>
          </div>

          <div className="w-full h-3 bg-[#1f2630] rounded-full overflow-hidden border border-[#2a323d]">
            <div
              className={`h-full transition-all duration-500 ${quotaBarColor(
                overview?.used_percent || 0
              )}`}
              style={{
                width: `${Math.min(100, Math.max(overview?.used_bytes ? 1 : 0, overview?.used_percent || 0))}%`,
              }}
            />
          </div>

          {/* Format Chips */}
          {(overview?.by_format?.length || 0) > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1 text-[11.5px]">
              {(overview?.by_format || []).map((fmt) => (
                <span
                  key={fmt.ext}
                  className="bg-[#151b23] border border-[#2a323d] px-2 py-0.5 rounded-[5px] font-mono text-[#8b95a5]"
                >
                  <b className="text-[#e6edf3]">{fmt.ext}</b>: {fmt.count} files ({fmtBytes(fmt.bytes)})
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Live Multi-GB Download Progress Bar */}
        {syncProgress && (
          <div className="bg-[#162721] border border-[#4c8dff]/50 rounded-[8px] p-3 space-y-1.5">
            <div className="flex items-center justify-between text-[12.5px]">
              <span className="font-semibold text-[#4c8dff]">
                {syncingToPc ? `Downloading ${syncProgress.label}…` : `Finished: ${syncProgress.label}`}
              </span>
              <div className="flex items-center gap-3 font-mono text-[12px]">
                <span>
                  {syncProgress.doneFiles} / {syncProgress.totalFiles} files (
                  {fmtBytes(syncProgress.doneBytes)} / {fmtBytes(syncProgress.totalBytes)})
                </span>
                {syncingToPc && (
                  <button
                    onClick={() => {
                      cancelSyncRef.current = true;
                    }}
                    className="bg-[#381c1c] text-[#fca5a5] border border-[#f87171]/50 px-2 py-0.5 rounded text-[11px] cursor-pointer"
                  >
                    Pause
                  </button>
                )}
              </div>
            </div>
            <div className="w-full h-2 bg-[#0d1117] rounded-full overflow-hidden">
              <div
                className="h-full bg-[#4c8dff] transition-all duration-200"
                style={{
                  width: `${
                    syncProgress.totalFiles
                      ? Math.round((syncProgress.doneFiles / syncProgress.totalFiles) * 100)
                      : 0
                  }%`,
                }}
              />
            </div>
            <div className="font-mono text-[11px] text-[#8b95a5] truncate">
              {syncProgress.currentKey}
            </div>
          </div>
        )}
      </section>

      {/* FULL ANALYTICS DASHBOARD */}
      <section className="bg-[#151b23] border border-[#2a323d] rounded-[10px] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[15px] font-bold text-[#e6edf3] m-0">
              <span className="inline-flex items-center gap-1.5"><BarChart3 className="h-4 w-4 text-[#8b95a5] shrink-0" />Stored data analytics</span>
            </h3>
            <p className="text-[12px] text-[#8b95a5] m-0 mt-0.5">
              Aggregated across stored Gold clusters, Silver threats, Bronze articles, crawl state, and archives
              {analytics && (
                <span className="font-mono text-[#e6edf3]">
                  {" "}
                  ({analytics.files_scanned}/{analytics.total_files} files scanned in{" "}
                  {analytics.scan_duration_ms}ms
                  {analytics.truncated ? " — time-bounded sample" : ""})
                </span>
              )}
            </p>
          </div>

          <button
            onClick={loadAnalytics}
            disabled={loadingAnalytics}
            className="text-[12.5px] font-medium bg-[#1f2630] border border-[#2a323d] hover:border-[#4c8dff] text-[#e6edf3] rounded-[7px] px-3 py-1 cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5"><RefreshCw className={`h-3.5 w-3.5 ${loadingAnalytics ? "animate-spin" : ""}`} />{loadingAnalytics ? "Analyzing…" : "Re-analyze"}</span>
          </button>
        </div>

        {loadingAnalytics && !analytics ? (
          <div className="py-8 text-center text-[13px] text-[#8b95a5]">
            Streaming R2 JSON/JSONL partitions for content analytics…
          </div>
        ) : analytics ? (
          <>
            {/* KPI Stat Tiles */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              <div className="bg-[#0d1117] border border-[#2a323d] rounded-[8px] p-2.5">
                <div className="text-[11px] text-[#8b95a5]">Gold clusters</div>
                <div className="font-mono text-[18px] font-bold text-[#4c8dff]">
                  {analytics.summary.gold_clusters.toLocaleString()}
                </div>
                <div className="text-[10.5px] text-[#8b95a5]">
                  {analytics.summary.gold_confirmed_multi_source} multi-source
                </div>
              </div>

              <div className="bg-[#0d1117] border border-[#2a323d] rounded-[8px] p-2.5">
                <div className="text-[11px] text-[#8b95a5]">Silver disruption records</div>
                <div className="font-mono text-[18px] font-bold text-[#e6edf3]">
                  {analytics.summary.silver_disruptions.toLocaleString()}
                </div>
                <div className="text-[10.5px] text-[#8b95a5]">
                  {analytics.summary.distinct_areas} OSM areas
                </div>
              </div>

              <div className="bg-[#0d1117] border border-[#2a323d] rounded-[8px] p-2.5">
                <div className="text-[11px] text-[#8b95a5]">Bronze / raw articles</div>
                <div className="font-mono text-[18px] font-bold text-[#facc15]">
                  {(analytics.summary.bronze_articles || analytics.summary.raw_articles).toLocaleString()}
                </div>
                <div className="text-[10.5px] text-[#8b95a5]">
                  {analytics.summary.total_words.toLocaleString()} words scanned
                </div>
              </div>

              <div className="bg-[#0d1117] border border-[#2a323d] rounded-[8px] p-2.5">
                <div className="text-[11px] text-[#8b95a5]"><span className="inline-flex items-center gap-1.5"><Globe2 className="h-3 w-3 shrink-0" />Crawled URLs</span></div>
                <div className="font-mono text-[18px] font-bold text-[#60a5fa]">
                  {analytics.summary.seen_urls_total.toLocaleString()}
                </div>
                <div className="text-[10.5px] text-[#8b95a5]">
                  {analytics.summary.distinct_sources} active sources
                </div>
              </div>

              <div className="bg-[#0d1117] border border-[#2a323d] rounded-[8px] p-2.5">
                <div className="text-[11px] text-[#8b95a5]"><span className="inline-flex items-center gap-1.5"><FileText className="h-3 w-3 shrink-0" />TXT archives</span></div>
                <div className="font-mono text-[18px] font-bold text-[#e6edf3]">
                  {analytics.summary.archive_txt_count}
                </div>
                <div className="text-[10.5px] text-[#8b95a5]">Gold+Silver+Bronze logs</div>
              </div>

              <div className="bg-[#0d1117] border border-[#2a323d] rounded-[8px] p-2.5">
                <div className="text-[11px] text-[#8b95a5]"><span className="inline-flex items-center gap-1.5"><Languages className="h-3 w-3 shrink-0" />English vs Bangla</span></div>
                <div className="font-mono text-[14px] font-bold text-[#e6edf3] mt-0.5">
                  {analytics.by_language.map((l) => `${l.lang.toUpperCase()}:${l.count}`).join(" · ") || "—"}
                </div>
                <div className="text-[10.5px] text-[#8b95a5]">
                  Veracity H:{analytics.veracity_tiers.HIGH || 0} M:{analytics.veracity_tiers.MEDIUM || 0} L:{analytics.veracity_tiers.LOW || 0}
                </div>
              </div>
            </div>

            {/* Horizontal Bar Distributions: Events, Areas, Sources */}
            <div className="grid gap-3 md:grid-cols-3">
              {/* Top Events */}
              <div className="bg-[#0d1117] border border-[#2a323d] rounded-[8px] p-3">
                <div className="text-[12.5px] font-bold mb-2"><span className="inline-flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5 text-[#8b95a5] shrink-0" />Disruption event types</span></div>
                <div className="space-y-1.5">
                  {analytics.by_event_type.slice(0, 8).map((ev) => {
                    const max = analytics.by_event_type[0]?.count || 1;
                    return (
                      <div key={ev.event_type} className="text-[11.5px]">
                        <div className="flex justify-between font-mono mb-0.5">
                          <span className="font-sans">{eventMeta(ev.event_type).label}</span>
                          <span className="text-[#e6edf3]">{ev.count}</span>
                        </div>
                        <div className="w-full h-1.5 bg-[#1f2630] rounded">
                          <div
                            className="h-full bg-[#f87171] rounded"
                            style={{ width: `${Math.round((ev.count / max) * 100)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                  {analytics.by_event_type.length === 0 && (
                    <div className="text-[11.5px] text-[#8b95a5]">No event data yet.</div>
                  )}
                </div>
              </div>

              {/* Top Areas */}
              <div className="bg-[#0d1117] border border-[#2a323d] rounded-[8px] p-3">
                <div className="text-[12.5px] font-bold mb-2"><span className="inline-flex items-center gap-1.5"><MapPin className="h-3.5 w-3.5 text-[#8b95a5] shrink-0" />Top hotspot areas</span></div>
                <div className="space-y-1.5">
                  {analytics.by_area.slice(0, 8).map((ar) => {
                    const max = analytics.by_area[0]?.count || 1;
                    return (
                      <div key={ar.area} className="text-[11.5px]">
                        <div className="flex justify-between font-mono mb-0.5">
                          <span>{ar.area}</span>
                          <span className="text-[#facc15]">{ar.count}</span>
                        </div>
                        <div className="w-full h-1.5 bg-[#1f2630] rounded">
                          <div
                            className="h-full bg-[#facc15] rounded"
                            style={{ width: `${Math.round((ar.count / max) * 100)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                  {analytics.by_area.length === 0 && (
                    <div className="text-[11.5px] text-[#8b95a5]">No area data yet.</div>
                  )}
                </div>
              </div>

              {/* Top Sources */}
              <div className="bg-[#0d1117] border border-[#2a323d] rounded-[8px] p-3">
                <div className="text-[12.5px] font-bold mb-2"><span className="inline-flex items-center gap-1.5"><Building2 className="h-3.5 w-3.5 text-[#8b95a5] shrink-0" />Top reporting publishers</span></div>
                <div className="space-y-1.5">
                  {analytics.by_source.slice(0, 8).map((sr) => {
                    const max = analytics.by_source[0]?.count || 1;
                    return (
                      <div key={sr.source} className="text-[11.5px]">
                        <div className="flex justify-between font-mono mb-0.5 gap-2">
                          <span className="truncate">{sr.source}</span>
                          <span className="text-[#4c8dff] shrink-0">{sr.count}</span>
                        </div>
                        <div className="w-full h-1.5 bg-[#1f2630] rounded">
                          <div
                            className="h-full bg-[#4c8dff] rounded"
                            style={{ width: `${Math.round((sr.count / max) * 100)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                  {analytics.by_source.length === 0 && (
                    <div className="text-[11.5px] text-[#8b95a5]">No source data yet.</div>
                  )}
                </div>
              </div>
            </div>

            {/* Daily Storage & Ingestion Table */}
            {(overview?.by_date?.length || 0) > 0 && (
              <div className="bg-[#0d1117] border border-[#2a323d] rounded-[8px] p-3 overflow-x-auto">
                <div className="text-[12.5px] font-bold mb-2">
                  <span className="inline-flex items-center gap-1.5"><Calendar className="h-3.5 w-3.5 text-[#8b95a5] shrink-0" />Storage footprint by date partition</span>
                </div>
                <table className="w-full text-left border-collapse text-[12px]">
                  <thead>
                    <tr className="border-b border-[#2a323d] text-[#8b95a5] font-mono">
                      <th className="py-1.5 pr-3">Date</th>
                      <th className="py-1.5 px-2">Files</th>
                      <th className="py-1.5 px-2">Raw/Logs</th>
                      <th className="py-1.5 px-2">Bronze</th>
                      <th className="py-1.5 px-2">Silver</th>
                      <th className="py-1.5 px-2">Gold</th>
                      <th className="py-1.5 px-2">Archives</th>
                      <th className="py-1.5 pl-2 text-right">Total Size</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(overview?.by_date || []).map((row) => (
                      <tr
                        key={row.date}
                        className="border-b border-[#2a323d]/50 hover:bg-[#151b23]"
                      >
                        <td className="py-1.5 pr-3 font-mono text-[#4c8dff]">{row.date}</td>
                        <td className="py-1.5 px-2 font-mono">{row.files}</td>
                        <td className="py-1.5 px-2 font-mono text-[#8b95a5]">{fmtBytes(row.raw_bytes)}</td>
                        <td className="py-1.5 px-2 font-mono text-[#facc15]">{fmtBytes(row.bronze_bytes)}</td>
                        <td className="py-1.5 px-2 font-mono text-[#e6edf3]">{fmtBytes(row.silver_bytes)}</td>
                        <td className="py-1.5 px-2 font-mono text-[#4c8dff]">{fmtBytes(row.gold_bytes)}</td>
                        <td className="py-1.5 px-2 font-mono text-[#60a5fa]">{fmtBytes(row.archive_bytes)}</td>
                        <td className="py-1.5 pl-2 text-right font-mono font-bold">
                          {fmtBytes(row.total_bytes)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : null}
      </section>

      {/* FOLDER-WISE EXPLORER & DOWNLOADS */}
      <section className="bg-[#151b23] border border-[#2a323d] rounded-[10px] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[15px] font-bold text-[#e6edf3] m-0">
              <span className="inline-flex items-center gap-1.5"><FolderOpen className="h-4 w-4 text-[#8b95a5] shrink-0" />Folder storage explorer ({overview?.folders?.length || 0} top-level folders)</span>
            </h3>
            <p className="text-[12px] text-[#8b95a5] m-0 mt-0.5">
              Expand any folder to inspect subfolders (`date=...`), download preserved `.zip` batches, or delete specific heavy folders (like `retention_archives`).
            </p>
          </div>
          <input
            type="search"
            value={fileQuery}
            onChange={(e) => setFileQuery(e.target.value)}
            placeholder="Filter file keys inside folders…"
            className="text-[12.5px] text-[#e6edf3] bg-[#0d1117] border border-[#2a323d] rounded-[7px] px-2.5 py-1 min-w-[220px] focus:outline-none focus:border-[#4c8dff]"
          />
        </div>

        <div className="space-y-2">
          {(overview?.folders || []).map((f: R2FolderSummary) => {
            const isOpen = Boolean(expandedFolders[f.folder]);
            const q = fileQuery.trim().toLowerCase();
            const fFiles = f.files || [];
            const fSubs = f.subfolders || [];
            const matchingFiles = q
              ? fFiles.filter((it) => it.key.toLowerCase().includes(q))
              : fFiles;

            return (
              <div
                key={f.folder}
                className="bg-[#0d1117] border border-[#2a323d] rounded-[8px] overflow-hidden"
              >
                {/* Folder Header */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                  <button
                    onClick={() => toggleFolder(f.folder)}
                    className="flex items-center gap-2 text-left bg-transparent border-0 text-[#e6edf3] cursor-pointer p-0"
                  >
                    <span className="font-mono text-[12px] text-[#8b95a5]">
                      {isOpen ? "▼" : "▶"}
                    </span>
                    <span className="font-mono font-bold text-[13.5px] text-[#4c8dff]">
                      {f.prefix || "(root)"}
                    </span>
                    <span className="text-[11.5px] font-mono bg-[#151b23] border border-[#2a323d] px-2 py-0.5 rounded">
                      {f.file_count} files
                    </span>
                    <span className="text-[11.5px] font-mono font-semibold text-[#e6edf3]">
                      {fmtBytes(f.total_bytes)}
                    </span>
                    <span className="text-[11px] font-mono text-[#8b95a5]">
                      ({f.pct_of_used}% of bucket)
                    </span>
                  </button>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      onClick={() =>
                        saveFilesDirectlyToPc(f.files, `Folder ${f.folder}`)
                      }
                      disabled={syncingToPc}
                      className="text-[11.5px] bg-[#151b23] border border-[#2a323d] hover:border-[#4c8dff] text-[#e6edf3] px-2.5 py-1 rounded cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-1.5"><Save className="h-3.5 w-3.5 shrink-0" />Save folder</span>
                    </button>

                    <button
                      onClick={() =>
                        handleZipDownload(f.prefix, f.total_bytes, f.folder)
                      }
                      disabled={f.total_bytes > MAX_ZIP_BYTES || syncingToPc}
                      className="text-[11.5px] bg-[#151b23] border border-[#2a323d] hover:border-[#4c8dff] disabled:opacity-40 text-[#e6edf3] px-2.5 py-1 rounded cursor-pointer"
                      title={
                        f.total_bytes > MAX_ZIP_BYTES
                          ? `Folder > ${fmtBytes(MAX_ZIP_BYTES)} — open folder to ZIP by date or click Save Folder`
                          : `Download ${f.folder} as folder-preserved .zip`
                      }
                    >
                      <span className="inline-flex items-center gap-1.5"><FileArchive className="h-3.5 w-3.5 shrink-0" />.zip</span>
                    </button>

                    {folderDeleteConfirm === f.prefix ? (
                      <span className="inline-flex items-center gap-1">
                        <button
                          onClick={() => executePurge(f.prefix, false)}
                          disabled={purgingTarget !== null}
                          className="text-[11.5px] font-semibold bg-[#f87171] text-[#0d1117] border-0 px-2.5 py-1 rounded cursor-pointer"
                        >
                          {purgingTarget === f.prefix ? "Deleting…" : "Confirm Delete"}
                        </button>
                        <button
                          onClick={() => setFolderDeleteConfirm(null)}
                          className="text-[11.5px] bg-[#1f2630] text-[#8b95a5] border border-[#2a323d] px-2 py-1 rounded cursor-pointer"
                        >
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button
                        onClick={() => setFolderDeleteConfirm(f.prefix)}
                        className="text-[11.5px] bg-[#2b1717] border border-[#f87171]/40 hover:border-[#f87171] text-[#fca5a5] px-2.5 py-1 rounded cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-1.5"><Trash2 className="h-3.5 w-3.5 shrink-0" />Delete folder</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Expanded Subfolders + File List */}
                {isOpen && (
                  <div className="border-t border-[#2a323d] px-3 py-2.5 space-y-2.5 bg-[#151715]">
                    {fSubs.length > 0 && (
                      <div>
                        <div className="text-[11.5px] font-semibold text-[#8b95a5] mb-1.5">
                          Subfolders inside `{f.folder}/` (folder-preserved .zip per partition):
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {fSubs.map((sf) => (
                            <div
                              key={sf.prefix}
                              className="inline-flex items-center gap-1.5 bg-[#151b23] border border-[#2a323d] rounded px-2 py-1 text-[11.5px] font-mono"
                            >
                              <span className="text-[#e6edf3]">{sf.name}</span>
                              <span className="text-[#8b95a5]">
                                ({sf.file_count} • {fmtBytes(sf.total_bytes)})
                              </span>
                              {sf.total_bytes <= MAX_ZIP_BYTES && (
                                <button
                                  onClick={() =>
                                    handleZipDownload(sf.prefix, sf.total_bytes, sf.prefix)
                                  }
                                  className="text-[#4c8dff] bg-transparent border-0 p-0 cursor-pointer hover:underline"
                                  title={`Download ${sf.prefix} as .zip`}
                                >
                                  .zip
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="max-h-[260px] overflow-auto border border-[#2a323d] rounded">
                      <table className="w-full text-left border-collapse text-[11.5px]">
                        <thead className="sticky top-0 bg-[#151b23] text-[#8b95a5] font-mono">
                          <tr className="border-b border-[#2a323d]">
                            <th className="py-1.5 px-2">Object Key</th>
                            <th className="py-1.5 px-2">Size</th>
                            <th className="py-1.5 px-2">Modified</th>
                            <th className="py-1.5 px-2 text-right">Download</th>
                          </tr>
                        </thead>
                        <tbody>
                          {matchingFiles.slice(0, 150).map((it) => (
                            <tr
                              key={it.key}
                              className="border-b border-[#2a323d]/40 hover:bg-[#151b23]"
                            >
                              <td className="py-1 px-2 font-mono break-all text-[#e6edf3]">
                                {it.key}
                              </td>
                              <td className="py-1 px-2 font-mono whitespace-nowrap text-[#8b95a5]">
                                {fmtBytes(it.size)}
                              </td>
                              <td className="py-1 px-2 font-mono whitespace-nowrap text-[#8b95a5]">
                                {fmtShortDate(it.last_modified)}
                              </td>
                              <td className="py-1 px-2 text-right whitespace-nowrap">
                                <a
                                  href={downloadFileUrl(it.key)}
                                  download={it.name}
                                  className="text-[#4c8dff] font-mono no-underline hover:underline"
                                >
                                  <Download className="mr-0.5 inline h-3 w-3" />{it.ext}
                                </a>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {matchingFiles.length > 150 && (
                        <div className="px-2 py-1 text-[11px] text-[#8b95a5] bg-[#151b23] font-mono">
                          Showing first 150 of {matchingFiles.length} matching objects (use search filter or Save Folder for all).
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* STEP 3: FULL DELETE ALL & RESET CLOUDFLARE R2 TO 0 BYTES */}
      <section className="bg-[#211515] border border-[#f87171]/50 rounded-[10px] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[15px] font-bold text-[#fca5a5] m-0">
              <span className="inline-flex items-center gap-1.5"><Trash2 className="h-4 w-4 shrink-0" />Purge Cloudflare R2 bucket (reset usage to 0 B)</span>
            </h3>
            <p className="text-[12px] text-[#d6a3a3] m-0 mt-0.5">
              After downloading your backup locally, purge all objects in bucket{" "}
              <code className="font-mono text-[#e6edf3]">{overview?.bucket || "bigwarn"}</code> so
              the 10 GB free quota resets back to 0 B for the next collection cycle.
            </p>
          </div>
          {backupVerifiedInfo ? (
            <span className="text-[11.5px] font-mono bg-[#183028] border border-[#4c8dff]/60 text-[#4c8dff] px-2.5 py-1 rounded-full">
              <span className="inline-flex items-center gap-1.5"><CircleCheck className="h-3 w-3 shrink-0" />Local backup downloaded this session</span>
            </span>
          ) : (
            <span className="text-[11.5px] font-mono bg-[#382714] border border-[#facc15]/50 text-[#facc15] px-2.5 py-1 rounded-full">
              <span className="inline-flex items-center gap-1.5"><AlertTriangle className="h-3 w-3 shrink-0" />Download a backup first (or confirm below)</span>
            </span>
          )}
        </div>

        <div className="grid gap-3 md:grid-cols-2 text-[12.5px]">
          <div className="space-y-2">
            {!backupVerifiedInfo && (
              <label className="flex items-start gap-2 cursor-pointer text-[#e6edf3]">
                <input
                  type="checkbox"
                  checked={confirmBackupOverride}
                  onChange={(e) => setConfirmBackupOverride(e.target.checked)}
                  className="mt-1 accent-[#4c8dff]"
                />
                <span>
                  I confirm I already downloaded my Cloudflare R2 data to my local PC.
                </span>
              </label>
            )}

            <label className="flex items-start gap-2 cursor-pointer text-[#e6edf3]">
              <input
                type="checkbox"
                checked={clearLocalToo}
                onChange={(e) => setClearLocalToo(e.target.checked)}
                className="mt-1 accent-[#4c8dff]"
              />
              <span>
                Also clear active server cache &amp; <code className="font-mono">seen_urls</code>{" "}
                (recommended — prevents the backend from immediately re-uploading current cached
                files back to R2 after reset).
              </span>
            </label>
          </div>

          <div className="space-y-2">
            {(overview?.admin_secret_required || adminKey) && (
              <input
                type="password"
                value={adminKey}
                onChange={(e) => setAdminKey(e.target.value)}
                placeholder="Admin Secret Key (BIGWARN_ADMIN_SECRET)"
                className="w-full text-[12.5px] font-mono text-[#e6edf3] bg-[#0d1117] border border-[#f87171]/40 rounded-[7px] px-2.5 py-1.5 focus:outline-none focus:border-[#f87171]"
              />
            )}

            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={resetPhrase}
                onChange={(e) => setResetPhrase(e.target.value)}
                placeholder='Type "RESET 0 GB" to unlock purge'
                className="flex-1 min-w-[180px] text-[12.5px] font-mono text-[#e6edf3] bg-[#0d1117] border border-[#f87171]/40 rounded-[7px] px-2.5 py-1.5 focus:outline-none focus:border-[#f87171]"
              />

              <button
                onClick={() => executePurge("", clearLocalToo)}
                disabled={!canFullReset}
                className="text-[12.5px] font-bold bg-[#dc2626] hover:bg-[#ef4444] disabled:opacity-35 text-white border-0 rounded-[7px] px-4 py-1.5 cursor-pointer"
              >
                {purgingTarget === "__ALL__"
                  ? "Purging R2…"
                  : `Delete all ${overview?.total_objects || 0} objects`}
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
