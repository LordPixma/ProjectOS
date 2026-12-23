// Dashboards, widgets and goals in plain language, plus the numbers each widget shows.
import type { AuthUser } from "../env";
import type { Column, Dashboard, Goal, Item, Widget, WidgetType } from "../../shared/types";
import { aggregate, aggregateStacked, aggregateValue, isGroupable, isNumeric, type Agg } from "../../shared/aggregate";
import { doneCount, dueItems, isDateColumn, resolveColumn, scopeFor } from "../../shared/widgets";
import { statusLabel, type ValueContext } from "../../shared/columns";
import { PlainError, findColumn, findPerson, same, type ApiCall, type Bundle, type Json, type Person } from "./plain";
import { columnRef, conditionInput, ruleIn, ruleOut, type Names } from "./plain-rules";
import type { z } from "zod";

export interface DashboardBundle {
  dashboard: Dashboard;
  widgets: Widget[];
  boards: { id: string; name: string }[];
  columns: Column[];
  groups: Bundle["groups"];
  items: Item[];
  members: Person[];
}

export interface WidgetSettings {
  board_ids?: string[] | null; column?: string | null; calc?: Agg; group_by?: string; chart?: "bar" | "pie" | "donut" | "line";
  filters?: z.output<typeof conditionInput>[]; show?: "both" | "overdue" | "upcoming"; days?: number; limit?: number; text?: string; goal_id?: string; date?: string;
}

const USES: Record<WidgetType, (keyof WidgetSettings)[]> = {
  number: ["board_ids", "column", "calc", "filters"],
  chart: ["board_ids", "column", "calc", "filters", "group_by", "chart"],
  battery: ["board_ids", "column", "filters"],
  workload: ["board_ids", "column", "filters"],
  list: ["board_ids", "column", "filters", "show", "days", "limit"],
  text: ["text"],
  goal: ["goal_id"],
  countdown: ["date"],
};
const NEEDS: Partial<Record<WidgetType, "text" | "goal_id" | "date">> = { text: "text", goal: "goal_id", countdown: "date" };
const COLUMN_FOR: Partial<Record<WidgetType, [string, (c: Column) => boolean]>> = {
  number: ["a numeric", isNumeric],
  chart: ["a numeric", isNumeric],
  battery: ["a status", (c) => c.type === "status"],
  workload: ["a people", (c) => c.type === "people"],
  list: ["a date or timeline", isDateColumn],
};

const names = (d: DashboardBundle): Names => ({ columns: d.columns, groups: [], members: d.members });

/** Finds a column on the connected boards. The same title can exist with different types, so prefer one that fits. */
function pick(d: DashboardBundle, title: string, what: string, fits: (c: Column) => boolean) {
  const col = d.columns.find((c) => (c.id === title || same(c.title, title)) && fits(c));
  if (col) return col;
  if (!d.columns.length) throw new PlainError("This dashboard has no boards yet. Add some with board_ids first.");
  const other = findColumn({ columns: d.columns } as Bundle, title);
  throw new PlainError(`${other.title} is a ${other.type} column. This needs ${what} column.`);
}

