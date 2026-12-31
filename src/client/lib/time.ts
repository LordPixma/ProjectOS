import type { TimeEntry } from "../../shared/types";

export const entrySeconds = (e: TimeEntry, now = Date.now()) => e.seconds ?? Math.max(0, Math.round((now - e.started_at) / 1000));

/** 5400 → "1h 30m" */
export function fmtHours(seconds: number) {
  if (seconds > 0 && seconds < 60) return "<1m";
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m}m`;
  return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`;
}

/** "1:30", "1.5", "1h 30m", "90m" → seconds. A bare number means hours. */
export function parseHours(s: string): number | null {
  const t = s.trim().toLowerCase().replace(",", ".");
  let m = /^(\d+):([0-5]?\d)$/.exec(t);
  if (m) return +m[1] * 3600 + +m[2] * 60;
  m = /^(\d+(?:\.\d+)?)\s*(?:h|hrs?|hours?)?$/.exec(t);
  if (m) return Math.round(+m[1] * 3600);
  m = /^(?:(\d+(?:\.\d+)?)\s*(?:h|hrs?|hours?))?\s*(\d+)\s*(?:m|mins?|minutes?)$/.exec(t);
  if (m) return Math.round(+(m[1] ?? 0) * 3600) + +m[2] * 60;
  return null;
}
