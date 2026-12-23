// Grouping and totals behind charts and dashboard widgets. Used by the app and by the public API, so both give the same numbers.
import type { Column, ID, Item } from "./types";
import { numericValue, optionLabels, statusLabel, valueToText, type ValueContext } from "./columns";
import { withComputed } from "./derived";

export const EMPTY_COLOR = "#c4c4c4";

export interface Datum {
  label: string;
  value: number;
  color?: string;
  key?: string;
  /** Stacked bars: series key -> value. */
  parts?: Record<string, number>;
  /** Number of items that landed in this bucket (for tooltips/tables). */
  count?: number;
}

export interface StackSeries {
  key: string;
  label: string;
  color?: string;
}

export type Agg = "count" | "sum" | "avg" | "min" | "max";

export interface AggregateOptions {
  /** Board groups (for xKey "group"). */
  groups?: { id: ID; name: string; color: string; position?: number }[];
  /** Users for people buckets (name + colour). Falls back to ctx.users. */
  users?: Record<ID, { name: string; color?: string }>;
  ctx?: ValueContext;
  /** Label of the "no value" bucket; null drops empty values altogether. */
  emptyLabel?: string | null;
}

interface Bucket {
  key: string;
  label: string;
  color?: string;
  /** Natural order; NaN = order by value. */
  order: number;
}

const GROUPABLE: Column["type"][] = ["status", "dropdown", "tags", "people", "checkbox", "date", "timeline", "creation_log", "last_updated", "text", "rating", "location", "email", "color"];
const NUMERIC: Column["type"][] = ["numbers", "formula", "rating", "time_tracking", "vote", "progress"];

export const isGroupable = (c: Column) => GROUPABLE.includes(c.type);
export const isNumeric = (c: Column) => NUMERIC.includes(c.type);
export const groupableColumns = (columns: Column[]) => columns.filter(isGroupable);
export const numericColumns = (columns: Column[]) => columns.filter(isNumeric);

const norm = (s: string) => s.trim().toLowerCase();

/**
 * Resolve a "representative" column on another board: same id, else same title + type.
 * This is how dashboards treat "Status" on board A and "Status" on board B as one column.
 */
export function matchColumn(rep: Column | undefined, boardId: ID, columns: Column[]): Column | undefined {
  if (!rep) return undefined;
  if (rep.board_id === boardId) return rep;
  const t = norm(rep.title);
  return columns.find((c) => c.board_id === boardId && c.type === rep.type && norm(c.title) === t);
}

function monthBucket(iso: string | undefined | null): Bucket | null {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})/.exec(iso);
  if (!m) return null;
  const y = +m[1]!, mo = +m[2]!;
  const label = new Date(y, mo - 1, 1).toLocaleDateString(undefined, { month: "short", year: "numeric" });
  return { key: `m:${m[1]}-${m[2]}`, label, order: y * 12 + mo };
}