/** Plain settings → what's stored. Only what was sent; `saved` is the widget being changed. */
export function widgetSettingsIn(d: DashboardBundle, type: WidgetType, s: WidgetSettings, me: AuthUser, saved?: Widget["settings"]): Json {
  const wrong = Object.keys(s).filter((k) => !USES[type].includes(k as keyof WidgetSettings));
  if (wrong.length) throw new PlainError(`settings: a ${type} widget doesn't use ${wrong.join(", ")}. It uses: ${USES[type].join(", ")}.`);
  const need = NEEDS[type];
  if (need && !saved && s[need] === undefined) throw new PlainError(`settings: a ${type} widget needs ${need}.`);
  const off = s.board_ids?.find((id) => !d.boards.some((b) => b.id === id));
  if (off) throw new PlainError(`settings.board_ids: ${off} isn't one of this dashboard's boards.`);
  const out: Json = {};
  if (s.board_ids !== undefined) out.boardIds = s.board_ids ?? [];
  if (s.column !== undefined) {
    const col = s.column && pick(d, s.column, ...COLUMN_FOR[type]!);
    Object.assign(out, { columnId: col ? col.id : null, columnTitle: col ? col.title : null });
  }
  if (s.group_by) {
    const col = same(s.group_by, "group") ? null : pick(d, s.group_by, "a groupable", isGroupable);
    Object.assign(out, { groupByColumnId: col?.id ?? "group", groupByTitle: col?.title ?? null });
  }
  if (s.calc) out.agg = s.calc;
  const calc = s.calc ?? saved?.agg, hasColumn = s.column !== undefined ? !!s.column : !!saved?.columnId;
  if (calc && calc !== "count" && !hasColumn) throw new PlainError(`settings: ${calc} needs a numeric column.`);
  if (type === "number" || type === "chart") if (s.column && !s.calc && (!saved?.agg || saved.agg === "count")) out.agg = "sum";
  if (s.chart) out.chartType = s.chart;
  if (s.filters) out.filters = s.filters.map((f) => ruleIn(names(d), f, me, true));
  if (s.show) out.listMode = s.show;
  for (const k of ["days", "limit", "text", "date"] as const) if (s[k] !== undefined) out[k] = s[k];
  if (s.goal_id) out.goalId = s.goal_id;
  return out;
}

export function widgetOut(d: DashboardBundle, w: Widget) {
  const s = w.settings, b = names(d), uses = USES[w.type];
  const all: Record<keyof WidgetSettings, unknown> = {
    board_ids: s.boardIds ?? [],
    column: columnRef(b, s.columnId ?? undefined) ?? null,
    calc: s.columnId ? (s.agg && s.agg !== "count" ? s.agg : "sum") : "count",
    group_by: columnRef(b, s.groupByColumnId ?? undefined) ?? "group",
    chart: s.chartType ?? "bar",
    filters: (s.filters ?? []).filter((f) => f?.columnId).map((f) => ruleOut(b, f)),
    show: s.listMode ?? "both",
    days: s.days ?? 7,
    limit: s.limit ?? 20,
    text: s.text ?? "",
    goal_id: s.goalId ?? null,
    date: s.date ?? null,
  };
  return { id: w.id, type: w.type, title: w.title, x: w.x, y: w.y, width: w.w, height: w.h, settings: Object.fromEntries(uses.map((k) => [k, all[k]])) };
}

export const dashboardOut = (origin: string, d: DashboardBundle) => ({
  id: d.dashboard.id,
  name: d.dashboard.name,
  workspace_id: d.dashboard.workspace_id,
  boards: d.boards.map((b) => ({ id: b.id, name: b.name })),
  widgets: d.widgets.map((w) => widgetOut(d, w)),
  created_at: new Date(d.dashboard.created_at).toISOString(),
  url: `${origin}/dashboards/${d.dashboard.id}`,
});

const DAY = 86_400_000;
const round = (n: number) => Math.round(n * 100) / 100;

