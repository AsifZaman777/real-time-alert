import fs from "fs";
import path from "path";
import { NextRequest, NextResponse } from "next/server";
import { streamFromR2Backend } from "@/lib/proxy-backend";
import {
  getAdminSessionFromRequest,
  unauthorizedAdminResponse,
} from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

const CSV_COLUMNS = [
  "recorded_at",
  "day",
  "hour_dhaka",
  "weekday",
  "area",
  "city",
  "device_id",
  "device_label",
  "lat",
  "lon",
  "speed_kmh",
  "mobility_state",
  "total_crowd_around_me",
  "raw_ble_count",
  "bt_classic_count",
  "wifi_mobile_count",
  "wifi_hotspot_count",
  "wifi_p2p_count",
  "wifi_lan_count",
  "wifi_ap_count",
  "cell_load_percent",
  "cell_rsrp_dbm",
  "cell_rsrq_db",
  "filtered_routers_count",
  "filtered_audio_count",
  "filtered_other_count",
  "static_percent",
  "density_per_100m2",
  "peak_threshold",
  "exceeds_peak",
  "news_corroborated",
  "crowd_pattern",
];

function escapeCsvCell(val: unknown): string {
  const s = val === null || val === undefined ? "" : String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function exportLocalTelemetry(dateParam: string, areaParam: string, fmt: string) {
  const root = path.resolve(process.cwd(), "..");
  const crowdDir = path.join(root, "backend", "data", "crowd");
  const cleanDate =
    dateParam && dateParam.toLowerCase() !== "all" ? dateParam.trim() : "";
  const cleanArea = areaParam.trim().toLowerCase();

  const rows: Record<string, any>[] = [];
  if (fs.existsSync(crowdDir)) {
    const files = fs
      .readdirSync(crowdDir)
      .filter((f) => {
        if (cleanDate) return f === `crowd_telemetry_${cleanDate}.jsonl`;
        return /^crowd_telemetry_\d{4}-\d{2}-\d{2}\.jsonl$/.test(f);
      })
      .sort();
    for (const file of files) {
      try {
        const lines = fs
          .readFileSync(path.join(crowdDir, file), "utf-8")
          .split(/\r?\n/);
        for (const ln of lines) {
          if (!ln.trim()) continue;
          try {
            const obj = JSON.parse(ln);
            if (
              cleanArea &&
              !String(obj.area || "")
                .toLowerCase()
                .includes(cleanArea)
            ) {
              continue;
            }
            rows.push(obj);
          } catch {}
        }
      } catch {}
    }
  }

  const normFmt =
    fmt === "csv" || fmt === "json" || fmt === "jsonl" ? fmt : "jsonl";
  const tagDate = cleanDate || "all-dates";
  const tagArea = cleanArea ? `-${cleanArea.replace(/\s+/g, "_")}` : "";
  const filename = `bigwarn-crowd-primary-${tagDate}${tagArea}.${normFmt}`;

  let bodyStr = "";
  let ctype = "application/x-ndjson; charset=utf-8";
  if (normFmt === "csv") {
    ctype = "text/csv; charset=utf-8";
    const lines = [
      CSV_COLUMNS.join(","),
      ...rows.map((r) => CSV_COLUMNS.map((c) => escapeCsvCell(r[c])).join(",")),
    ];
    bodyStr = lines.join("\n") + "\n";
  } else if (normFmt === "json") {
    ctype = "application/json; charset=utf-8";
    bodyStr = JSON.stringify(
      {
        exported_at: new Date().toISOString(),
        date_filter: cleanDate || "all",
        area_filter: areaParam || "all",
        count: rows.length,
        records: rows,
      },
      null,
      2
    );
  } else {
    bodyStr = rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");
  }

  return new NextResponse(bodyStr, {
    status: 200,
    headers: {
      "Content-Type": ctype,
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

export async function GET(req: NextRequest) {
  if (!getAdminSessionFromRequest(req)) {
    return unauthorizedAdminResponse();
  }
  const { searchParams } = new URL(req.url);
  const dateParam = (searchParams.get("date") || "").trim();
  const areaParam = (searchParams.get("area") || "").trim();
  const fmt = (searchParams.get("format") || "jsonl").trim().toLowerCase();

  const qs = new URLSearchParams();
  if (dateParam) qs.set("date", dateParam);
  if (areaParam) qs.set("area", areaParam);
  if (fmt) qs.set("format", fmt);

  const upstream = await streamFromR2Backend(
    `/api/v1/crowd/export?${qs.toString()}`,
    60000
  );
  if (upstream && upstream.response.ok) {
    const headers = new Headers();
    for (const h of ["content-type", "content-disposition", "content-length"]) {
      const val = upstream.response.headers.get(h);
      if (val) headers.set(h, val);
    }
    return new NextResponse(upstream.response.body, {
      status: upstream.response.status,
      headers,
    });
  }

  return exportLocalTelemetry(dateParam, areaParam, fmt);
}
