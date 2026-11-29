import { NextRequest, NextResponse } from "next/server";
import { fetchFromR2Backend } from "@/lib/proxy-backend";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let bodyText = "{}";
  try {
    bodyText = await req.text();
  } catch {
    bodyText = "{}";
  }

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const adminKey = req.headers.get("x-admin-key");
  if (adminKey) headers["X-Admin-Key"] = adminKey;

  const res = await fetchFromR2Backend("/api/v1/admin/r2/purge", {
    method: "POST",
    headers,
    body: bodyText,
    timeoutMs: 45000,
  });

  if (!res) {
    return NextResponse.json(
      { error: "Could not reach BigWarn backend server to purge R2 storage." },
      { status: 502 }
    );
  }
  return NextResponse.json(res.data, { status: res.status });
}
