import { NextRequest, NextResponse } from "next/server";
import { readDebugLogs, todayDhaka } from "@/lib/server-stream";
import {
  fetchFromRemoteBackend,
  NO_STORE_HEADERS,
  remoteIsOnlySource,
} from "@/lib/proxy-backend";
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
  const date = searchParams.get("date") || searchParams.get("day") || todayDhaka();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return new NextResponse("bad date", { status: 400 });
  }
  const remote = await fetchFromRemoteBackend(`/api/v1/debug?date=${date}`);
  if (remote) return NextResponse.json(remote, { headers: NO_STORE_HEADERS });
  if (remoteIsOnlySource()) {
    return NextResponse.json(
      { error: "feed_backend_unreachable" },
      { status: 502, headers: NO_STORE_HEADERS }
    );
  }
  return NextResponse.json(readDebugLogs(date), { headers: NO_STORE_HEADERS });
}
