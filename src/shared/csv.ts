// Reading CSV files: rows, column types and dates. Shared by the import screen (preview) and the Worker (import).
import type { ColumnType } from "./types";

export const MAX_ROWS = 5000;

/** Comma, semicolon or tab, whichever the first line uses most. */
function delimiter(text: string) {
  const line = text.slice(0, text.search(/[\r\n]/) + 1 || undefined).replace(/"[^"]*"/g, "");
  return [",", ";", "\t"].map((d) => [d, line.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
}

export function parseCSV(text: string, max = Infinity): string[][] {
  text = text.replace(/^\uFEFF/, "");
  const sep = delimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  const end = () => {
    row.push(cell);
    cell = "";
    if (row.some((x) => x !== "")) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length && rows.length < max; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") q = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      end();
    } else cell += ch;
  }
  if (rows.length < max) end();
  return rows;
}

// ---- Dates ----

export type DateOrder = "dmy" | "mdy";
const NUMERIC = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})\b/;

const iso = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return y > 1000 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
};

/** 2026-03-04, 4/3/2026 (by `order`), 4 March 2026, Mar 4 2026 → 2026-03-04 */
export function parseDate(raw: string, order: DateOrder = "dmy"): string | null {
  const s = raw.trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(s);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = NUMERIC.exec(s);
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    const [d, mo] = order === "dmy" ? [+m[1], +m[2]] : [+m[2], +m[1]];
    return iso(y, mo, d) ?? iso(y, d, mo); // a date that only works the other way round
  }
  if (!/\d/.test(s) || !/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(s) || !/\d{4}/.test(s)) return null;
  const t = new Date(s.replace(/(\d)(st|nd|rd|th)\b/gi, "$1"));
  return isNaN(t.getTime()) ? null : iso(t.getFullYear(), t.getMonth() + 1, t.getDate());
}

/** Which way round 4/3/2026 is, going by the values: null when every one of them could be either. */
export function dateOrder(values: string[]): DateOrder | null | undefined {
  let numeric = false;
  for (const v of values) {
    const m = NUMERIC.exec(v.trim());
    if (!m) continue;
    numeric = true;
    if (+m[1] > 12) return "dmy";
    if (+m[2] > 12) return "mdy";
  }
  return numeric ? null : undefined; // undefined: no such dates at all
}

// ---- Column types ----

const NUMBER = /^[-+]?[£$€¥₦]?\s?-?\d{1,3}(,?\d{3})*(\.\d+)?\s?%?$/;

export function guessType(title: string, all: string[]): ColumnType {
  const values = all.map((v) => v.trim()).filter(Boolean);
  if (!values.length) return "text";
  const every = (f: (v: string) => boolean) => values.every(f);
  const t = title.toLowerCase();
  if (/\b(owner|assignee|assigned|people|person|responsible)\b/.test(t) && every((v) => v.length < 200)) return "people";
  if (every((v) => /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(v))) return "email";
  if (every((v) => /^https?:\/\/\S+$/i.test(v))) return "link";
  if (every((v) => parseDate(v) !== null)) return "date";
  if (every((v) => /^(true|false|yes|no|✓|✔|x)$/i.test(v))) return "checkbox";
  if (/\b(phone|mobile|tel|telephone)\b/.test(t)) return "phone";
  // a leading zero or a long run of digits is a code, not an amount
  if (every((v) => NUMBER.test(v) && !/^0\d/.test(v) && !/^\d{12,}$/.test(v))) return "numbers";
  const distinct = new Set(values.map((v) => v.toLowerCase())).size;
  if (every((v) => v.length <= 40) && distinct <= 12 && (/\b(status|stage|state|priority|type|category|phase)\b/.test(t) || (values.length >= 6 && distinct <= values.length / 3))) return "status";
  if (/\b(tags?|labels?)\b/.test(t) && every((v) => v.length < 200)) return "tags";
  return values.some((v) => v.length > 120 || v.includes("\n")) ? "long_text" : "text";
}

/** Types a CSV column can become. */
export const CSV_TYPES: ColumnType[] = ["text", "long_text", "status", "people", "date", "timeline", "numbers", "dropdown", "tags", "checkbox", "link", "email", "phone", "rating", "location"];
