// What a dashboard widget covers: its boards, columns and filtered items. Used by the app and by the public API.
import type { Column, Dashboard, FilterRule, ID, Item, Widget, WidgetType } from "./types";
import { matchRule, statusLabel, type ValueContext } from "./columns";
import { matchColumn } from "./aggregate";

/** Starting size of a new widget, in grid columns (of 12) and rows. */
export const WIDGET_SIZE: Record<WidgetType, { w: number; h: number }> = {
  chart: { w: 6, h: 4 },
  number: { w: 3, h: 2 },
  battery: { w: 6, h: 2 },
  workload: { w: 6, h: 4 },
  list: { w: 6, h: 4 },
  goal: { w: 3, h: 3 },
  countdown: { w: 3, h: 2 },
  text: { w: 4, h: 3 },
};

const norm = (s: string) => s.trim().toLowerCase();

/** Find a widget's configured column within the scope (by id, else by remembered title). */
export function resolveColumn(id: unknown, title: unknown, scope: Column[], all: Column[], pred: (c: Column) => boolean): Column | undefined {
  if (typeof id === "string" && id) {
    const exact = scope.find((c) => c.id === id && pred(c));
    if (exact) return exact;
    const rep = all.find((c) => c.id === id);
    const t = rep?.title ?? (typeof title === "string" ? title : "");
    if (t) return scope.find((c) => norm(c.title) === norm(t) && pred(c) && (!rep || c.type === rep.type));
  }
  return undefined;
}

export function arr(v: unknown): string[] {
  return Array.isArray(v) ? v.map(String) : v === undefined || v === null || v === "" ? [] : [String(v)];
}

function remapRule(rule: FilterRule, rep: Column, col: Column): FilterRule {
  if (rep.id === col.id) return rule;
  const map = (ids: string[], from: { id: string; label: string }[], to: { id: string; label: string }[]) =>
    ids.map((id) => {
      const l = from.find((x) => x.id === id);
      return (l && to.find((x) => norm(x.label) === norm(l.label))?.id) ?? "__none__";
    });
  let value = rule.value;
  if (col.type === "status") value = map(arr(rule.value), rep.settings.labels ?? [], col.settings.labels ?? []);
  if (col.type === "dropdown" || col.type === "tags") value = map(arr(rule.value), rep.settings.options ?? [], col.settings.options ?? []);
  return { ...rule, columnId: col.id, value };
}

export interface Scope {
  boardIds: ID[];
  columns: Column[];
  items: Item[];
}

export function scopeFor(w: Widget, data: { dashboard: Pick<Dashboard, "board_ids">; columns: Column[]; items: Item[] }, meId: string | undefined, vctx: ValueContext): Scope {
  const connected = data.dashboard.board_ids;
  const chosen = (w.settings.boardIds ?? []).filter((b) => connected.includes(b));
  const boardIds = chosen.length ? chosen : connected;
  const columns = data.columns.filter((c) => boardIds.includes(c.board_id) && !c.is_subitem);
  let items = data.items.filter((i) => boardIds.includes(i.board_id));
  const rules = (w.settings.filters ?? []).filter((r) => r && r.columnId);
  if (rules.length) {
    items = items.filter((it) =>
      rules.every((r) => {
        if (r.columnId === "name") return matchRule(r, it, columns, meId, vctx);
        const rep = data.columns.find((c) => c.id === r.columnId);
        const col = matchColumn(rep, it.board_id, data.columns);
        if (!rep || !col) return r.op === "empty" || r.op === "is_not";
        return matchRule(remapRule(r, rep, col), it, data.columns, meId, vctx);
      }),
    );
  }
  return { boardIds, columns, items };
}

/** Is the item marked done by any status column on its board? */
export function isDone(item: Item, columns: Column[]) {
  return columns.some((c) => c.board_id === item.board_id && c.type === "status" && statusLabel(c, item.vals[c.id])?.done);
}

export const isDateColumn = (c: Column) => c.type === "date" || c.type === "timeline";

/** Unfinished items that are overdue (and/or due by `horizon`), soonest first. `rep` picks the date column; without it, each board's first. */
export function dueItems(scope: Scope, rep: Column | undefined, mode: string, today: string, horizon: string) {
  const out: { item: Item; date: string; overdue: boolean }[] = [];
  for (const item of scope.items) {
    const col = rep ? matchColumn(rep, item.board_id, scope.columns) : scope.columns.find((c) => c.board_id === item.board_id && isDateColumn(c));
    if (!col) continue;
    const v = item.vals[col.id] as { date?: string; to?: string } | null | undefined;
    const date = col.type === "timeline" ? v?.to : v?.date;
    if (!date || isDone(item, scope.columns)) continue;
    const overdue = date < today;
    if (overdue ? mode === "upcoming" : mode === "overdue" || date > horizon) continue;
    out.push({ item, date, overdue });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** How many of the items have a finished label in the status column `rep`. */
export const doneCount = (scope: Scope, rep: Column) =>
  scope.items.filter((it) => {
    const c = matchColumn(rep, it.board_id, scope.columns);
    return !!(c && statusLabel(c, it.vals[c.id])?.done);
  }).length;
