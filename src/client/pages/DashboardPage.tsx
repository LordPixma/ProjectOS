// Dashboard: a 12-column grid of widgets fed by the boards connected to the dashboard.
// Widgets are configured per card (boards subset, column, aggregation, chart type, filters) and the
// data refreshes every 60s. Layout uses widget x/y/w/h, vertically compacted on the client.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router";
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, BarChart3, BatteryMedium, Check, ChevronDown, Copy, Hash, Hourglass, LayoutDashboard, ListTodo, MoreHorizontal, Plus,
  RefreshCw, Settings2, StickyNote, Target, Trash2, Users, X, Filter, Pencil,
} from "lucide-react";
import { differenceInCalendarDays } from "date-fns";
import type { Column, Dashboard, FilterRule, Goal, Group, ID, Item, Member, Widget, WidgetType } from "../../shared/types";
import { matchRule, statusLabel, type ValueContext } from "../../shared/columns";
import { api } from "../lib/api";
import { useApp } from "../lib/app";
import { toastError } from "../lib/toast";
import { cn, fmtDate, timeAgo, todayISO, toISO } from "../lib/util";
import { Avatar, Dropdown, EmptyState, InlineEdit, Markdown, MenuDivider, MenuItem, MenuLabel, Modal, PageLoader, confirmDialog } from "../components/ui";
import {
  BarChart, BatteryBar, Legend, LineChart, NumberTile, PieChart, ProgressRing, aggregate, aggregateStacked, aggregateValue, columnFormatter, isGroupable, isNumeric,
  matchColumn, seriesPalette, useIsDark, type Agg,
} from "../components/charts";

// ---------------------------------------------------------------------------------------------
// Types & constants
// ---------------------------------------------------------------------------------------------

interface DashBoard {
  id: ID;
  name: string;
  icon?: string | null;
  workspace_id: ID;
}
interface DashData {
  dashboard: Dashboard;
  widgets: Widget[];
  boards: DashBoard[];
  columns: Column[];
  groups: Group[];
  items: Item[];
  members: Member[];
  goals: Goal[];
}
type Settings = Widget["settings"];
type ChartKind = "bar" | "pie" | "donut" | "line";
type ListMode = "overdue" | "upcoming" | "both";

const COLS = 12;
const ROW = 76;
const GAP = 16;

const WIDTHS = [
  { id: "S", w: 3 },
  { id: "M", w: 4 },
  { id: "L", w: 6 },
  { id: "XL", w: 12 },
];
const HEIGHTS = [
  { id: "S", h: 2 },
  { id: "M", h: 3 },
  { id: "L", h: 4 },
  { id: "XL", h: 6 },
];

const WIDGET_DEFS: { type: WidgetType; label: string; description: string; icon: ReactNode; tint: string; w: number; h: number }[] = [
  { type: "chart", label: "Chart", description: "Bar, pie, donut or line chart", icon: <BarChart3 size={16} />, tint: "#579bfc", w: 6, h: 4 },
  { type: "number", label: "Numbers", description: "Count, sum or average of a column", icon: <Hash size={16} />, tint: "#00c875", w: 3, h: 2 },
  { type: "battery", label: "Battery", description: "Overall status at a glance", icon: <BatteryMedium size={16} />, tint: "#fdab3d", w: 6, h: 2 },
  { type: "workload", label: "Workload", description: "Items per person", icon: <Users size={16} />, tint: "#a25ddc", w: 6, h: 4 },
  { type: "list", label: "Due soon", description: "Overdue & upcoming items", icon: <ListTodo size={16} />, tint: "#df2f4a", w: 6, h: 4 },
  { type: "goal", label: "Goal", description: "Progress toward a goal", icon: <Target size={16} />, tint: "#ff158a", w: 3, h: 3 },
  { type: "countdown", label: "Countdown", description: "Days until a date", icon: <Hourglass size={16} />, tint: "#0086c0", w: 3, h: 2 },
  { type: "text", label: "Text", description: "Markdown notes", icon: <StickyNote size={16} />, tint: "#ffcb00", w: 4, h: 3 },
];
const DEF = Object.fromEntries(WIDGET_DEFS.map((d) => [d.type, d])) as Record<WidgetType, (typeof WIDGET_DEFS)[number]>;

const AGG_LABEL: Record<Agg, string> = { count: "Count", sum: "Sum", avg: "Average", min: "Min", max: "Max" };

const GOAL_STATUS: Record<Goal["status"], { label: string; color: string }> = {
  on_track: { label: "On track", color: "#00c875" },
  at_risk: { label: "At risk", color: "#fdab3d" },
  off_track: { label: "Off track", color: "#df2f4a" },
  done: { label: "Done", color: "#579bfc" },
};

const norm = (s: string) => s.trim().toLowerCase();

// ---------------------------------------------------------------------------------------------
// Layout: vertical compaction + moves
// ---------------------------------------------------------------------------------------------

type Box = Pick<Widget, "id" | "x" | "y" | "w" | "h">;
const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function pack<T extends Box>(ws: T[]): T[] {
  const sorted = [...ws].sort((a, b) => a.y - b.y || a.x - b.x);
  const placed: T[] = [];
  for (const it of sorted) {
    const w = Math.max(1, Math.min(COLS, it.w || 4));
    const x = Math.max(0, Math.min(COLS - w, it.x || 0));
    const h = Math.max(1, it.h || 3);
    let y = 0;
    while (placed.some((p) => overlaps(p, { id: it.id, x, y, w, h }))) y++;
    placed.push({ ...it, x, y, w, h });
  }
  return placed;
}

function moveBox<T extends Box>(layout: T[], id: ID, dir: "up" | "down" | "left" | "right"): T[] {
  const a = layout.find((b) => b.id === id);
  if (!a) return layout;
  const rowOverlap = (b: Box) => b.id !== a.id && b.y < a.y + a.h && a.y < b.y + b.h;
  const colOverlap = (b: Box) => b.id !== a.id && b.x < a.x + a.w && a.x < b.x + b.w;
  const next = new Map(layout.map((b) => [b.id, { ...b }]));
  const A = next.get(a.id)!;
  if (dir === "left" || dir === "right") {
    const cands = layout.filter((b) => rowOverlap(b) && (dir === "left" ? b.x + b.w <= a.x : b.x >= a.x + a.w));
    const b = cands.sort((p, q) => (dir === "left" ? q.x - p.x : p.x - q.x))[0];
    if (b) {
      const B = next.get(b.id)!;
      if (dir === "left") {
        A.x = b.x;
        B.x = Math.min(COLS - b.w, a.x + a.w - b.w);
      } else {
        B.x = a.x;
        A.x = Math.min(COLS - a.w, b.x + b.w - a.w);
      }
      A.y = B.y = Math.min(a.y, b.y);
    } else A.x = dir === "left" ? Math.max(0, a.x - 1) : Math.min(COLS - a.w, a.x + 1);
  } else {
    const cands = layout.filter((b) => colOverlap(b) && (dir === "up" ? b.y + b.h <= a.y : b.y >= a.y + a.h));
    const b = cands.sort((p, q) => (dir === "up" ? q.y + q.h - (p.y + p.h) : p.y - q.y))[0];
    if (!b) return layout;
    const B = next.get(b.id)!;
    if (dir === "up") {
      A.y = b.y;
      B.y = b.y + a.h;
    } else {
      B.y = a.y;
      A.y = a.y + b.h;
    }
  }
  return pack([...next.values()]);
}

