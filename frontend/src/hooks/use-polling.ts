"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface PollingOptions {
  /** Poll interval while enabled. */
  intervalMs: number;
  /** When false, no requests are made (data is kept). */
  enabled?: boolean;
  onUnauthorized?: () => void;
  timeoutMs?: number;
}

export interface PollingState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  lastSyncAt: number | null;
  refresh: () => void;
}

/**
 * Generic JSON poller: one request in flight, stale responses dropped when the
 * URL changes, previous data kept on errors, immediate refresh on tab focus.
 */
export function usePolling<T>(url: string | null, opts: PollingOptions): PollingState<T> {
  const { intervalMs, enabled = true, timeoutMs = 25000 } = opts;
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);

  const genRef = useRef(0);
  const inFlight = useRef(false);
  const onUnauthRef = useRef(opts.onUnauthorized);
  onUnauthRef.current = opts.onUnauthorized;

  const run = useCallback(async () => {
    if (!url || inFlight.current) return;
    const gen = genRef.current;
    inFlight.current = true;
    setLoading(true);
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { cache: "no-store", signal: controller.signal });
      if (gen !== genRef.current) return;
      if (res.status === 401) {
        onUnauthRef.current?.();
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as T;
      if (gen !== genRef.current) return;
      setData(json);
      setError(null);
      setLastSyncAt(Date.now());
    } catch (e) {
      if (gen !== genRef.current) return;
      setError((e as Error)?.name === "AbortError" ? "Request timed out" : (e as Error)?.message || "Network error");
    } finally {
      clearTimeout(t);
      inFlight.current = false;
      if (gen === genRef.current) setLoading(false);
    }
  }, [url, timeoutMs]);

  // New URL: drop old data and fetch right away.
  useEffect(() => {
    genRef.current += 1;
    inFlight.current = false;
    setData(null);
    setError(null);
    setLastSyncAt(null);
  }, [url]);

  useEffect(() => {
    if (!enabled || !url) return;
    void run();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void run();
    }, intervalMs);
    const onVis = () => {
      if (document.visibilityState === "visible") void run();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [enabled, url, intervalMs, run]);

  return { data, loading, error, lastSyncAt, refresh: run };
}
