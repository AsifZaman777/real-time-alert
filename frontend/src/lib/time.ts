/**
 * Time helpers pinned to Asia/Dhaka (UTC+06:00, no DST) so every timestamp,
 * hour bucket and chart axis in the admin console agrees regardless of the
 * viewer's browser timezone.
 */
export const DHAKA_OFFSET_MS = 6 * 3600 * 1000;
export const DHAKA_TZ = "Asia/Dhaka";

export function parseTs(ts?: string | null): number | null {
  if (!ts) return null;
  const t = Date.parse(ts);
  return Number.isNaN(t) ? null : t;
}

/** YYYY-MM-DD of an epoch-ms instant, in Dhaka time. */
export function dhakaDate(ms: number): string {
  return new Date(ms + DHAKA_OFFSET_MS).toISOString().slice(0, 10);
}

/** 0-23 hour of an epoch-ms instant, in Dhaka time. */
export function dhakaHour(ms: number): number {
  return new Date(ms + DHAKA_OFFSET_MS).getUTCHours();
}

export function todayDhakaClient(): string {
  return dhakaDate(Date.now());
}

/** "HH:MM" in Dhaka time, prefixed with "MM-DD " when not on `refDay`. */
export function fmtDhaka(ts?: string | null, refDay?: string): string {
  const ms = parseTs(ts);
  if (ms === null) return "—";
  const iso = new Date(ms + DHAKA_OFFSET_MS).toISOString();
  const day = iso.slice(0, 10);
  const hm = iso.slice(11, 16);
  return refDay && day === refDay ? hm : `${day.slice(5)} ${hm}`;
}

/** "HH:MM:SS" Dhaka clock for an epoch-ms instant. */
export function fmtClock(ms: number): string {
  return new Date(ms + DHAKA_OFFSET_MS).toISOString().slice(11, 19);
}

export function fmtRelative(ms: number | null, now: number = Date.now()): string {
  if (ms === null) return "never";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return `${h}h ago`;
}

export function fmtDuration(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return "—";
  const m = Math.round(minutes);
  if (Math.abs(m) < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const r = Math.abs(m % 60);
  return r ? `${h}h ${r}m` : `${h}h`;
}
