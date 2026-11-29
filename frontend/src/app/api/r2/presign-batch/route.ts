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
  const { searchParams } = new URL(req.url);
  const prefix = searchParams.get("prefix") || "";
  const q = prefix ? `?prefix=${encodeURIComponent(prefix)}` : "";
  const res = await fetchFromR2Backend(`/api/v1/admin/r2/presign-batch${q}`, { timeoutMs: 25000 });
  if (!res) {
    return NextResponse.json({ error: "Backend unreachable" }, { status: 502 });
  }
  return NextResponse.json(res.data, { status: res.status });
}
