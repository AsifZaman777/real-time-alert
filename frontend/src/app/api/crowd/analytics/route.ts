import fs from "fs";
import path from "path";
import { NextRequest, NextResponse } from "next/server";
import { fetchFromR2Backend } from "@/lib/proxy-backend";
import {
  getAdminSessionFromRequest,
  unauthorizedAdminResponse,
} from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

function getCrowdDirs() {
  const root = path.resolve(process.cwd(), "..");
  return {
    crowdDir: path.join(root, "backend", "data", "crowd"),
    profilesPath: path.join(
      root,
      "backend",
      "lakehouse",
      "storage",
      "gold",
      "crowd_area_profiles.json"
    ),
  };
}

function histogramPercentile(
  hist: Record<string, number> | undefined,
  total: number,
  q: number
): number {
  if (!hist || total <= 0) return 0;
  const target = Math.max(1, Math.ceil(q * total));
  const entries = Object.entries(hist)
    .map(([k, v]) => [Number(k), Number(v)] as const)
    .filter(([k, v]) => Number.isFinite(k) && v > 0)
    .sort((a, b) => a[0] - b[0]);
  let cum = 0;
  for (const [bucket, freq] of entries) {
    cum += freq;
    if (cum >= target) return bucket;
  }
  return entries.length ? entries[entries.length - 1][0] : 0;
}

