// Portfolio roll-up for the workspace dashboard: per-board health, completion, schedule and
// owners, workload per person, and a weekly created/done series for the burn-up chart.
// Pure functions over already-loaded rows, so they're easy to test.
import type { Column, Item } from "../../shared/types";
import { statusLabel } from "../../shared/columns";

export type Health = "critical" | "at_risk" | "on_track" | "complete" | "empty";

export interface BoardRollup {
  id: string;
  name: string;
  icon: string | null;
  folder: string | null;
  itemNoun: string;
  updatedAt: number;
  total: number;
  done: number;
  open: number;
  stuck: number;
  overdue: number;
  dueSoon: number; // open, due in the next 7 days
  unassigned: number; // open, on a board with an owner column, nobody assigned
  start: string | null; // earliest date on the board (YYYY-MM-DD)
  end: string | null; // latest date on the board
  nextMilestone: { itemId: string; name: string; date: string } | null;
  people: string[]; // user ids, most open assignments first
  health: Health;
}

export interface Portfolio {
  today: string;
  boards: BoardRollup[];
  people: { userId: string; open: number; overdue: number }[];
  weekly: { week: string; created: number; done: number }[]; // week = Monday, oldest first
  totals: { items: number; done: number; open: number; stuck: number; overdue: number; dueSoon: number; assignedOpen: number; ownedOpen: number };
}

interface BoardRow { id: string; name: string; icon: string | null; folder: string | null; item_noun: string; updated_at: number }

const DAY = 86400000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const monday = (t: number) => {
  const d = new Date(t);
  const wd = (d.getUTCDay() + 6) % 7;
  return iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - wd));
};

const isPriority = (c: Column) => /priorit|severity|urgency/i.test(c.title);
const isStuckLabel = (l: { id: string; label: string; color: string }) =>
  l.id === "stuck" || /stuck|blocked|on hold/i.test(l.label) || ["#df2f4a", "#e2445c", "#bb3354"].includes(l.color.toLowerCase());

/** The status column that tracks progress: has a "done" label and isn't a priority column. */
export function progressColumn(cols: Column[]) {
  const status = cols.filter((c) => c.type === "status" && !c.is_subitem);
  return status.find((c) => !isPriority(c) && c.settings.labels?.some((l) => l.done)) ?? status.find((c) => !isPriority(c)) ?? null;
}

function datesOf(item: Item, cols: Column[]) {
  const out: { start?: string; due?: string } = {};
  for (const c of cols) {
    const v = item.vals[c.id] as { date?: string; from?: string; to?: string } | null | undefined;
    if (!v) continue;
    if (c.type === "timeline") {
      if (v.from && (!out.start || v.from < out.start)) out.start = v.from;
      if (v.to && (!out.due || v.to > out.due)) out.due = v.to;
    } else if (c.type === "date" && v.date) {
      const d = v.date.slice(0, 10);
      if (!out.due || d > out.due) out.due = d;
      if (!out.start || d < out.start) out.start = d;
    }
  }
  return out;
}

export function healthOf(b: Pick<BoardRollup, "total" | "open" | "stuck" | "overdue">): Health {
  if (!b.total) return "empty";
  if (!b.open) return "complete";
  const risk = b.stuck + b.overdue;
  if (risk >= 3 || (risk >= 2 && risk / b.open > 0.25)) return "critical";
  if (risk > 0) return "at_risk";
  return "on_track";
}

/**
 * @param doneAt item id → when its progress status last changed to a "done" label (from activity)
 */
