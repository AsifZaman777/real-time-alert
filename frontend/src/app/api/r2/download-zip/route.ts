import { NextRequest, NextResponse } from "next/server";
import { streamFromR2Backend } from "@/lib/proxy-backend";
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

  const upstream = await streamFromR2Backend(`/api/v1/admin/r2/download-zip${q}`, 120000);
  if (!upstream) {
    return NextResponse.json({ error: "Backend unreachable" }, { status: 502 });
  }
  const res = upstream.response;
  const headers = new Headers();
  for (const h of ["content-type", "content-disposition", "content-length", "x-r2-file-count"]) {
    const val = res.headers.get(h);
    if (val) headers.set(h, val);
  }
  return new NextResponse(res.body, { status: res.status, headers });
}
