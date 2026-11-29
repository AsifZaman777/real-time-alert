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
    process.env.BIGWARN_API_URL ||
    process.env.NEXT_PUBLIC_BIGWARN_API_URL ||
    ""
  )
    .trim()
    .replace(/\/+$/, "");

  if (envUrl) return envUrl;
  // On Vercel or serverless without local log files, default to Render public stream
  if (!hasLocalStreamFiles()) {
    return "https://real-time-alert-wuvs.onrender.com";
  }
  return null;
}

export async function fetchFromRemoteBackend(endpointPath: string): Promise<any | null> {
  const base = getRemoteBackendUrl();
  if (!base) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const res = await fetch(`${base}${endpointPath}`, {
      cache: "no-store",
      signal: controller.signal,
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
    process.env.BIGWARN_API_URL ||
    process.env.NEXT_PUBLIC_BIGWARN_API_URL ||
    process.env.BIGWARN_BACKEND_URL ||
    ""
  )
    .trim()
    .replace(/\/+$/, "");
  if (envUrl) candidates.push(envUrl);
  if (hasLocalStreamFiles() || process.env.NODE_ENV !== "production") {
    candidates.push("http://127.0.0.1:8765");
  }
  candidates.push("https://real-time-alert-wuvs.onrender.com");
  return Array.from(new Set(candidates));
}

export async function fetchFromR2Backend(
  endpointPath: string,
  init?: RequestInit & { timeoutMs?: number }
): Promise<{ base: string; status: number; ok: boolean; data: any } | null> {
  const timeoutMs = init?.timeoutMs ?? 25000;
  const candidates = resolveR2BackendCandidates();
  for (const base of candidates) {
    try {
      const controller = new AbortController();
      const perTimeout = base.includes("127.0.0.1") ? Math.min(timeoutMs, 15000) : timeoutMs;
      const timer = setTimeout(() => controller.abort(), perTimeout);
      const res = await fetch(`${base}${endpointPath}`, {
        ...init,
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
      // If local backend gave a route 404 (stale server), keep trying next candidate only on connection fail or 404
      if (res.status === 404 && candidates.length > 1) continue;
      return { base, status: res.status, ok: res.ok, data };
    } catch {
      continue;
    }
  }
  return null;
}