export function rollup(boards: BoardRow[], columns: Column[], items: Item[], doneAt: Map<string, number>, now = Date.now(), weeks = 8): Portfolio {
  const today = iso(now);
  const soon = iso(now + 7 * DAY);
  const colsByBoard = new Map<string, Column[]>();
  for (const c of columns) (colsByBoard.get(c.board_id) ?? colsByBoard.set(c.board_id, []).get(c.board_id)!).push(c);

  const people = new Map<string, { open: number; overdue: number }>();
  const firstWeek = monday(now - (weeks - 1) * 7 * DAY);
  const weekly = new Map<string, { created: number; done: number }>();
  for (let i = 0; i < weeks; i++) weekly.set(monday(now - (weeks - 1 - i) * 7 * DAY), { created: 0, done: 0 });
  const totals = { items: 0, done: 0, open: 0, stuck: 0, overdue: 0, dueSoon: 0, assignedOpen: 0, ownedOpen: 0 };

  const rolled: BoardRollup[] = boards.map((b) => {
    const cols = (colsByBoard.get(b.id) ?? []).filter((c) => !c.is_subitem);
    const prog = progressColumn(cols);
    const dateCols = cols.filter((c) => c.type === "date" || c.type === "timeline");
    const peopleCols = cols.filter((c) => c.type === "people");
    const r: BoardRollup = {
      id: b.id, name: b.name, icon: b.icon, folder: b.folder, itemNoun: b.item_noun, updatedAt: b.updated_at,
      total: 0, done: 0, open: 0, stuck: 0, overdue: 0, dueSoon: 0, unassigned: 0, start: null, end: null, nextMilestone: null, people: [], health: "empty",
    };
    const boardPeople = new Map<string, number>();
    for (const it of items) {
      if (it.board_id !== b.id || it.parent_id) continue;
      r.total++;
      const label = prog ? statusLabel(prog, it.vals[prog.id]) : undefined;
      const done = !!label?.done;
      const { start, due } = datesOf(it, dateCols);
      if (start && (!r.start || start < r.start)) r.start = start;
      if (due && (!r.end || due > r.end)) r.end = due;
      const ids = new Set(peopleCols.flatMap((c) => (it.vals[c.id] as { ids?: string[] } | null)?.ids ?? []));
      const created = monday(it.created_at);
      if (created >= firstWeek) weekly.get(created)!.created++;
      if (done) {
        r.done++;
        const wk = monday(doneAt.get(it.id) ?? it.updated_at);
        if (wk >= firstWeek) weekly.get(wk)!.done++;
        continue;
      }
      r.open++;
      const late = !!due && due < today;
      if (label && isStuckLabel(label)) r.stuck++;
      if (late) r.overdue++;
      if (due && due >= today && due <= soon) r.dueSoon++;
      if (due && due >= today && (!r.nextMilestone || due < r.nextMilestone.date)) r.nextMilestone = { itemId: it.id, name: it.name, date: due };
      if (peopleCols.length) {
        totals.ownedOpen++;
        if (ids.size) totals.assignedOpen++;
        else r.unassigned++;
      }
      for (const u of ids) {
        boardPeople.set(u, (boardPeople.get(u) ?? 0) + 1);
        const p = people.get(u) ?? { open: 0, overdue: 0 };
        p.open++;
        if (late) p.overdue++;
        people.set(u, p);
      }
    }
    // people with any assignment on the board (including done work), busiest first
    for (const it of items) {
      if (it.board_id !== b.id || it.parent_id) continue;
      for (const c of peopleCols) for (const u of (it.vals[c.id] as { ids?: string[] } | null)?.ids ?? []) if (!boardPeople.has(u)) boardPeople.set(u, 0);
    }
    r.people = [...boardPeople.entries()].sort((a, b) => b[1] - a[1]).map(([u]) => u);
    r.health = healthOf(r);
    totals.items += r.total;
    totals.done += r.done;
    totals.open += r.open;
    totals.stuck += r.stuck;
    totals.overdue += r.overdue;
    totals.dueSoon += r.dueSoon;
    return r;
  });

  return {
    today,
    boards: rolled,
    people: [...people.entries()].map(([userId, p]) => ({ userId, ...p })).sort((a, b) => b.open - a.open),
    weekly: [...weekly.entries()].map(([week, v]) => ({ week, ...v })),
    totals,
  };
}
