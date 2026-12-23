import { clsx, type ClassValue } from "clsx";
export const cn = (...c: ClassValue[]) => clsx(c);

export function timeAgo(t: number) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)}d`;
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

export function fmtDate(iso: string | undefined | null, opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) {
  if (!iso) return "";
  const d = new Date(iso + (iso.length === 10 ? "T00:00:00" : ""));
  return d.toLocaleDateString(undefined, { ...opts, year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

/** Compact range: "Jan 8 – 15", "Jan 28 – Feb 3", "Dec 28 – Jan 9 ’27"; a year only when it isn't this year. */
export function fmtRange(from: string, to: string) {
  if (!to || from === to) return fmtDate(from);
  const a = new Date(from + "T00:00:00"), b = new Date(to + "T00:00:00");
  const now = new Date().getFullYear();
  const m = (d: Date) => d.toLocaleDateString(undefined, { month: "short" });
  const yr = (d: Date) => (d.getFullYear() === now ? "" : ` ’${String(d.getFullYear()).slice(2)}`);
  if (a.getFullYear() === b.getFullYear()) {
    const head = `${m(a)} ${a.getDate()}`;
    return `${head} – ${a.getMonth() === b.getMonth() ? "" : m(b) + " "}${b.getDate()}${yr(b)}`;
  }
  return `${m(a)} ${a.getDate()}${yr(a)} – ${m(b)} ${b.getDate()}${yr(b)}`;
}

export const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export const toISO = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

/** Fractional index between two neighbours. */
export function between(a: number | undefined, b: number | undefined) {
  if (a === undefined && b === undefined) return 1024;
  if (a === undefined) return b! - 1024;
  if (b === undefined) return a + 1024;
  return (a + b) / 2;
}

export function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join("") || "?";
}

/** Readable text colour on a coloured background. */
export function textOn(hex: string) {
  const h = hex.replace("#", "");
  if (h.length < 6) return "#fff";
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 165 ? "#323338" : "#ffffff";
}

export function useLocal<T>(key: string, init: T): [T, (v: T) => void] {
  // tiny non-reactive helper used inside components with useState
  let v = init;
  try {
    const raw = localStorage.getItem(key);
    if (raw) v = JSON.parse(raw) as T;
  } catch {
    /* ignore */
  }
  return [v, (nv: T) => localStorage.setItem(key, JSON.stringify(nv))];
}

export function downloadText(name: string, text: string, type = "text/plain") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
