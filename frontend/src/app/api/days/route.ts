import { NextRequest, NextResponse } from "next/server";
import { listAvailableDays } from "@/lib/server-stream";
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
  const remote = await fetchFromRemoteBackend("/api/v1/days");
  if (remote) return NextResponse.json(remote, { headers: NO_STORE_HEADERS });
  if (remoteIsOnlySource()) {
    return NextResponse.json(
      { error: "feed_backend_unreachable" },
      { status: 502, headers: NO_STORE_HEADERS }
    );
  }
  return NextResponse.json(listAvailableDays(), { headers: NO_STORE_HEADERS });
}
