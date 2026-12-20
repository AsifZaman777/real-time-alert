import { NextRequest, NextResponse } from "next/server";
import { readDayItems, todayDhaka } from "@/lib/server-stream";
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
  const after = Math.max(0, parseInt(searchParams.get("after") || "0", 10) || 0);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return new NextResponse("bad date", { status: 400 });
  }
  const remote = await fetchFromRemoteBackend(`/api/v1/items?date=${date}&after=${after}`);
  if (remote) {
    return NextResponse.json(
      { ...remote, source: "remote", served_at: new Date().toISOString() },
      { headers: NO_STORE_HEADERS }
    );
  }
  if (remoteIsOnlySource()) {
    // Never answer with an empty list when the feed is merely unreachable:
    // the client would wipe the articles it is already showing.
    return NextResponse.json(
      { error: "feed_backend_unreachable" },
      { status: 502, headers: NO_STORE_HEADERS }
    );
  }
  return NextResponse.json(
    { ...readDayItems(date, after), source: "local", served_at: new Date().toISOString() },
    { headers: NO_STORE_HEADERS }
  );
}
