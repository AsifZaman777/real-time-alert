"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { NewsArticle } from "@/types/news";

export type LinkStatus = "connecting" | "live" | "degraded" | "offline" | "paused";

export interface LiveStreamState {
  items: NewsArticle[];
  /** Line cursor on the server-side JSONL for `day`. */
  total: number;
  status: LinkStatus;
  initialLoaded: boolean;
  lastSyncAt: number | null;
  latencyMs: number | null;
  error: string | null;
  /** Articles that arrived through incremental polling since the page opened. */
  arrivedThisSession: number;
  refresh: () => void;
}

interface Options {
  day: string;
  paused: boolean;
  intervalMs?: number;
  hiddenIntervalMs?: number;
  onUnauthorized?: () => void;
}

const MAX_BACKOFF_MS = 30000;
const REQUEST_TIMEOUT_MS = 20000;

/**
 * Real-time article feed for one Dhaka day.
 *
 * - First request starts immediately on mount (no waiting for /api/days).
 * - Subsequent polls only ask for lines after the cursor (`?after=total`), so
 *   each tick transfers just the new articles instead of the whole day.
 * - One request in flight at a time; responses for a previous day or an
 *   aborted request are discarded so stale data can never overwrite fresh data.
 * - Exponential backoff on errors, slower cadence in hidden tabs, and an
 *   immediate catch-up when the tab becomes visible again.
 */
export function useLiveStream({
  day,
  paused,
  intervalMs = 4000,
  hiddenIntervalMs = 20000,
  onUnauthorized,
}: Options): LiveStreamState {
  const [items, setItems] = useState<NewsArticle[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<LinkStatus>("connecting");
  const [initialLoaded, setInitialLoaded] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [arrivedThisSession, setArrived] = useState(0);

  const cursorRef = useRef(0);
  const genRef = useRef(0);
  const inFlightRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const failuresRef = useRef(0);
  const pausedRef = useRef(paused);
  const onUnauthRef = useRef(onUnauthorized);
  onUnauthRef.current = onUnauthorized;
  pausedRef.current = paused;

  const clearTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const tickRef = useRef<() => Promise<void>>(async () => {});

  const schedule = useCallback(() => {
    clearTimer();
    if (pausedRef.current) return;
    const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
    const base = hidden ? hiddenIntervalMs : intervalMs;
    const delay =
      failuresRef.current > 0
        ? Math.min(MAX_BACKOFF_MS, base * 2 ** Math.min(failuresRef.current, 4))
        : base;
    timerRef.current = setTimeout(() => void tickRef.current(), delay);
  }, [intervalMs, hiddenIntervalMs]);

  tickRef.current = async () => {
    if (!day || inFlightRef.current) return;
    const gen = genRef.current;
    const after = cursorRef.current;
    const controller = new AbortController();
    inFlightRef.current = controller;
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const started = performance.now();
    try {
      const res = await fetch(`/api/items?date=${day}&after=${after}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (gen !== genRef.current) return;
      if (res.status === 401) {
        onUnauthRef.current?.();
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { total?: number; items?: NewsArticle[] };
      if (gen !== genRef.current) return;

      const serverTotal = typeof data.total === "number" ? data.total : after;
      const incoming = Array.isArray(data.items) ? data.items : [];

      if (serverTotal < after) {
        // Source file was rotated/truncated: resync from scratch.
        cursorRef.current = 0;
        setItems([]);
        setTotal(0);
        failuresRef.current = 0;
        inFlightRef.current = null;
        clearTimeout(timeout);
        void tickRef.current();
        return;
      }

      const now = Date.now();
      const isInitial = after === 0;
      const stamped = incoming.map((it, i) => ({
        ...it,
        _seq: typeof it._seq === "number" ? it._seq : after + i + 1,
        _received_at: isInitial ? undefined : now,
      }));

      cursorRef.current = Math.max(after, serverTotal);
      setTotal(cursorRef.current);
      if (isInitial) {
        setItems(stamped);
        setInitialLoaded(true);
      } else if (stamped.length) {
        setItems((prev) => prev.concat(stamped));
        setArrived((n) => n + stamped.length);
      }
      failuresRef.current = 0;
      setLatencyMs(Math.round(performance.now() - started));
      setLastSyncAt(now);
      setError(null);
      setStatus(pausedRef.current ? "paused" : "live");
    } catch (e) {
      if (gen !== genRef.current) return;
      failuresRef.current += 1;
      const aborted = (e as Error)?.name === "AbortError";
      setError(aborted ? "Request timed out" : (e as Error)?.message || "Network error");
      setStatus(failuresRef.current >= 3 ? "offline" : "degraded");
      if (cursorRef.current === 0) setInitialLoaded((v) => v || failuresRef.current >= 2);
    } finally {
      clearTimeout(timeout);
      if (inFlightRef.current === controller) inFlightRef.current = null;
      if (gen === genRef.current) schedule();
    }
  };

  // Reset + immediate load whenever the day changes.
  useEffect(() => {
    if (!day) return;
    genRef.current += 1;
    inFlightRef.current?.abort();
    inFlightRef.current = null;
    clearTimer();
    cursorRef.current = 0;
    failuresRef.current = 0;
    setItems([]);
    setTotal(0);
    setInitialLoaded(false);
    setArrived(0);
    setError(null);
    setStatus("connecting");
    void tickRef.current();
    return () => {
      genRef.current += 1;
      inFlightRef.current?.abort();
      inFlightRef.current = null;
      clearTimer();
    };
  }, [day]);

  // Pause / resume.
  useEffect(() => {
    if (paused) {
      clearTimer();
      setStatus((s) => (s === "connecting" ? s : "paused"));
    } else if (day && cursorRef.current > 0) {
      setStatus((s) => (s === "paused" ? "live" : s));
      void tickRef.current();
    }
  }, [paused, day]);

  // Catch up immediately when the tab regains focus.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "visible" && !pausedRef.current) {
        clearTimer();
        void tickRef.current();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("online", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("online", onVis);
    };
  }, []);

  const refresh = useCallback(() => {
    clearTimer();
    void tickRef.current();
  }, []);

  return {
    items,
    total,
    status,
    initialLoaded,
    lastSyncAt,
    latencyMs,
    error,
    arrivedThisSession,
    refresh,
  };
}
