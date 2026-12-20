import fs from "fs";
import path from "path";

export function hasLocalStreamFiles(): boolean {
  const root = path.resolve(process.cwd(), "..");
  const dir = path.join(root, "backend", "data", "logs");
  if (!fs.existsSync(dir)) return false;
  return fs.readdirSync(dir).some((f) => /^news_stream_\d{4}-\d{2}-\d{2}\.jsonl$/.test(f));
}

export function getRemoteBackendUrl(): string | null {
  const envUrl = (
    process.env.BIGWARN_FEED_URL ||
    process.env.BIGWARN_API_URL ||
    ""
  )
    .trim()
    .replace(/\/+$/, "");

  return envUrl || null;
}

/**
 * Circuit breaker for the remote feed backend.
 *
 * Previously every admin poll waited the full timeout (12 s) whenever the
 * remote backend was slow or unreachable before falling back to local files,
 * which is why freshly signed-in admins saw an empty console for a long time.
 * After a failure we now skip the remote for a short cool-down window and
 * serve local data immediately (when local data exists).
 */
const REMOTE_TIMEOUT_MS = 8000;
const REMOTE_COOLDOWN_MS = 20000;
let remoteDownUntil = 0;

export function isRemoteBackendCoolingDown(): boolean {
  return Date.now() < remoteDownUntil;
}

export async function fetchFromRemoteBackend(
  endpointPath: string,
  opts: { timeoutMs?: number; bypassBreaker?: boolean } = {}
): Promise<any | null> {
  const base = getRemoteBackendUrl();
  if (!base) return null;
  // Only short-circuit when there is a local fallback to serve instead;
  // otherwise (e.g. on Vercel) always try the remote.
  if (!opts.bypassBreaker && isRemoteBackendCoolingDown() && hasLocalStreamFiles()) {
    return null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? REMOTE_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {};
    const token = (process.env.BIGWARN_FEED_TOKEN || "").trim();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await fetch(`${base}${endpointPath}`, {
      cache: "no-store",
      signal: controller.signal,
      headers,
    });
    if (!res.ok) {
      if (res.status >= 500) remoteDownUntil = Date.now() + REMOTE_COOLDOWN_MS;
      return null;
    }
    const json = await res.json();
    remoteDownUntil = 0;
    return json;
  } catch {
    remoteDownUntil = Date.now() + REMOTE_COOLDOWN_MS;
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** True when a remote backend is configured and no local stream files can stand in for it. */
export function remoteIsOnlySource(): boolean {
  return Boolean(getRemoteBackendUrl()) && !hasLocalStreamFiles();
}

export const NO_STORE_HEADERS = { "Cache-Control": "no-store, max-age=0" } as const;

export function resolveR2BackendCandidates(): string[] {
  const candidates: string[] = [];
  const envUrl = (
    process.env.BIGWARN_FEED_URL ||
    process.env.BIGWARN_API_URL ||
    process.env.NEXT_PUBLIC_BIGWARN_API_URL ||
    process.env.BIGWARN_BACKEND_URL ||
    ""
  )
    .trim()
    .replace(/\/+$/, "");
  // If user configured a specific production backend (e.g. Azure VM tunnel), do not fall back to dead Render
  if (envUrl) return [envUrl];
  if (hasLocalStreamFiles() || process.env.NODE_ENV !== "production") {
    candidates.push("http://127.0.0.1:8765");
  }
  candidates.push("https://real-time-alert-wuvs.onrender.com");
  return Array.from(new Set(candidates));
}

function buildBackendAuthHeaders(extra?: HeadersInit): Record<string, string> {
  const headers: Record<string, string> = {};
  if (extra) {
    new Headers(extra).forEach((v, k) => {
      headers[k] = v;
    });
  }
  const token = (process.env.BIGWARN_FEED_TOKEN || "").trim();
  if (token && !headers["Authorization"] && !headers["authorization"]) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  return headers;
}

export async function fetchFromR2Backend(
  endpointPath: string,
  init?: RequestInit & { timeoutMs?: number }
): Promise<{ base: string; status: number; ok: boolean; data: any } | null> {
  const timeoutMs = init?.timeoutMs ?? 25000;
  const candidates = resolveR2BackendCandidates();
  const headers = buildBackendAuthHeaders(init?.headers);
  for (const base of candidates) {
    try {
      const controller = new AbortController();
      const perTimeout = base.includes("127.0.0.1") ? Math.min(timeoutMs, 15000) : timeoutMs;
      const timer = setTimeout(() => controller.abort(), perTimeout);
      const res = await fetch(`${base}${endpointPath}`, {
        ...init,
        headers,
        cache: "no-store",
        signal: controller.signal,
      });
      clearTimeout(timer);
      let data: any = null;
      try {
        data = await res.json();
      } catch {
        data = { error: `HTTP ${res.status}` };
      }
      if (res.status === 404 && candidates.length > 1) continue;
      if (res.status === 404 && data?.error === "HTTP 404") {
        data = {
          error: `Backend (${base}) returned 404 for ${endpointPath} — deploy latest backend/ (e.g. backend/deploy.sh) and restart bigwarn-api.`,
        };
      }
      return { base, status: res.status, ok: res.ok, data };
    } catch {
      continue;
    }
  }
  return null;
}

export async function streamFromR2Backend(
  endpointPath: string,
  timeoutMs = 120000
): Promise<{ base: string; response: Response } | null> {
  const candidates = resolveR2BackendCandidates();
  const headers = buildBackendAuthHeaders();
  for (const base of candidates) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch(`${base}${endpointPath}`, {
        headers,
        cache: "no-store",
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.status === 404 && candidates.length > 1) continue;
      return { base, response: res };
    } catch {
      continue;
    }
  }
  return null;
}
