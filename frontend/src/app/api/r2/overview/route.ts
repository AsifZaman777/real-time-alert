import { NextRequest, NextResponse } from "next/server";
import { fetchFromR2Backend } from "@/lib/proxy-backend";
import {
  getAdminSessionFromRequest,
  unauthorizedAdminResponse,
} from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!getAdminSessionFromRequest(req)) {
    return unauthorizedAdminResponse();
  }
  const res = await fetchFromR2Backend("/api/v1/admin/r2/overview", { timeoutMs: 25000 });
  if (!res) {
    return NextResponse.json(
      {
        configured: false,
        error: "Could not reach BigWarn backend server.",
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
  return NextResponse.json(
    {
      ...res.data,
      backend_origin: res.base,
    },
    { status: res.status }
  );
}