// ---------------------------------------------------------------------------------------------
// Data scoping helpers
// ---------------------------------------------------------------------------------------------

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Deduplicate columns across boards by title + type (first one is the representative). */
function columnOptions(columns: Column[], pred: (c: Column) => boolean) {
  const seen = new Set<string>();
  return columns.filter((c) => {
    if (!pred(c)) return false;
    const k = `${norm(c.title)}|${c.type}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Find a widget's configured column within the scope (by id, else by remembered title). */
function resolveColumn(id: unknown, title: unknown, scope: Column[], all: Column[], pred: (c: Column) => boolean): Column | undefined {
  if (typeof id === "string" && id) {
    const exact = scope.find((c) => c.id === id && pred(c));
    if (exact) return exact;
    const rep = all.find((c) => c.id === id);
    const t = rep?.title ?? (typeof title === "string" ? title : "");
    if (t) return scope.find((c) => norm(c.title) === norm(t) && pred(c) && (!rep || c.type === rep.type));
  }
  return undefined;
}

function arr(v: unknown): string[] {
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

interface Scope {
  boardIds: ID[];
  columns: Column[];
  items: Item[];
}

function scopeFor(w: Widget, data: DashData, meId: string | undefined, vctx: ValueContext): Scope {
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
function isDone(item: Item, columns: Column[]) {
  return columns.some((c) => c.board_id === item.board_id && c.type === "status" && statusLabel(c, item.vals[c.id])?.done);
}

/** Persist "unset" as null — the API merges settings shallowly, so undefined would be dropped. */
function toPayload(s: Settings): Record<string, unknown> {
  return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v === undefined ? null : v]));
}

/**
 * Always PATCH the full widget: the API's partial schema still applies zod defaults
 * (x 0, y 0, w 4, h 3), so a partial body would reset the layout.
 */
function widgetPayload(w: Widget) {
  return { type: w.type, title: w.title, settings: toPayload(w.settings), x: w.x, y: w.y, w: w.w, h: w.h };
}

// ---------------------------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------------------------

export default function DashboardPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { tree, me, refreshTree } = useApp();
  const [data, setData] = useState<DashData | null>(null);
  const [goals, setGoals] = useState<Goal[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [, tick] = useState(0);
  const [gridRef, gridW] = useWidth<HTMLDivElement>();
  const ro = tree?.role === "viewer" || tree?.role === "guest";

  const loadGoals = useCallback((wsId: string) => {
    api.get<Goal[]>(`/workspaces/${wsId}/goals`).then(setGoals).catch(() => undefined);
  }, []);

  const load = useCallback(
    async (silent = false) => {
      if (!id) return;
      if (silent) setRefreshing(true);
      try {
        const d = await api.get<DashData>(`/dashboards/${id}`);
        const boardName = new Map(d.boards.map((b) => [b.id, b.name]));
        const groupName = new Map(d.groups.map((g) => [g.id, g.name]));
        d.items = d.items.map((i) => ({ ...i, board_name: boardName.get(i.board_id) ?? i.board_name, group_name: groupName.get(i.group_id) ?? i.group_name }));
        d.groups = [...d.groups].sort((a, b) => a.position - b.position);
        setData(d);
        setError(null);
        setUpdatedAt(Date.now());
        if (d.widgets.some((w) => w.type === "goal")) loadGoals(d.dashboard.workspace_id);
      } catch (e) {
        if (!silent) setError((e as Error).message);
      } finally {
        setRefreshing(false);
      }
    },
    [id, loadGoals],
  );

  useEffect(() => {
    setData(null);
    setGoals(null);
    load();
  }, [load]);

  // auto-refresh every 60s (and keep "updated x ago" fresh)
  useEffect(() => {
    const t = setInterval(() => load(true), 60_000);
    const t2 = setInterval(() => tick((n) => n + 1), 20_000);
    return () => {
      clearInterval(t);
      clearInterval(t2);
    };
  }, [load]);

  const users = useMemo(() => Object.fromEntries((data?.members ?? []).map((m) => [m.id, m])), [data?.members]);
  const vctx = useMemo<ValueContext>(() => ({ users, columns: data?.columns }), [users, data?.columns]);
  const layout = useMemo(() => pack(data?.widgets ?? []), [data?.widgets]);

  if (error) return <EmptyState icon="🔍" title="Dashboard not found">{error}</EmptyState>;
  if (!data) return <PageLoader />;

  const dash = data.dashboard;
  const wsBoards = (tree?.boards ?? []).filter((b) => b.workspace_id === dash.workspace_id && !b.is_template);
  const connected = data.boards;

  const setWidgets = (fn: (ws: Widget[]) => Widget[]) => setData((d) => (d ? { ...d, widgets: fn(d.widgets) } : d));

  const rename = async (name: string) => {
    setData((d) => (d ? { ...d, dashboard: { ...d.dashboard, name } } : d));
    try {
      await api.patch(`/dashboards/${dash.id}`, { name });
      refreshTree().catch(() => undefined);
    } catch (e) {
      toastError(e);
    }
  };

  const setBoards = async (boardIds: string[]) => {
    setData((d) => (d ? { ...d, dashboard: { ...d.dashboard, board_ids: boardIds } } : d));
    try {
      await api.patch(`/dashboards/${dash.id}`, { boardIds });
      await load(true);
    } catch (e) {
      toastError(e);
    }
  };

  const updateWidget = async (wid: string, patch: Partial<Pick<Widget, "title" | "settings" | "x" | "y" | "w" | "h">>) => {
    const cur = data.widgets.find((w) => w.id === wid);
    if (!cur) return;
    const next: Widget = { ...cur, ...patch, settings: patch.settings ? { ...cur.settings, ...patch.settings } : cur.settings };
    setWidgets((ws) => ws.map((w) => (w.id === wid ? next : w)));
    try {
      await api.patch(`/widgets/${wid}`, widgetPayload(next));
    } catch (e) {
      toastError(e);
      load(true);
    }
  };

  /** Apply a new layout: persist only boxes that changed. */
  const applyLayout = (next: Box[]) => {
    const cur = new Map(data.widgets.map((w) => [w.id, w]));
    const changed = next.filter((b) => {
      const w = cur.get(b.id);
      return w && (w.x !== b.x || w.y !== b.y || w.w !== b.w || w.h !== b.h);
    });
    if (!changed.length) return;
    setWidgets((ws) => ws.map((w) => {
      const b = next.find((x) => x.id === w.id);
      return b ? { ...w, x: b.x, y: b.y, w: b.w, h: b.h } : w;
    }));
    Promise.all(changed.map((b) => api.patch(`/widgets/${b.id}`, widgetPayload({ ...cur.get(b.id)!, x: b.x, y: b.y, w: b.w, h: b.h })))).catch((e) => {
      toastError(e);
      load(true);
    });
  };

  const addWidget = async (type: WidgetType, extra: Partial<Widget> = {}) => {
    const def = DEF[type];
    const settings: Settings = { ...defaultSettings(type, data), ...(extra.settings ?? {}) };
    try {
      const w = await api.post<Widget>(`/dashboards/${dash.id}/widgets`, { type, title: extra.title ?? def.label, settings, x: 0, y: 0, w: extra.w ?? def.w, h: extra.h ?? def.h });
      setWidgets((ws) => [...ws, w]);
      if (type === "goal") loadGoals(dash.workspace_id);
      if (type === "goal" || type === "countdown") setEditing(w.id);
      requestAnimationFrame(() => document.getElementById(`widget-${w.id}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
    } catch (e) {
      toastError(e);
    }
  };

  const removeWidget = async (w: Widget) => {
    if (!(await confirmDialog(`Delete the "${w.title || DEF[w.type].label}" widget?`, { danger: true, ok: "Delete" }))) return;
    setWidgets((ws) => ws.filter((x) => x.id !== w.id));
    api.del(`/widgets/${w.id}`).catch((e) => {
      toastError(e);
      load(true);
    });
  };

  const deleteDashboard = async () => {
    if (!(await confirmDialog(`Delete dashboard "${dash.name}"? Boards and their data are not affected.`, { danger: true, ok: "Delete" }))) return;
    try {
      await api.del(`/dashboards/${dash.id}`);
      await refreshTree();
      nav("/");
    } catch (e) {
      toastError(e);
    }
  };

  const narrow = gridW > 0 && gridW < 720;
  const editingWidget = data.widgets.find((w) => w.id === editing) ?? null;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      {/* header */}
      <div className="px-8 pt-6 pb-4 bg-surface border-b border-line-soft">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center text-white shrink-0" style={{ background: "linear-gradient(135deg,#6161ff,#579bfc)" }}>
            <LayoutDashboard size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <InlineEdit value={dash.name} onSave={rename} disabled={ro} className="text-2xl font-bold block" inputClassName="text-2xl font-bold w-full" />
            <div className="text-xs text-fg-3 mt-0.5 flex items-center gap-1.5">
              <span>
                {connected.length} board{connected.length === 1 ? "" : "s"} · {data.items.length} items
              </span>
              <span>·</span>
              <span>Updated {timeAgo(updatedAt)}</span>
              <button className="icon-btn w-6 h-6" onClick={() => load(true)} title="Refresh now" aria-label="Refresh now">
                <RefreshCw size={13} className={cn(refreshing && "animate-spin")} />
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <BoardPicker boards={wsBoards} value={dash.board_ids} onChange={setBoards} disabled={ro} />
            {!ro && <AddWidgetMenu onAdd={addWidget} />}
            {!ro && (
              <Dropdown
                placement="bottom-end"
                trigger={({ toggle, ref }) => (
                  <button ref={ref} className="icon-btn" onClick={toggle} aria-label="Dashboard options">
                    <MoreHorizontal size={18} />
                  </button>
                )}
              >
                {(close) => (
                  <div className="menu">
                    <MenuItem icon={<RefreshCw size={14} />} onClick={() => { close(); load(true); }}>Refresh data</MenuItem>
                    <MenuDivider />
                    <MenuItem danger icon={<Trash2 size={14} />} onClick={() => { close(); deleteDashboard(); }}>Delete dashboard</MenuItem>
                  </div>
                )}
              </Dropdown>
            )}
          </div>
        </div>
        {connected.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mt-3">
            {connected.map((b) => (
              <button key={b.id} className="chip bg-surface-2 text-fg-2 hover:bg-hover" onClick={() => nav(`/boards/${b.id}`)}>
                <span>{b.icon ?? "📋"}</span>
                {b.name}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="px-8 py-6" ref={gridRef}>
        {connected.length === 0 && (
          <div className={cn("card mb-6", data.widgets.length ? "px-5 py-4 flex items-center gap-4" : "")}>
            {data.widgets.length ? (
              <>
                <span className="text-2xl">🔌</span>
                <div className="flex-1 text-sm text-fg-2">Connect boards to feed charts, numbers and lists on this dashboard.</div>
                <BoardPicker boards={wsBoards} value={dash.board_ids} onChange={setBoards} disabled={ro} primary />
              </>
            ) : (
              <EmptyState icon="📊" title="Connect boards to get started" action={<BoardPicker boards={wsBoards} value={dash.board_ids} onChange={setBoards} disabled={ro} primary />}>
                Dashboards pull live data from one or more boards. Pick the boards to include, then add widgets — charts, numbers, battery, workload and more.
              </EmptyState>
            )}
          </div>
        )}

        {data.widgets.length === 0 && connected.length > 0 && (
          <div className="card">
            <EmptyState icon="✨" title="Add your first widget" action={!ro && <AddWidgetMenu onAdd={addWidget} />}>
              Summarise your connected boards with charts, KPIs, status batteries, workloads and due-date lists.
            </EmptyState>
          </div>
        )}

        {data.widgets.length > 0 && (
          <div
            className={narrow ? "flex flex-col gap-4" : "grid"}
            style={narrow ? undefined : { gridTemplateColumns: `repeat(${COLS}, minmax(0, 1fr))`, gridAutoRows: ROW, gap: GAP }}
          >
            {layout.map((box) => {
              const w = data.widgets.find((x) => x.id === box.id);
              if (!w) return null;
              return (
                <WidgetCard
                  key={w.id}
                  widget={w}
                  box={box}
                  narrow={narrow}
                  ro={ro}
                  data={data}
                  goals={goals}
                  users={users}
                  vctx={vctx}
                  meId={me?.id}
                  onEdit={() => setEditing(w.id)}
                  onSave={(p) => updateWidget(w.id, p)}
                  onDelete={() => removeWidget(w)}
                  onDuplicate={() => addWidget(w.type, { title: w.title, settings: w.settings, w: w.w, h: w.h })}
                  onMove={(dir) => applyLayout(moveBox(layout, w.id, dir))}
                  onResize={(size) => applyLayout(pack(layout.map((b) => (b.id === w.id ? { ...b, ...size } : b))))}
                />
              );
            })}
          </div>
        )}
      </div>

      {editingWidget && (
        <WidgetSettingsModal
          widget={editingWidget}
          data={data}
          goals={goals}
          onClose={() => setEditing(null)}
          onSave={(p) => {
            updateWidget(editingWidget.id, p);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function defaultSettings(type: WidgetType, data: DashData): Settings {
  const cols = data.columns;
  switch (type) {
    case "chart": {
      const s = cols.find((c) => c.type === "status");
      return { chartType: "bar", groupByColumnId: s?.id ?? "group", groupByTitle: s?.title, agg: "count" };
    }
    case "battery": {
      const s = cols.find((c) => c.type === "status");
      return { columnId: s?.id, columnTitle: s?.title };
    }
    case "workload": {
      const p = cols.find((c) => c.type === "people");
      return { columnId: p?.id, columnTitle: p?.title };
    }
    case "number":
      return { agg: "count" };
    case "list":
      return { listMode: "both", days: 7, limit: 20 };
    case "text":
      return { text: "### 👋 Welcome\nUse this space for notes, links and team announcements." };
    case "countdown":
      return { date: toISO(new Date(Date.now() + 30 * 86400000)) };
    default:
      return {};
  }
}

// ---------------------------------------------------------------------------------------------
// Header controls
// ---------------------------------------------------------------------------------------------

function BoardPicker({ boards, value, onChange, disabled, primary }: { boards: { id: string; name: string; icon?: string | null }[]; value: string[]; onChange: (ids: string[]) => void; disabled?: boolean; primary?: boolean }) {
  const [q, setQ] = useState("");
  const shown = boards.filter((b) => b.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <Dropdown
      width={280}
      placement="bottom-end"
      trigger={({ toggle, ref }) => (
        <button ref={ref} className={primary ? "btn-primary" : "btn-outline"} onClick={toggle} disabled={disabled}>
          <LayoutDashboard size={15} />
          {value.length ? `${value.length} board${value.length === 1 ? "" : "s"}` : "Connect boards"}
          <ChevronDown size={14} className={primary ? "" : "text-fg-3"} />
        </button>
      )}
    >
      {() => (
        <div className="menu">
          <div className="px-2 pb-1.5">
            <input autoFocus className="input h-8" placeholder="Search boards" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <MenuLabel>Boards in this workspace</MenuLabel>
          <div className="max-h-[300px] overflow-auto">
            {shown.map((b) => {
              const on = value.includes(b.id);
              return (
                <button key={b.id} className="menu-item" role="menuitemcheckbox" aria-checked={on} onClick={() => onChange(on ? value.filter((x) => x !== b.id) : [...value, b.id])}>
                  <span className={cn("w-4 h-4 rounded border flex items-center justify-center shrink-0", on ? "bg-primary border-primary text-white" : "border-line")}>{on && <Check size={12} />}</span>
                  <span>{b.icon ?? "📋"}</span>
                  <span className="truncate">{b.name}</span>
                </button>
              );
            })}
            {!shown.length && <div className="px-3 py-2 text-xs text-fg-3">No boards found</div>}
          </div>
        </div>
      )}
    </Dropdown>
  );
}

function AddWidgetMenu({ onAdd }: { onAdd: (t: WidgetType) => void }) {
  return (
    <Dropdown
      width={300}
      placement="bottom-end"
      trigger={({ toggle, ref }) => (
        <button ref={ref} className="btn-primary" onClick={toggle}>
          <Plus size={15} /> Add widget
        </button>
      )}
    >
      {(close) => (
        <div className="menu">
          <MenuLabel>Widgets</MenuLabel>
          {WIDGET_DEFS.map((d) => (
            <button key={d.type} className="menu-item py-2" onClick={() => { close(); onAdd(d.type); }}>
              <span className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 text-white" style={{ background: d.tint }}>
                {d.icon}
              </span>
              <span className="flex flex-col">
                <span className="font-medium">{d.label}</span>
                <span className="text-xs text-fg-3">{d.description}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </Dropdown>
  );
}

// ---------------------------------------------------------------------------------------------
// Widget card
// ---------------------------------------------------------------------------------------------

interface WidgetEnv {
  widget: Widget;
  data: DashData;
  goals: Goal[] | null;
  users: Record<string, Member>;
  vctx: ValueContext;
  meId?: string;
  scope: Scope;
  /** Pixel height available to the body. */
  bodyH: number;
  onSave: (p: Partial<Pick<Widget, "title" | "settings">>) => void;
  onEdit: () => void;
  ro: boolean;
}

function WidgetCard({
  widget,
  box,
  narrow,
  ro,
  data,
  goals,
  users,
  vctx,
  meId,
  onEdit,
  onSave,
  onDelete,
  onDuplicate,
  onMove,
  onResize,
}: {
  widget: Widget;
  box: Box;
  narrow: boolean;
  ro: boolean;
  data: DashData;
  goals: Goal[] | null;
  users: Record<string, Member>;
  vctx: ValueContext;
  meId?: string;
  onEdit: () => void;
  onSave: (p: Partial<Pick<Widget, "title" | "settings">>) => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onMove: (dir: "up" | "down" | "left" | "right") => void;
  onResize: (s: { w?: number; h?: number }) => void;
}) {
  const scope = useMemo(() => scopeFor(widget, data, meId, vctx), [widget, data, meId, vctx]);
  const height = box.h * ROW + (box.h - 1) * GAP;
  const bodyH = height - 48;
  const def = DEF[widget.type];
  const filterCount = widget.settings.filters?.length ?? 0;
  const env: WidgetEnv = { widget, data, goals, users, vctx, meId, scope, bodyH, onSave, onEdit, ro };
  const boardScoped = !["text", "goal", "countdown"].includes(widget.type);
  const subset = boardScoped && scope.boardIds.length < data.dashboard.board_ids.length;

  return (
    <section
      id={`widget-${widget.id}`}
      aria-label={widget.title || def.label}
      className="card group flex flex-col min-h-0 min-w-0 overflow-hidden"
      style={narrow ? { height } : { gridColumn: `${box.x + 1} / span ${box.w}`, gridRow: `${box.y + 1} / span ${box.h}` }}
    >
      <header className="flex items-center gap-2 px-4 pt-3 pb-1 h-11 shrink-0">
        <span className="w-1.5 h-4 rounded-full shrink-0" style={{ background: def.tint }} />
        <h3 className="font-semibold text-[15px] truncate flex-1 min-w-0" title={widget.title}>
          {widget.title || def.label}
        </h3>
        {(subset || filterCount > 0) && (
          <span className="chip bg-surface-2 text-fg-3 shrink-0" title={`${scope.boardIds.length} board(s)${filterCount ? `, ${filterCount} filter(s)` : ""}`}>
            {filterCount > 0 && <Filter size={11} />}
            {subset ? `${scope.boardIds.length}/${data.dashboard.board_ids.length} boards` : `${filterCount}`}
          </span>
        )}
        {!ro && (
          <div className="flex items-center opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
            <button className="icon-btn w-7 h-7" onClick={onEdit} aria-label="Widget settings" title="Settings">
              <Settings2 size={15} />
            </button>
            <Dropdown
              placement="bottom-end"
              width={220}
              trigger={({ toggle, ref }) => (
                <button ref={ref} className="icon-btn w-7 h-7" onClick={toggle} aria-label="Widget options">
                  <MoreHorizontal size={16} />
                </button>
              )}
            >
              {(close) => (
                <div className="menu">
                  <MenuItem icon={<Settings2 size={14} />} onClick={() => { close(); onEdit(); }}>Settings</MenuItem>
                  <MenuItem icon={<Copy size={14} />} onClick={() => { close(); onDuplicate(); }}>Duplicate</MenuItem>
                  <MenuDivider />
                  <MenuLabel>Width</MenuLabel>
                  <div className="flex gap-1 px-3 pb-1">
                    {WIDTHS.map((s) => (
                      <button key={s.id} className={cn("btn-sm flex-1 rounded-md border", box.w === s.w ? "border-primary bg-primary-soft text-primary font-semibold" : "border-line text-fg-2 hover:bg-hover")} onClick={() => onResize({ w: s.w })}>
                        {s.id}
                      </button>
                    ))}
                  </div>
                  <MenuLabel>Height</MenuLabel>
                  <div className="flex gap-1 px-3 pb-1">
                    {HEIGHTS.map((s) => (
                      <button key={s.id} className={cn("btn-sm flex-1 rounded-md border", box.h === s.h ? "border-primary bg-primary-soft text-primary font-semibold" : "border-line text-fg-2 hover:bg-hover")} onClick={() => onResize({ h: s.h })}>
                        {s.id}
                      </button>
                    ))}
                  </div>
                  <MenuLabel>Move</MenuLabel>
                  <div className="grid grid-cols-4 gap-1 px-3 pb-1.5">
                    {([
                      ["left", <ArrowLeft size={14} />],
                      ["up", <ArrowUp size={14} />],
                      ["down", <ArrowDown size={14} />],
                      ["right", <ArrowRight size={14} />],
                    ] as const).map(([dir, icon]) => (
                      <button key={dir} className="btn-sm rounded-md border border-line text-fg-2 hover:bg-hover flex items-center justify-center" aria-label={`Move ${dir}`} title={`Move ${dir}`} onClick={() => onMove(dir)}>
                        {icon}
                      </button>
                    ))}
                  </div>
                  <MenuDivider />
                  <MenuItem danger icon={<Trash2 size={14} />} onClick={() => { close(); onDelete(); }}>Delete widget</MenuItem>
                </div>
              )}
            </Dropdown>
          </div>
        )}
      </header>
      <div className="flex-1 min-h-0 px-4 pb-4 pt-1">
        <WidgetBody env={env} />
      </div>
    </section>
  );
}

function WidgetBody({ env }: { env: WidgetEnv }) {
  const t = env.widget.type;
  const needsBoards = !["text", "goal", "countdown"].includes(t);
  if (needsBoards && env.scope.boardIds.length === 0) return <Hint>Connect boards to this dashboard to see data here.</Hint>;
  switch (t) {
    case "number":
      return <NumberWidget env={env} />;
    case "chart":
      return <ChartWidget env={env} />;
    case "battery":
      return <BatteryWidget env={env} />;
    case "workload":
      return <WorkloadWidget env={env} />;
    case "list":
      return <ListWidget env={env} />;
    case "text":
      return <TextWidget env={env} />;
    case "goal":
      return <GoalWidget env={env} />;
    case "countdown":
      return <CountdownWidget env={env} />;
    default:
      return <Hint>Unknown widget</Hint>;
  }
}

function Hint({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="h-full flex flex-col items-center justify-center text-center text-sm text-fg-3 gap-2 px-2">
      <span>{children}</span>
      {action}
    </div>
  );
}

function SetupHint({ env, children }: { env: WidgetEnv; children: ReactNode }) {
  return (
    <Hint action={!env.ro && <button className="btn-outline btn-sm" onClick={env.onEdit}><Settings2 size={13} /> Configure</button>}>
      {children}
    </Hint>
  );
}

// ---- number ----
function NumberWidget({ env }: { env: WidgetEnv }) {
  const s = env.widget.settings;
  const col = resolveColumn(s.columnId, s.columnTitle, env.scope.columns, env.data.columns, isNumeric);
  const agg: Agg = col ? (s.agg && s.agg !== "count" ? s.agg : "sum") : "count";
  const value = aggregateValue(env.scope.items, env.scope.columns, col?.id, agg, env.vctx);
  return (
    <NumberTile
      value={value}
      format={columnFormatter(col, agg)}
      label={col ? `${AGG_LABEL[agg]} of ${col.title}` : "Items"}
      sub={`${env.scope.items.length} item${env.scope.items.length === 1 ? "" : "s"} · ${env.scope.boardIds.length} board${env.scope.boardIds.length === 1 ? "" : "s"}`}
    />
  );
}

// ---- chart ----
function ChartWidget({ env }: { env: WidgetEnv }) {
  const s = env.widget.settings;
  const xCol = s.groupByColumnId === "group" ? undefined : resolveColumn(s.groupByColumnId, s.groupByTitle, env.scope.columns, env.data.columns, isGroupable);
  const xKey = xCol?.id ?? "group";
  const yCol = resolveColumn(s.columnId, s.columnTitle, env.scope.columns, env.data.columns, isNumeric);
  const agg: Agg = yCol ? (s.agg && s.agg !== "count" ? s.agg : "sum") : "count";
  const kind: ChartKind = s.chartType ?? "bar";
  const data = useMemo(
    () => aggregate(env.scope.items, env.scope.columns, xKey, yCol?.id, agg, { groups: env.data.groups, users: env.users, ctx: env.vctx }),
    [env.scope, xKey, yCol?.id, agg, env.data.groups, env.users, env.vctx],
  );
  if (!data.length) return <Hint>No items to chart{env.widget.settings.filters?.length ? " with these filters" : ""}.</Hint>;
  const fmt = columnFormatter(yCol, agg);
  const label = `${yCol ? `${AGG_LABEL[agg]} of ${yCol.title}` : "Items"} by ${xCol?.title ?? "group"}`;
  if (kind === "pie" || kind === "donut") return <PieChart data={data} donut={kind === "donut"} format={fmt} ariaLabel={label} centerLabel={yCol ? AGG_LABEL[agg] : "Items"} />;
  if (kind === "line") return <LineChart data={data} format={fmt} ariaLabel={label} />;
  return <BarChart data={data} format={fmt} ariaLabel={label} />;
}

// ---- battery ----
function BatteryWidget({ env }: { env: WidgetEnv }) {
  const s = env.widget.settings;
  const isStatus = (c: Column) => c.type === "status";
  const col = resolveColumn(s.columnId, s.columnTitle, env.scope.columns, env.data.columns, isStatus) ?? env.scope.columns.find(isStatus);
  const data = useMemo(() => (col ? aggregate(env.scope.items, env.scope.columns, col.id, undefined, "count", { emptyLabel: "Blank" }) : []), [col, env.scope]);
  if (!col) return <SetupHint env={env}>Add a Status column to your boards to see a battery.</SetupHint>;
  const total = env.scope.items.length;
  const done = env.scope.items.filter((it) => {
    const c = matchColumn(col, it.board_id, env.scope.columns);
    return !!(c && statusLabel(c, it.vals[c.id])?.done);
  }).length;
  const share = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="h-full flex flex-col justify-center gap-3 min-h-0">
      <div className="flex items-baseline gap-2">
        <span className="text-3xl font-semibold text-fg leading-none">{share}%</span>
        <span className="text-sm text-fg-2">done</span>
        <span className="ml-auto text-xs text-fg-3">
          {done} of {total} items · {col.title}
        </span>
      </div>
      <BatteryBar data={data} ariaLabel={`${col.title} distribution`} legend={env.bodyH > 90} />
    </div>
  );
}

// ---- workload ----
function WorkloadWidget({ env }: { env: WidgetEnv }) {
  const s = env.widget.settings;
  const isPeople = (c: Column) => c.type === "people";
  const col = resolveColumn(s.columnId, s.columnTitle, env.scope.columns, env.data.columns, isPeople) ?? env.scope.columns.find(isPeople);
  const statusCol = env.scope.columns.find((c) => c.type === "status");
  const dark = useIsDark();
  const { data, series } = useMemo(() => {
    if (!col) return { data: [], series: [] };
    if (statusCol) return aggregateStacked(env.scope.items, env.scope.columns, col.id, statusCol.id, undefined, "count", { users: env.users, emptyLabel: undefined });
    return { data: aggregate(env.scope.items, env.scope.columns, col.id, undefined, "count", { users: env.users }), series: [] };
  }, [col, statusCol, env.scope, env.users]);
  if (!col) return <SetupHint env={env}>Add a People column to your boards to see workload.</SetupHint>;
  if (!data.length) return <Hint>No items yet.</Hint>;
  const max = Math.max(1, ...data.map((d) => d.value));
  const pal = seriesPalette(dark);
  let slot = 0;
  const sColors = series.map((x) => x.color ?? pal[Math.min(slot++, pal.length - 1)]!);
  return (
    <div className="h-full flex flex-col min-h-0">
      <ul className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-2" aria-label={`Items per person by ${col.title}`}>
        {data.map((d) => {
          const uid = d.key?.startsWith("p:") ? d.key.slice(2) : undefined;
          const user = uid ? env.users[uid] : undefined;
          return (
            <li key={d.key ?? d.label} className="flex items-center gap-2.5">
              <Avatar user={user ?? null} size={24} />
              <span className="w-24 shrink-0 truncate text-sm text-fg" title={d.label}>
                {d.label}
              </span>
              <div className="flex-1 min-w-0 h-5 flex gap-[2px]" role="img" aria-label={`${d.label}: ${d.value} items`}>
                {series.length ? (
                  series.map((sr, i) => {
                    const v = d.parts?.[sr.key] ?? 0;
                    if (!v) return null;
                    return <div key={sr.key} className="h-full rounded" title={`${sr.label}: ${v}`} style={{ width: `${(v / max) * 100}%`, background: sColors[i] }} />;
                  })
                ) : (
                  <div className="h-full rounded" style={{ width: `${(d.value / max) * 100}%`, background: d.color ?? pal[0] }} />
                )}
              </div>
              <span className="w-8 text-right text-sm font-medium tabular-nums text-fg">{d.value}</span>
            </li>
          );
        })}
      </ul>
      {series.length > 1 && env.bodyH > 140 && (
        <Legend className="pt-2 mt-1 border-t border-line-soft" items={series.map((sr, i) => ({ key: sr.key, label: sr.label, color: sColors[i]! }))} />
      )}
    </div>
  );
}

// ---- list (overdue / due soon) ----
function ListWidget({ env }: { env: WidgetEnv }) {
  const nav = useNavigate();
  const s = env.widget.settings;
  const isDate = (c: Column) => c.type === "date" || c.type === "timeline";
  const rep = resolveColumn(s.columnId, s.columnTitle, env.scope.columns, env.data.columns, isDate);
  const mode = (s.listMode as ListMode | undefined) ?? "both";
  const days = Number(s.days ?? 7) || 7;
  const limit = Number(s.limit ?? 20) || 20;
  const today = todayISO();
  const horizon = toISO(new Date(Date.now() + days * 86400000));
  const rows = useMemo(() => {
    const out: { item: Item; date: string; overdue: boolean }[] = [];
    for (const it of env.scope.items) {
      const col = rep ? matchColumn(rep, it.board_id, env.scope.columns) : env.scope.columns.find((c) => c.board_id === it.board_id && isDate(c));
      if (!col) continue;
      const v = it.vals[col.id];
      const d = col.type === "timeline" ? (v as { to?: string } | null)?.to : (v as { date?: string } | null)?.date;
      if (!d || isDone(it, env.scope.columns)) continue;
      const overdue = d < today;
      if (overdue && mode === "upcoming") continue;
      if (!overdue && (mode === "overdue" || d > horizon)) continue;
      out.push({ item: it, date: d, overdue });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [env.scope, rep, mode, today, horizon]);
  if (!rows.length) return <Hint>🎉 Nothing {mode === "overdue" ? "overdue" : mode === "upcoming" ? `due in the next ${days} days` : "overdue or due soon"}.</Hint>;
  const overdueCount = rows.filter((r) => r.overdue).length;
  return (
    <div className="h-full flex flex-col min-h-0">
      <div className="text-xs text-fg-3 mb-1.5 flex gap-3">
        {overdueCount > 0 && <span className="text-danger font-medium">{overdueCount} overdue</span>}
        {rows.length - overdueCount > 0 && <span>{rows.length - overdueCount} due within {days} days</span>}
      </div>
      <ul className="flex-1 min-h-0 overflow-y-auto -mx-2">
        {rows.slice(0, limit).map(({ item, date, overdue }) => {
          const sc = env.scope.columns.find((c) => c.board_id === item.board_id && c.type === "status");
          const st = sc ? statusLabel(sc, item.vals[sc.id]) : undefined;
          const diff = differenceInCalendarDays(new Date(date + "T00:00:00"), new Date(today + "T00:00:00"));
          return (
            <li key={item.id}>
              <button className="w-full flex items-center gap-2.5 px-2 py-1.5 rounded-md hover:bg-hover text-left" onClick={() => nav(`/boards/${item.board_id}?item=${item.id}`)}>
                <span className="w-2 h-2 rounded-full shrink-0" style={{ background: st?.color ?? "#c4c4c4" }} title={st?.label ?? "No status"} />
                <span className="flex-1 min-w-0">
                  <span className="block text-sm text-fg truncate">{item.name}</span>
                  <span className="block text-[11px] text-fg-3 truncate">
                    {item.board_name}
                    {st ? ` · ${st.label}` : ""}
                  </span>
                </span>
                <span className={cn("chip shrink-0", overdue ? "bg-danger/15 text-danger" : diff === 0 ? "bg-warning/20 text-fg" : "bg-surface-2 text-fg-2")}>
                  {overdue ? `${-diff}d overdue` : diff === 0 ? "Today" : diff === 1 ? "Tomorrow" : fmtDate(date)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {rows.length > limit && <div className="text-[11px] text-fg-3 pt-1">+{rows.length - limit} more</div>}
    </div>
  );
}

// ---- text ----
function TextWidget({ env }: { env: WidgetEnv }) {
  const text = (env.widget.settings.text as string | undefined) ?? "";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  useEffect(() => setDraft(text), [text]);
  if (editing)
    return (
      <div className="h-full flex flex-col gap-2">
        <textarea
          autoFocus
          className="input flex-1 resize-none font-mono text-[13px]"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setDraft(text);
              setEditing(false);
            }
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              env.onSave({ settings: { text: draft } });
              setEditing(false);
            }
          }}
          aria-label="Markdown text"
        />
        <div className="flex justify-end gap-2">
          <button className="btn-ghost btn-sm" onClick={() => { setDraft(text); setEditing(false); }}>Cancel</button>
          <button className="btn-primary btn-sm" onClick={() => { env.onSave({ settings: { text: draft } }); setEditing(false); }}>Save</button>
        </div>
      </div>
    );
  return (
    <div className="h-full overflow-y-auto relative group/text">
      {text ? <Markdown text={text} className="text-sm" /> : <span className="text-fg-3 text-sm">Empty note</span>}
      {!env.ro && (
        <button className="icon-btn w-7 h-7 absolute top-0 right-0 opacity-0 group-hover/text:opacity-100 bg-surface" onClick={() => setEditing(true)} aria-label="Edit text" title="Edit">
          <Pencil size={14} />
        </button>
      )}
    </div>
  );
}

// ---- goal ----
function GoalWidget({ env }: { env: WidgetEnv }) {
  const gid = env.widget.settings.goalId;
  if (!env.goals) return <Hint>Loading goal…</Hint>;
  const goal = env.goals.find((g) => g.id === gid);
  if (!goal) return <SetupHint env={env}>Pick a goal to track its progress here.</SetupHint>;
  const st = GOAL_STATUS[goal.status];
  const owner = goal.owner_id ? env.users[goal.owner_id] : undefined;
  const progress = goal.progress ?? 0;
  const t = goal.target;
  const detail =
    t.kind === "number" ? `${t.current ?? t.start ?? 0} / ${t.target ?? 0}${t.unit ? ` ${t.unit}` : ""}` : t.kind === "boolean" ? (t.current ? "Achieved" : "Not yet") : t.kind === "items" ? "Items done" : "";
  const size = Math.max(64, Math.min(150, env.bodyH - 44));
  return (
    <div className="h-full flex flex-col items-center justify-center gap-2 min-h-0 text-center">
      <ProgressRing value={progress} size={size} color={st.color} sub={detail || undefined} />
      <div className="flex items-center gap-2 max-w-full">
        {owner && <Avatar user={owner} size={20} />}
        <span className="text-sm font-medium truncate" title={goal.title}>{goal.title}</span>
      </div>
      <div className="flex items-center gap-2 text-xs">
        <span className="chip text-white" style={{ background: st.color }}>
          {st.label}
        </span>
        {goal.due_date && <span className="text-fg-3">Due {fmtDate(goal.due_date)}</span>}
      </div>
    </div>
  );
}

// ---- countdown ----
function CountdownWidget({ env }: { env: WidgetEnv }) {
  const date = env.widget.settings.date;
  if (!date) return <SetupHint env={env}>Pick a date to count down to.</SetupHint>;
  const diff = differenceInCalendarDays(new Date(date + "T00:00:00"), new Date(todayISO() + "T00:00:00"));
  const sub = `${fmtDate(date, { weekday: "short", month: "short", day: "numeric" })}`;
  if (diff === 0) return <NumberTile value="Today! 🎉" sub={sub} />;
  return <NumberTile value={Math.abs(diff)} label={diff > 0 ? (Math.abs(diff) === 1 ? "day to go" : "days to go") : Math.abs(diff) === 1 ? "day ago" : "days ago"} sub={sub} accent={diff > 0 ? "#0086c0" : "#9699a6"} />;
}

// ---------------------------------------------------------------------------------------------
// Settings modal
// ---------------------------------------------------------------------------------------------

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-fg-3 mt-1">{hint}</span>}
    </label>
  );
}

function WidgetSettingsModal({ widget, data, goals, onClose, onSave }: { widget: Widget; data: DashData; goals: Goal[] | null; onClose: () => void; onSave: (p: { title: string; settings: Settings }) => void }) {
  const [title, setTitle] = useState(widget.title);
  const [s, setS] = useState<Settings>({ ...widget.settings });
  const set = (p: Settings) => setS((cur) => ({ ...cur, ...p }));
  const t = widget.type;
  const boardScoped = !["text", "goal", "countdown"].includes(t);
  const connected = data.boards;
  const chosen = (s.boardIds ?? []).filter((b) => data.dashboard.board_ids.includes(b));
  const scopeIds = chosen.length ? chosen : data.dashboard.board_ids;
  const scopeCols = data.columns.filter((c) => scopeIds.includes(c.board_id) && !c.is_subitem);
  const numCols = columnOptions(scopeCols, isNumeric);
  const grpCols = columnOptions(scopeCols, isGroupable);
  const statusCols = columnOptions(scopeCols, (c) => c.type === "status");
  const peopleCols = columnOptions(scopeCols, (c) => c.type === "people");
  const dateCols = columnOptions(scopeCols, (c) => c.type === "date" || c.type === "timeline");
  const colPick = (key: "columnId" | "groupByColumnId", titleKey: "columnTitle" | "groupByTitle", list: Column[]) => (id: string) => {
    const c = list.find((x) => x.id === id);
    set({ [key]: id || undefined, [titleKey]: c?.title });
  };
  const cur = (key: "columnId" | "groupByColumnId", titleKey: "columnTitle" | "groupByTitle", list: Column[]) => {
    const v = s[key];
    if (v === "group") return "group";
    return resolveColumn(v, s[titleKey], list, data.columns, () => true)?.id ?? "";
  };
  const goalOptions = (goals ?? data.goals).slice().sort((a, b) => (a.parent_id ? 1 : 0) - (b.parent_id ? 1 : 0) || a.title.localeCompare(b.title));

  return (
    <Modal
      open
      onClose={onClose}
      width={560}
      title={
        <span className="flex items-center gap-2">
          <span className="w-7 h-7 rounded-lg flex items-center justify-center text-white" style={{ background: DEF[t].tint }}>
            {DEF[t].icon}
          </span>
          {DEF[t].label} settings
        </span>
      }
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={() => onSave({ title: title.trim() || DEF[t].label, settings: s })}>Save</button>
        </>
      }
    >
      <div className="space-y-4 pt-1">
        <Field label="Title">
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={DEF[t].label} />
        </Field>

        {boardScoped && (
          <Field label="Boards" hint="None selected = all boards connected to this dashboard.">
            <div className="flex flex-wrap gap-1.5">
              {connected.map((b) => {
                const on = chosen.includes(b.id);
                return (
                  <button
                    type="button"
                    key={b.id}
                    aria-pressed={on}
                    className={cn("chip border", on ? "bg-primary-soft border-primary text-primary" : "border-line text-fg-2 hover:bg-hover")}
                    onClick={() => set({ boardIds: on ? chosen.filter((x) => x !== b.id) : [...chosen, b.id] })}
                  >
                    {on && <Check size={12} />}
                    {b.icon ?? "📋"} {b.name}
                  </button>
                );
              })}
              {!connected.length && <span className="text-xs text-fg-3">No boards connected yet.</span>}
            </div>
          </Field>
        )}

        {t === "chart" && (
          <>
            <Field label="Chart type">
              <div className="inline-flex rounded-lg border border-line p-0.5">
                {(["bar", "pie", "donut", "line"] as const).map((k) => (
                  <button type="button" key={k} className={cn("h-7 px-3 rounded-md text-sm capitalize", (s.chartType ?? "bar") === k ? "bg-primary-soft text-primary font-medium" : "text-fg-2 hover:bg-hover")} onClick={() => set({ chartType: k })}>
                    {k}
                  </button>
                ))}
              </div>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Group by (X-axis)">
                <select className="input" value={cur("groupByColumnId", "groupByTitle", grpCols) || "group"} onChange={(e) => colPick("groupByColumnId", "groupByTitle", grpCols)(e.target.value)}>
                  <option value="group">Group</option>
                  {grpCols.map((c) => (
                    <option key={c.id} value={c.id}>{c.title}</option>
                  ))}
                </select>
              </Field>
              <MeasureFields s={s} set={set} numCols={numCols} cur={cur("columnId", "columnTitle", numCols)} onPick={colPick("columnId", "columnTitle", numCols)} />
            </div>
          </>
        )}

        {t === "number" && (
          <div className="grid grid-cols-2 gap-3">
            <MeasureFields s={s} set={set} numCols={numCols} cur={cur("columnId", "columnTitle", numCols)} onPick={colPick("columnId", "columnTitle", numCols)} withMinMax />
          </div>
        )}

        {t === "battery" && (
          <Field label="Status column">
            <select className="input" value={cur("columnId", "columnTitle", statusCols)} onChange={(e) => colPick("columnId", "columnTitle", statusCols)(e.target.value)}>
              <option value="">First status column</option>
              {statusCols.map((c) => (
                <option key={c.id} value={c.id}>{c.title}</option>
              ))}
            </select>
          </Field>
        )}

        {t === "workload" && (
          <Field label="People column">
            <select className="input" value={cur("columnId", "columnTitle", peopleCols)} onChange={(e) => colPick("columnId", "columnTitle", peopleCols)(e.target.value)}>
              <option value="">First people column</option>
              {peopleCols.map((c) => (
                <option key={c.id} value={c.id}>{c.title}</option>
              ))}
            </select>
          </Field>
        )}

        {t === "list" && (
          <>
            <Field label="Date column">
              <select className="input" value={cur("columnId", "columnTitle", dateCols)} onChange={(e) => colPick("columnId", "columnTitle", dateCols)(e.target.value)}>
                <option value="">First date column on each board</option>
                {dateCols.map((c) => (
                  <option key={c.id} value={c.id}>{c.title}</option>
                ))}
              </select>
            </Field>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Show">
                <select className="input" value={(s.listMode as string) ?? "both"} onChange={(e) => set({ listMode: e.target.value })}>
                  <option value="both">Overdue & upcoming</option>
                  <option value="overdue">Overdue only</option>
                  <option value="upcoming">Upcoming only</option>
                </select>
              </Field>
              <Field label="Days ahead">
                <input type="number" min={1} max={365} className="input" value={Number(s.days ?? 7)} onChange={(e) => set({ days: Math.max(1, Number(e.target.value) || 7) })} />
              </Field>
              <Field label="Max items">
                <input type="number" min={1} max={200} className="input" value={Number(s.limit ?? 20)} onChange={(e) => set({ limit: Math.max(1, Number(e.target.value) || 20) })} />
              </Field>
            </div>
          </>
        )}

        {t === "text" && (
          <Field label="Text (Markdown)">
            <textarea className="input min-h-[160px] font-mono text-[13px]" value={(s.text as string) ?? ""} onChange={(e) => set({ text: e.target.value })} />
          </Field>
        )}

        {t === "goal" && (
          <Field label="Goal" hint={goalOptions.length ? undefined : "No goals yet — create one on the Goals page."}>
            <select className="input" value={s.goalId ?? ""} onChange={(e) => {
              const g = goalOptions.find((x) => x.id === e.target.value);
              set({ goalId: e.target.value || undefined });
              if (g && (!title || title === DEF.goal.label)) setTitle(g.title);
            }}>
              <option value="">Choose a goal…</option>
              {goalOptions.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.parent_id ? "↳ " : ""}
                  {g.title}
                </option>
              ))}
            </select>
          </Field>
        )}

        {t === "countdown" && (
          <Field label="Count down to">
            <input type="date" className="input" value={s.date ?? ""} onChange={(e) => set({ date: e.target.value || undefined })} />
          </Field>
        )}

        {(t === "number" || t === "chart" || t === "battery" || t === "workload" || t === "list") && (
          <FiltersEditor rules={s.filters ?? []} columns={scopeCols} members={data.members} onChange={(filters) => set({ filters })} />
        )}
      </div>
    </Modal>
  );
}

function MeasureFields({ s, set, numCols, cur, onPick, withMinMax }: { s: Settings; set: (p: Settings) => void; numCols: Column[]; cur: string; onPick: (id: string) => void; withMinMax?: boolean }) {
  const aggs: Agg[] = withMinMax ? ["sum", "avg", "min", "max"] : ["sum", "avg"];
  return (
    <>
      <Field label="Measure">
        <select className="input" value={cur} onChange={(e) => { onPick(e.target.value); if (e.target.value && (!s.agg || s.agg === "count")) set({ agg: "sum" }); if (!e.target.value) set({ agg: "count" }); }}>
          <option value="">Count items</option>
          {numCols.map((c) => (
            <option key={c.id} value={c.id}>{c.title}</option>
          ))}
        </select>
      </Field>
      {cur && (
        <Field label="Aggregation">
          <select className="input" value={s.agg && s.agg !== "count" ? s.agg : "sum"} onChange={(e) => set({ agg: e.target.value as Agg })}>
            {aggs.map((a) => (
              <option key={a} value={a}>{AGG_LABEL[a]}</option>
            ))}
          </select>
        </Field>
      )}
    </>
  );
}

const FILTERABLE: Column["type"][] = ["status", "people", "dropdown", "tags", "checkbox", "text", "numbers", "date"];

function FiltersEditor({ rules, columns, members, onChange }: { rules: FilterRule[]; columns: Column[]; members: Member[]; onChange: (r: FilterRule[]) => void }) {
  const cols = columnOptions(columns, (c) => FILTERABLE.includes(c.type));
  const update = (i: number, p: Partial<FilterRule>) => onChange(rules.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <div>
      <span className="label flex items-center gap-1.5">
        <Filter size={12} /> Filters
      </span>
      <div className="space-y-2">
        {rules.map((r, i) => {
          const col = cols.find((c) => c.id === r.columnId) ?? columns.find((c) => c.id === r.columnId);
          const ops = opsFor(col);
          const needsValue = !["empty", "not_empty", "me"].includes(r.op);
          return (
            <div key={i} className="flex items-center gap-2">
              <select className="input h-8 flex-1 min-w-0" value={r.columnId} aria-label="Filter column" onChange={(e) => update(i, { columnId: e.target.value, op: opsFor(cols.find((c) => c.id === e.target.value))[0]!.id, value: undefined })}>
                <option value="name">Item name</option>
                {cols.map((c) => (
                  <option key={c.id} value={c.id}>{c.title}</option>
                ))}
              </select>
              <select className="input h-8 w-32 shrink-0" value={r.op} aria-label="Filter operator" onChange={(e) => update(i, { op: e.target.value as FilterRule["op"] })}>
                {ops.map((o) => (
                  <option key={o.id} value={o.id}>{o.label}</option>
                ))}
              </select>
              {needsValue ? <FilterValue col={col} rule={r} members={members} onChange={(value) => update(i, { value })} /> : <span className="flex-1" />}
              <button type="button" className="icon-btn w-8 h-8 shrink-0" aria-label="Remove filter" onClick={() => onChange(rules.filter((_, j) => j !== i))}>
                <X size={14} />
              </button>
            </div>
          );
        })}
      </div>
      <button type="button" className="btn-ghost btn-sm mt-2 text-primary" onClick={() => {
        const c = cols[0];
        onChange([...rules, { columnId: c?.id ?? "name", op: opsFor(c)[0]!.id }]);
      }}>
        <Plus size={13} /> Add filter
      </button>
    </div>
  );
}

function opsFor(col: Column | undefined): { id: FilterRule["op"]; label: string }[] {
  if (!col) return [{ id: "contains", label: "contains" }, { id: "not_contains", label: "doesn't contain" }, { id: "is", label: "is" }];
  switch (col.type) {
    case "status":
    case "dropdown":
    case "tags":
      return [{ id: "is", label: "is" }, { id: "is_not", label: "is not" }, { id: "empty", label: "is empty" }, { id: "not_empty", label: "is not empty" }];
    case "people":
      return [{ id: "is", label: "is" }, { id: "is_not", label: "is not" }, { id: "me", label: "is me" }, { id: "empty", label: "is empty" }, { id: "not_empty", label: "is not empty" }];
    case "checkbox":
      return [{ id: "not_empty", label: "is checked" }, { id: "empty", label: "is unchecked" }];
    case "numbers":
      return [{ id: "gt", label: "greater than" }, { id: "lt", label: "less than" }, { id: "empty", label: "is empty" }, { id: "not_empty", label: "is not empty" }];
    case "date":
      return [{ id: "before", label: "before" }, { id: "after", label: "after" }, { id: "empty", label: "is empty" }, { id: "not_empty", label: "is not empty" }];
    default:
      return [{ id: "contains", label: "contains" }, { id: "not_contains", label: "doesn't contain" }, { id: "is", label: "is" }, { id: "empty", label: "is empty" }, { id: "not_empty", label: "is not empty" }];
  }
}

function FilterValue({ col, rule, members, onChange }: { col: Column | undefined; rule: FilterRule; members: Member[]; onChange: (v: unknown) => void }) {
  const v = arr(rule.value)[0] ?? "";
  if (col?.type === "status" || col?.type === "dropdown" || col?.type === "tags" || col?.type === "people") {
    const opts = col.type === "status" ? (col.settings.labels ?? []).map((l) => ({ id: l.id, label: l.label })) : col.type === "people" ? members.map((m) => ({ id: m.id, label: m.name })) : (col.settings.options ?? []).map((o) => ({ id: o.id, label: o.label }));
    return (
      <select className="input h-8 flex-1 min-w-0" value={v} aria-label="Filter value" onChange={(e) => onChange(e.target.value ? [e.target.value] : undefined)}>
        <option value="">Choose…</option>
        {opts.map((o) => (
          <option key={o.id} value={o.id}>{o.label}</option>
        ))}
      </select>
    );
  }
  if (col?.type === "date")
    return (
      <select className="input h-8 flex-1 min-w-0" value={v} aria-label="Filter value" onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose…</option>
        <option value="today">Today</option>
        <option value="tomorrow">Tomorrow</option>
        <option value="yesterday">Yesterday</option>
        <option value="next_week">In a week</option>
      </select>
    );
  return <input className="input h-8 flex-1 min-w-0" value={v} aria-label="Filter value" type={col?.type === "numbers" ? "number" : "text"} onChange={(e) => onChange(e.target.value)} />;
}