/** The numbers a widget shows, worked out with the same code as the app. Dates are UTC. */
export function widgetData(origin: string, d: DashboardBundle, w: Widget, me: AuthUser, goals: Goal[]): unknown {
  const s = w.settings;
  const users = Object.fromEntries(d.members.map((m) => [m.id, m]));
  const ctx: ValueContext = { users, columns: d.columns };
  const scope = scopeFor(w, d, me.id, ctx);
  const find = (id: unknown, title: unknown, fits: (c: Column) => boolean) => resolveColumn(id, title, scope.columns, d.columns, fits);
  const today = new Date().toISOString().slice(0, 10);
  const measure = find(s.columnId, s.columnTitle, isNumeric);
  const agg: Agg = measure ? (s.agg && s.agg !== "count" ? s.agg : "sum") : "count";
  switch (w.type) {
    case "number":
      return { value: round(aggregateValue(scope.items, scope.columns, measure?.id, agg, ctx)), items: scope.items.length };
    case "chart": {
      const by = s.groupByColumnId === "group" ? undefined : find(s.groupByColumnId, s.groupByTitle, isGroupable);
      return { points: aggregate(scope.items, scope.columns, by?.id ?? "group", measure?.id, agg, { groups: d.groups, users, ctx }).map((p) => ({ label: p.label, value: round(p.value), items: p.count })) };
    }
    case "battery": {
      const isStatus = (c: Column) => c.type === "status";
      const col = find(s.columnId, s.columnTitle, isStatus) ?? scope.columns.find(isStatus);
      if (!col) return null;
      const done = doneCount(scope, col), total = scope.items.length;
      return { total, done, percent_done: total ? Math.round((done / total) * 100) : 0, labels: aggregate(scope.items, scope.columns, col.id, undefined, "count", { emptyLabel: "Blank" }).map((p) => ({ label: p.label, items: p.value })) };
    }
    case "workload": {
      const isPeople = (c: Column) => c.type === "people";
      const col = find(s.columnId, s.columnTitle, isPeople) ?? scope.columns.find(isPeople);
      if (!col) return null;
      const st = scope.columns.find((c) => c.type === "status");
      const { data, series } = st ? aggregateStacked(scope.items, scope.columns, col.id, st.id, undefined, "count", { users }) : { data: aggregate(scope.items, scope.columns, col.id, undefined, "count", { users }), series: [] };
      return { people: data.map((p) => ({ id: p.key?.startsWith("p:") ? p.key.slice(2) : null, name: p.label, items: p.value, by_status: Object.fromEntries(series.filter((x) => p.parts?.[x.key]).map((x) => [x.label, p.parts![x.key]])) })) };
    }
    case "list": {
      const rows = dueItems(scope, find(s.columnId, s.columnTitle, isDateColumn), String(s.listMode ?? "both"), today, new Date(Date.now() + (Number(s.days ?? 7) || 7) * DAY).toISOString().slice(0, 10));
      return {
        total: rows.length,
        overdue: rows.filter((r) => r.overdue).length,
        items: rows.slice(0, Number(s.limit ?? 20) || 20).map(({ item, date, overdue }) => {
          const st = scope.columns.find((c) => c.board_id === item.board_id && c.type === "status");
          return { id: item.id, name: item.name, board: { id: item.board_id, name: d.boards.find((b) => b.id === item.board_id)?.name ?? null }, date, overdue, status: (st && statusLabel(st, item.vals[st.id])?.label) || null, url: `${origin}/boards/${item.board_id}?item=${item.id}` };
        }),
      };
    }
    case "goal": {
      const g = goals.find((x) => x.id === s.goalId);
      return g ? { goal_id: g.id, title: g.title, status: g.status, progress: round(g.progress ?? 0) } : null;
    }
    case "countdown":
      return s.date ? { days_left: Math.round((Date.parse(s.date) - Date.parse(today)) / DAY) } : null;
    default:
      return { text: s.text ?? "" };
  }
}

// ---- Goals ---------------------------------------------------------------------

export interface GoalInput {
  title?: string; description?: string | null; parent_id?: string | null; owner?: string | null; due_date?: string | null; status?: Goal["status"];
  measure?: "number" | "percent" | "achieved" | "board_items"; start?: number; target?: number; current?: number; unit?: string; achieved?: boolean; board_id?: string; status_column?: string;
}
const KIND = { number: "number", percent: "percent", achieved: "boolean", board_items: "items" } as const;
const MEASURE = { number: "number", percent: "percent", boolean: "achieved", items: "board_items" } as const;
const GOAL_USES = { number: ["start", "target", "current", "unit"], percent: ["current"], achieved: ["achieved"], board_items: ["board_id", "status_column"] } as const;
const MEASURE_FIELDS = ["start", "target", "current", "unit", "achieved", "board_id", "status_column"] as const;

