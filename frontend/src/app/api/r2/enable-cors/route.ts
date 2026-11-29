import { NextRequest, NextResponse } from "next/server";
import { fetchFromR2Backend } from "@/lib/proxy-backend";
import {
  getAdminSessionFromRequest,
  unauthorizedAdminResponse,
} from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!getAdminSessionFromRequest(req)) {
    return unauthorizedAdminResponse();
  }
  const res = await fetchFromR2Backend("/api/v1/admin/r2/enable-cors", {
    method: "POST",
    timeoutMs: 20000,
  });
  if (!res) {
    return NextResponse.json({ error: "Backend unreachable" }, { status: 502 });
  }
  return NextResponse.json(res.data, { status: res.status });
}