function buildLocalCrowdAnalytics() {
  const { crowdDir, profilesPath } = getCrowdDirs();
  const storageFiles: Array<{
    filename: string;
    date: string;
    records: number;
    bytes: number;
    r2_key: string;
  }> = [];

  if (fs.existsSync(crowdDir)) {
    const names = fs
      .readdirSync(crowdDir)
      .filter((f) => /^crowd_telemetry_\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
      .sort()
      .reverse();
    for (const name of names) {
      try {
        const fp = path.join(crowdDir, name);
        const st = fs.statSync(fp);
        const txt = fs.readFileSync(fp, "utf-8");
        const recCount = txt
          .split(/\r?\n/)
          .filter((l) => l.trim().length > 0).length;
        const date = name
          .replace("crowd_telemetry_", "")
          .replace(".jsonl", "");
        storageFiles.push({
          filename: name,
          date,
          records: recCount,
          bytes: st.size,
          r2_key: `crowd/raw/${name}`,
        });
      } catch {}
    }
  }

  let rawAreas: Record<string, any> = {};
  if (fs.existsSync(profilesPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(profilesPath, "utf-8"));
      rawAreas =
        parsed && typeof parsed === "object" && parsed.areas
          ? parsed.areas
          : parsed || {};
    } catch {}
  }

  const scored = Object.values(rawAreas).map((prof: any) => {
    const n = Math.max(1, Number(prof.sample_count || 0));
    const peakThreshold = Math.max(1, Number(prof.peak_threshold || 25));
    const avgCrowd = Number(
      (Number(prof.sum_total_crowd || 0) / n).toFixed(1)
    );
    const avgBle = Number((Number(prof.sum_ble || 0) / n).toFixed(1));
    const avgWifiMob = Number(
      (Number(prof.sum_wifi_mob || 0) / n).toFixed(1)
    );
    const avgCell = Number((Number(prof.sum_cell_load || 0) / n).toFixed(1));
    const avgSpeed = Number(
      (Number(prof.sum_speed_kmh || 0) / n).toFixed(1)
    );
    const avgStaticPct = Number(
      (Number(prof.sum_static_pct || 0) / n).toFixed(1)
    );
    const avgRouters = Number(
      (Number(prof.sum_filtered_routers || 0) / n).toFixed(1)
    );
    const avgAudio = Number(
      (Number(prof.sum_filtered_audio || 0) / n).toFixed(1)
    );
    const avgOther = Number(
      (Number(prof.sum_filtered_other || 0) / n).toFixed(1)
    );
    const avgFiltered = Number((avgRouters + avgAudio + avgOther).toFixed(1));
    const p50 = histogramPercentile(
      prof.crowd_histogram,
      Number(prof.sample_count || 0),
      0.5
    );
    const p90 = histogramPercentile(
      prof.crowd_histogram,
      Number(prof.sample_count || 0),
      0.9
    );
    const exceedsCount = Number(prof.exceeds_peak_count || 0);
    const staticExceedsCount = Number(prof.static_exceeds_count || 0);
    const uncorrCount = Number(prof.uncorroborated_peak_count || 0);
    const corrCount = Number(prof.corroborated_peak_count || 0);
    const exceedsRate = exceedsCount / n;
    const staticExceedsRate = staticExceedsCount / n;
    const uncorrRatio = exceedsCount > 0 ? uncorrCount / exceedsCount : 0;

    const noiseRatio = avgFiltered / Math.max(1, avgCrowd);
    const noiseComp = Math.min(
      30,
      (avgFiltered / 25) * 18 + Math.min(12, noiseRatio * 6)
    );
    const staticComp = Math.min(
      30,
      staticExceedsRate * 40 + (avgStaticPct / 100) * (exceedsRate * 15)
    );
    const uncorrComp = Math.min(
      25,
      (uncorrCount / n) * 35 + (exceedsCount >= 2 ? uncorrRatio * 15 : 0)
    );
    const satComp = Math.min(
      15,
      Math.max(0, p90 / peakThreshold - 0.7) * 25
    );
    const conf = Math.min(1, (Number(prof.sample_count || 0) + 1) / 4);
    const riskScore = Math.round(
      Math.max(0, Math.min(100, (noiseComp + staticComp + uncorrComp + satComp) * conf))
    );
    const riskTier =
      riskScore >= 60 ? "HIGH" : riskScore >= 32 ? "MODERATE" : "LOW";

    const reasons: string[] = [];
    if (p90 >= Math.floor(peakThreshold * 0.85)) {
      reasons.push(
        `Routine P90 baseline (${p90} devices) approaches/exceeds default threshold (${peakThreshold})`
      );
    }
    if (staticExceedsRate >= 0.3) {
      reasons.push(
        `Chronic static dwell (${Math.round(staticExceedsRate * 100)}% of scans stay static above peak)`
      );
    }
    if (uncorrCount >= 2 && uncorrRatio >= 0.6) {
      reasons.push(
        `Uncorroborated peak spikes (${uncorrCount}/${exceedsCount} peaks occurred with no active news alert)`
      );
    }
    if (avgFiltered >= 10 || noiseRatio >= 1.25) {
      reasons.push(
        `Heavy ambient router/audio clutter (~${avgFiltered.toFixed(1)} filtered devices per scan)`
      );
    }
    if (!reasons.length) {
      reasons.push("Normal transient traffic pattern within baseline bounds");
    }

    const hourlyRaw = prof.hourly_stats || {};
    const hourlyProfile: any[] = [];
    let peakHour: number | null = null;
    let bestAvg = -1;
    for (let h = 0; h < 24; h++) {
      const k = String(h).padStart(2, "0");
      const slot = hourlyRaw[k];
      if (!slot || Number(slot.count || 0) <= 0) continue;
      const hc = Number(slot.count);
      const hAvg = Number((Number(slot.sum_crowd || 0) / hc).toFixed(1));
      hourlyProfile.push({
        hour: h,
        label: `${k}:00`,
        samples: hc,
        avg_devices: hAvg,
        max_devices: Number(slot.max_crowd || 0),
        avg_cell_load: Number((Number(slot.sum_cell_load || 0) / hc).toFixed(1)),
        static_pct: Number(((Number(slot.static_count || 0) / hc) * 100).toFixed(1)),
        exceeds_count: Number(slot.exceeds_count || 0),
      });
      if (hAvg > bestAvg) {
        bestAvg = hAvg;
        peakHour = h;
      }
    }

    const suggestedThreshold = Math.min(
      200,
      Math.max(
        peakThreshold,
        riskScore >= 32 ? Math.ceil(Math.max(p90 * 1.25, avgCrowd + 12)) : peakThreshold
      )
    );

    return {
      area: prof.area,
      city: prof.city,
      sample_count: Number(prof.sample_count || 0),
      unique_scanners_count: Array.isArray(prof.unique_scanners)
        ? prof.unique_scanners.length
        : 0,
      first_seen_iso: prof.first_seen_iso,
      last_seen_iso: prof.last_seen_iso,
      peak_threshold: peakThreshold,
      suggested_adaptive_threshold: suggestedThreshold,
      avg_devices: avgCrowd,
      p50_devices: p50,
      p90_devices: p90,
      max_devices: Number(prof.max_crowd || 0),
      avg_ble_peers: avgBle,
      avg_wifi_mobile: avgWifiMob,
      avg_cell_load_percent: avgCell,
      avg_speed_kmh: avgSpeed,
      avg_static_percent: avgStaticPct,
      avg_filtered_routers: avgRouters,
      avg_filtered_audio: avgAudio,
      avg_filtered_other: avgOther,
      avg_filtered_devices: avgFiltered,
      exceeds_peak_count: exceedsCount,
      exceeds_peak_percent: Number((exceedsRate * 100).toFixed(1)),
      uncorroborated_peak_count: uncorrCount,
      corroborated_peak_count: corrCount,
      false_alert_risk_score: riskScore,
      false_alert_risk_tier: riskTier,
      false_alert_reasons: reasons,
      peak_hour_dhaka: peakHour,
      hourly_profile: hourlyProfile,
    };
  });

  const busiest = [...scored].sort(
    (a, b) =>
      b.avg_devices - a.avg_devices ||
      b.p90_devices - a.p90_devices ||
      b.max_devices - a.max_devices
  );
  const falseCandidates = [...scored].sort(
    (a, b) =>
      b.false_alert_risk_score - a.false_alert_risk_score ||
      b.uncorroborated_peak_count - a.uncorroborated_peak_count ||
      b.avg_filtered_devices - a.avg_filtered_devices
  );

  return {
    status: "ok",
    source: "local_disk",
    updated_at: new Date().toISOString(),
    summary: {
      tracked_areas_count: scored.length,
      total_primary_pings: scored.reduce((s, x) => s + x.sample_count, 0),
      busiest_area: busiest[0]?.area ?? null,
      busiest_area_avg_devices: busiest[0]?.avg_devices ?? 0,
      high_false_alert_areas_count: scored.filter(
        (x) => x.false_alert_risk_tier === "HIGH"
      ).length,
      moderate_false_alert_areas_count: scored.filter(
        (x) => x.false_alert_risk_tier === "MODERATE"
      ).length,
      primary_files_count: storageFiles.length,
      primary_bytes_total: storageFiles.reduce((s, f) => s + f.bytes, 0),
      telemetry_dates: storageFiles.map((f) => f.date),
    },
    busiest_areas: busiest,
    false_alert_candidates: falseCandidates,
    areas: busiest,
    storage_files: storageFiles,
  };
}

export async function GET(req: NextRequest) {
  if (!getAdminSessionFromRequest(req)) {
    return unauthorizedAdminResponse();
  }
  const res = await fetchFromR2Backend("/api/v1/crowd/analytics", {
    timeoutMs: 15000,
  });
  if (res?.ok && res.data && res.data.status === "ok") {
    return NextResponse.json({
      ...res.data,
      backend_origin: res.base,
    });
  }
  return NextResponse.json(buildLocalCrowdAnalytics());
}
