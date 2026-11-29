import { NextRequest, NextResponse } from "next/server";
import { fetchFromR2Backend, streamFromR2Backend } from "@/lib/proxy-backend";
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
  const key = (searchParams.get("key") || "").trim();
  const mode = (searchParams.get("mode") || "presign").toLowerCase();
  if (!key) {
    return new NextResponse("missing key", { status: 400 });
  }

  // Prefer 307 redirect to presigned R2 CDN URL so multi-MB files bypass Vercel's 4.5 MB body cap
  if (mode !== "stream") {
    const presignRes = await fetchFromR2Backend(
      `/api/v1/admin/r2/presign-batch?prefix=${encodeURIComponent(key)}`,
      { timeoutMs: 15000 }
    );
    const matched = presignRes?.ok
      ? (presignRes.data?.items || []).find((it: any) => it.key === key)
      : null;
    if (matched?.url) {
      return NextResponse.redirect(matched.url, { status: 307 });
    }
  }

  const upstream = await streamFromR2Backend(
    `/api/v1/admin/r2/download-file?key=${encodeURIComponent(key)}`,
    120000
  );
  if (!upstream) {
    return new NextResponse("Backend unreachable", { status: 502 });
  }
  const res = upstream.response;
  const headers = new Headers();
  for (const h of ["content-type", "content-disposition", "content-length"]) {
    const val = res.headers.get(h);
    if (val) headers.set(h, val);
  }
  return new NextResponse(res.body, { status: res.status, headers });
}