export function goalOut(origin: string, g: Goal, people: Person[]) {
  const t = g.target;
  return {
    id: g.id,
    workspace_id: g.workspace_id,
    parent_id: g.parent_id,
    title: g.title,
    description: g.description ?? null,
    owner: g.owner_id ? { id: g.owner_id, name: people.find((p) => p.id === g.owner_id)?.name ?? null } : null,
    due_date: g.due_date,
    status: g.status,
    progress: round(g.progress ?? 0),
    measure: MEASURE[t.kind] ?? "percent",
    ...(t.kind === "number" ? { start: t.start ?? 0, target: t.target ?? 100, current: t.current ?? t.start ?? 0, unit: t.unit ?? null } : {}),
    ...(t.kind === "percent" ? { current: t.current ?? 0 } : {}),
    ...(t.kind === "boolean" ? { achieved: !!t.current } : {}),
    ...(t.kind === "items" ? { board_id: t.boardId ?? null, status_column: t.statusColumnId ?? null } : {}),
    created_at: new Date(g.created_at).toISOString(),
    updated_at: new Date(g.updated_at).toISOString(),
    url: `${origin}/goals`,
  };
}

/** Plain goal fields → body for the internal route. `saved` is the goal being changed. */
export async function goalIn(call: ApiCall, loadBoard: (id: string) => Promise<Bundle>, i: GoalInput, people: Person[], me: AuthUser, saved?: Goal): Promise<Json> {
  const measure = i.measure ?? (saved ? MEASURE[saved.target.kind] : "percent");
  const same_ = saved && MEASURE[saved.target.kind] === measure ? saved.target : undefined;
  const wrong = MEASURE_FIELDS.filter((k) => i[k] !== undefined && !(GOAL_USES[measure] as readonly string[]).includes(k));
  if (wrong.length) throw new PlainError(`${wrong.join(", ")} can't be used when measure is ${measure}. It uses: ${GOAL_USES[measure].join(", ")}.`);
  let target: Json | undefined;
  if (!saved || i.measure || MEASURE_FIELDS.some((k) => i[k] !== undefined)) {
    target = { kind: KIND[measure] };
    if (measure === "number") {
      const start = i.start ?? same_?.start ?? 0, goal = i.target ?? same_?.target;
      if (goal === undefined) throw new PlainError("A number goal needs a target.");
      if (goal === start) throw new PlainError("target must differ from start.");
      Object.assign(target, { start, target: goal, current: i.current ?? same_?.current ?? start, unit: i.unit ?? same_?.unit });
    } else if (measure === "percent") {
      const current = i.current ?? same_?.current ?? 0;
      if (current < 0 || current > 100) throw new PlainError("current must be between 0 and 100 for a percent goal.");
      Object.assign(target, { start: 0, target: 100, current });
    } else if (measure === "achieved") target.current = (i.achieved ?? !!same_?.current) ? 1 : 0;
    else {
      const boardId = i.board_id ?? same_?.boardId;
      if (!boardId) throw new PlainError("A board_items goal needs a board_id.");
      if (i.board_id || i.status_column || !same_) {
        const cols = (await loadBoard(boardId)).columns.filter((c) => c.type === "status" && !c.is_subitem);
        const col = i.status_column ? cols.find((c) => c.id === i.status_column || same(c.title, i.status_column!)) : cols[0];
        if (!col) throw new PlainError(i.status_column ? `"${i.status_column}" isn't a status column on that board. Status columns: ${cols.map((c) => c.title).join(", ") || "none"}.` : "That board has no status column to measure.");
        Object.assign(target, { boardId, statusColumnId: col.id });
      } else Object.assign(target, { boardId, statusColumnId: same_.statusColumnId });
    }
  }
  return { title: i.title, description: i.description, parentId: i.parent_id, dueDate: i.due_date, status: i.status, target, ownerId: i.owner ? findPerson({ members: people } as Bundle, i.owner, me) : i.owner };
}