function bucketsOf(item: Item, xKey: string, columns: Column[], opts: AggregateOptions): Bucket[] | null {
  if (xKey === "group") {
    const g = opts.groups?.find((x) => x.id === item.group_id);
    const name = g?.name ?? item.group_name ?? "Group";
    return [{ key: `g:${norm(name)}`, label: name, color: g?.color, order: g?.position ?? NaN }];
  }
  if (xKey === "board") {
    const name = item.board_name ?? item.board_id;
    return [{ key: `b:${item.board_id}`, label: name, order: NaN }];
  }
  const rep = columns.find((c) => c.id === xKey);
  const col = matchColumn(rep, item.board_id, columns);
  if (!rep || !col) return null;
  const v = item.vals[col.id];
  switch (col.type) {
    case "status": {
      const l = statusLabel(col, v);
      if (!l) return null;
      const idx = rep.settings.labels?.findIndex((x) => norm(x.label) === norm(l.label)) ?? -1;
      return [{ key: `s:${norm(l.label)}`, label: l.label, color: l.color, order: idx >= 0 ? idx : 100 + (col.settings.labels?.indexOf(l) ?? 0) }];
    }
    case "dropdown":
    case "tags": {
      const opts2 = optionLabels(col, v);
      if (!opts2.length) return null;
      return opts2.map((o) => {
        const idx = rep.settings.options?.findIndex((x) => norm(x.label) === norm(o.label)) ?? -1;
        return { key: `o:${norm(o.label)}`, label: o.label, color: o.color, order: col.type === "dropdown" && idx >= 0 ? idx : NaN };
      });
    }
    case "people": {
      const ids = (v as { ids?: string[] } | null)?.ids ?? [];
      if (!ids.length) return null;
      return ids.map((id) => {
        const u = opts.users?.[id] ?? (opts.ctx?.users?.[id] as { name: string; color?: string } | undefined);
        return { key: `p:${id}`, label: u?.name ?? "Unknown", color: u?.color, order: NaN };
      });
    }
    case "checkbox": {
      const on = !!(v as { checked?: boolean } | null)?.checked;
      return [on ? { key: "c:1", label: "Checked", color: "#00c875", order: 0 } : { key: "c:0", label: "Unchecked", color: EMPTY_COLOR, order: 1 }];
    }
    case "date": {
      const b = monthBucket((v as { date?: string } | null)?.date);
      return b ? [b] : null;
    }
    case "timeline": {
      const b = monthBucket((v as { from?: string } | null)?.from);
      return b ? [b] : null;
    }
    case "creation_log":
    case "last_updated": {
      const t = col.type === "creation_log" ? item.created_at : item.updated_at;
      const b = monthBucket(new Date(t).toISOString());
      return b ? [b] : null;
    }
    case "rating":
    case "numbers":
    case "formula": {
      const n = numericValue(col, v, item, opts.ctx);
      if (n === null) return null;
      return [{ key: `n:${n}`, label: col.type === "rating" ? `${"★".repeat(Math.max(0, Math.min(10, Math.round(n))))}` || "0" : valueToText(col, v, item, opts.ctx), order: n }];
    }
    default: {
      const text = valueToText(col, v, item, opts.ctx).trim();
      if (!text) return null;
      return [{ key: `t:${norm(text)}`, label: text, order: NaN }];
    }
  }
}

interface Acc {
  b: Bucket;
  count: number;
  n: number;
  sum: number;
  min: number;
  max: number;
  parts: Map<string, { b: Bucket; acc: Acc }>;
}
const newAcc = (b: Bucket): Acc => ({ b, count: 0, n: 0, sum: 0, min: Infinity, max: -Infinity, parts: new Map() });
function addTo(a: Acc, y: number | null) {
  a.count++;
  if (y === null) return;
  a.n++;
  a.sum += y;
  a.min = Math.min(a.min, y);
  a.max = Math.max(a.max, y);
}
function accValue(a: Acc, agg: Agg) {
  switch (agg) {
    case "count":
      return a.count;
    case "sum":
      return a.sum;
    case "avg":
      return a.n ? a.sum / a.n : 0;
    case "min":
      return a.n ? a.min : 0;
    case "max":
      return a.n ? a.max : 0;
  }
}
function sortBuckets<T extends { b: Bucket; value: number }>(rows: T[]) {
  const ordered = rows.every((r) => r.b.key === "__empty" || !isNaN(r.b.order));
  return [...rows].sort((a, b) => {
    if (a.b.key === "__empty") return 1;
    if (b.b.key === "__empty") return -1;
    return ordered ? a.b.order - b.b.order : b.value - a.value || a.b.label.localeCompare(b.b.label);
  });
}

function prepare(items: Item[], columns: Column[], keys: (string | undefined)[], ctx?: ValueContext) {
  const used = keys.map((k) => columns.find((c) => c.id === k)).filter(Boolean) as Column[];
  if (!used.some((c) => c.type === "formula" || c.type === "progress" || c.type === "mirror")) return items;
  const byBoard = new Map<string, Column[]>();
  for (const c of columns) byBoard.set(c.board_id, [...(byBoard.get(c.board_id) ?? []), c]);
  return items.map((i) => withComputed(i, byBoard.get(i.board_id) ?? [], { ...ctx, columns: byBoard.get(i.board_id) }));
}

function yOf(item: Item, yRep: Column | undefined, columns: Column[], agg: Agg, ctx?: ValueContext): number | null {
  if (agg === "count" || !yRep) return 1;
  const col = matchColumn(yRep, item.board_id, columns);
  if (!col) return null;
  return numericValue(col, item.vals[col.id], item, ctx);
}

function emptyBucket(opts: AggregateOptions, xKey: string, columns: Column[]): Bucket | null {
  if (opts.emptyLabel === null) return null;
  const rep = columns.find((c) => c.id === xKey);
  const label =
    opts.emptyLabel ??
    (rep?.type === "people" ? "Unassigned" : rep?.type === "date" || rep?.type === "timeline" ? "No date" : rep?.type === "status" ? "Blank" : "(Empty)");
  return { key: "__empty", label, color: EMPTY_COLOR, order: Infinity };
}

