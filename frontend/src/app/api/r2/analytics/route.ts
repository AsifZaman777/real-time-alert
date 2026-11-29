import { NextResponse } from "next/server";
import { fetchFromR2Backend } from "@/lib/proxy-backend";

export const dynamic = "force-dynamic";

export async function GET() {
  const res = await fetchFromR2Backend("/api/v1/admin/r2/analytics", { timeoutMs: 30000 });
  if (!res) {
    return NextResponse.json(
      { error: "Could not reach BigWarn backend server to compute R2 analytics." },
      { status: 502 }
    );
  }
  return NextResponse.json(res.data, { status: res.status });
}
