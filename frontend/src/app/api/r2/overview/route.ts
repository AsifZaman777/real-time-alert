import { NextResponse } from "next/server";
import { fetchFromR2Backend } from "@/lib/proxy-backend";

export const dynamic = "force-dynamic";

export async function GET() {
  const res = await fetchFromR2Backend("/api/v1/admin/r2/overview", { timeoutMs: 25000 });
  if (!res) {
    return NextResponse.json(
      {
        configured: false,
        error: "Could not reach BigWarn backend server (local :8765 or Render).",
        quota_bytes: 10 * 1024 * 1024 * 1024,
        used_bytes: 0,
        remaining_bytes: 10 * 1024 * 1024 * 1024,
        used_percent: 0,
        total_objects: 0,
        folders: [],
        by_format: [],
        by_date: [],
      },
      { status: 502 }
    );
  }
  const directApiBase = res.base.includes("127.0.0.1") ? "/backend-api" : `${res.base}/api`;
  return NextResponse.json(
    {
      ...res.data,
      backend_origin: res.base,
      direct_api_base: directApiBase,
    },
    { status: res.status }
  );
}