/**
 * Group items by a column (or "group" / "board") and aggregate count / sum / avg / min / max of a
 * numeric column. Works across boards: columns on other boards are matched by title + type.
 * Buckets come back in natural order (status label order, group order, chronological months)
 * or by value when there's no natural order; the empty bucket is always last.
 */
export function aggregate(items: Item[], columns: Column[], xKey: string, yColumnId?: string, agg: Agg = "count", opts: AggregateOptions = {}): Datum[] {
  const effAgg: Agg = yColumnId ? agg : "count";
  const yRep = yColumnId ? columns.find((c) => c.id === yColumnId) : undefined;
  const rows = prepare(items, columns, [xKey, yColumnId], opts.ctx);
  const map = new Map<string, Acc>();
  const empty = emptyBucket(opts, xKey, columns);
  for (const it of rows) {
    const bs = bucketsOf(it, xKey, columns, opts) ?? (empty ? [empty] : []);
    const y = yOf(it, yRep, columns, effAgg, opts.ctx);
    for (const b of bs) {
      let a = map.get(b.key);
      if (!a) map.set(b.key, (a = newAcc(b)));
      addTo(a, y);
    }
  }
  return sortBuckets([...map.values()].map((a) => ({ b: a.b, value: accValue(a, effAgg), count: a.count }))).map((r) => ({
    key: r.b.key,
    label: r.b.label,
    value: r.value,
    color: r.b.color,
    count: r.count,
  }));
}

/** Two-level aggregate for stacked bars: x buckets, each split by `seriesKey` buckets. */
export function aggregateStacked(
  items: Item[],
  columns: Column[],
  xKey: string,
  seriesKey: string,
  yColumnId?: string,
  agg: Agg = "count",
  opts: AggregateOptions = {},
): { data: Datum[]; series: StackSeries[] } {
  const effAgg: Agg = yColumnId ? agg : "count";
  const yRep = yColumnId ? columns.find((c) => c.id === yColumnId) : undefined;
  const rows = prepare(items, columns, [xKey, seriesKey, yColumnId], opts.ctx);
  const map = new Map<string, Acc>();
  const seriesMap = new Map<string, Acc>();
  const emptyX = emptyBucket(opts, xKey, columns);
  const emptyS = emptyBucket(opts, seriesKey, columns);
  for (const it of rows) {
    const xs = bucketsOf(it, xKey, columns, opts) ?? (emptyX ? [emptyX] : []);
    const ss = bucketsOf(it, seriesKey, columns, opts) ?? (emptyS ? [emptyS] : []);
    const y = yOf(it, yRep, columns, effAgg, opts.ctx);
    for (const xb of xs) {
      let a = map.get(xb.key);
      if (!a) map.set(xb.key, (a = newAcc(xb)));
      addTo(a, y);
      for (const sb of ss) {
        let p = a.parts.get(sb.key);
        if (!p) a.parts.set(sb.key, (p = { b: sb, acc: newAcc(sb) }));
        addTo(p.acc, y);
        let s = seriesMap.get(sb.key);
        if (!s) seriesMap.set(sb.key, (s = newAcc(sb)));
        addTo(s, y);
      }
    }
  }
  const series = sortBuckets([...seriesMap.values()].map((a) => ({ b: a.b, value: accValue(a, effAgg) }))).map((r) => ({ key: r.b.key, label: r.b.label, color: r.b.color }));
  const data = sortBuckets([...map.values()].map((a) => ({ b: a.b, value: accValue(a, effAgg), count: a.count, a }))).map((r) => ({
    key: r.b.key,
    label: r.b.label,
    value: r.value,
    count: r.count,
    color: r.b.color,
    parts: Object.fromEntries([...r.a.parts.entries()].map(([k, p]) => [k, accValue(p.acc, effAgg)])),
  }));
  return { data, series };
}

/** Single aggregated number across items (number widgets). */
export function aggregateValue(items: Item[], columns: Column[], yColumnId: string | undefined, agg: Agg = "count", ctx?: ValueContext): number {
  if (agg === "count" || !yColumnId) return items.length;
  const yRep = columns.find((c) => c.id === yColumnId);
  const rows = prepare(items, columns, [yColumnId], ctx);
  const a = newAcc({ key: "all", label: "all", order: 0 });
  for (const it of rows) {
    const y = yOf(it, yRep, columns, agg, ctx);
    if (y !== null) addTo(a, y);
  }
  return accValue(a, agg);
}
