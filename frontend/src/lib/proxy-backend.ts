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

export async function fetchFromRemoteBackend(endpointPath: string): Promise<any | null> {
  const base = getRemoteBackendUrl();
  if (!base) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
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
    clearTimeout(timer);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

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
