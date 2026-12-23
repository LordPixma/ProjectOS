// Plain-language view of boards and items, shared by the public API (/api/v1) and the MCP connector:
// column titles and label text instead of internal ids, with clear errors when something doesn't match.
import type { AuthUser, Env } from "../env";
import type { Board, Column, Group, Item } from "../../shared/types";
import { COLUMN_TYPE_MAP, GROUP_COLORS, isComputed, isOverdue, newId, statusLabel, valueToText, type ValueContext } from "../../shared/columns";
import { withComputed } from "../../shared/derived";
import { appOrigin } from "../oauth";

export type Json = Record<string, unknown>;
export type ApiCall = <T = Json>(method: string, path: string, body?: unknown) => Promise<T>;

export interface Person { id: string; name: string; email: string }
export interface Bundle {
  board: Board;
  groups: Group[];
  columns: Column[];
  items: Item[];
  members: Person[];
  related: Record<string, { id: string; name: string; board_id: string; vals: Json }>;
  relatedColumns: Column[];
}

/** Something the caller can fix (bad label, missing item, no permission). The message is shown to them. */
export class PlainError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export const COLUMN_KINDS = ["status", "people", "date", "timeline", "text", "long_text", "numbers", "dropdown", "tags", "checkbox", "link", "email", "phone", "rating", "location"] as const;

/** Runs a request through the app's own routes as `user`. */
export type Dispatch = (req: Request, user: AuthUser) => Promise<Response>;

/** The app's internal REST API, called as the signed-in user so permissions, realtime and automations all apply. */
export function internalApi(env: Env, me: AuthUser, dispatch: Dispatch) {
  const send = async (method: string, path: string, body?: unknown) => {
    // an id of ".." would point the request at a different route
    if (/(^|\/)\.{1,2}(\/|\?|$)/.test(path)) throw new PlainError("Not found", 404);
    const init: RequestInit = body === undefined ? {} : body instanceof FormData ? { body } : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } };
    const res = await dispatch(new Request(`${appOrigin(env)}/api${path}`, { method, ...init }), me);
    if (res.ok) return res;
    const { error } = (await res.json().catch(() => ({}))) as { error?: string };
    throw res.status < 500 ? new PlainError(error ?? `Daywin refused the request (${res.status}).`, res.status) : new Error(`${method} ${path} → ${res.status}`);
  };
  const call: ApiCall = async <T>(method: string, path: string, body?: unknown) => (await send(method, path, body)).json() as Promise<T>;
  return { send, call };
}

// ---- Reading -----------------------------------------------------------------

export const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function describeItem(origin: string, b: Bundle, item: Item) {
  const ctx: ValueContext = { users: Object.fromEntries(b.members.map((m) => [m.id, { name: m.name }])), related: b.related, columns: b.columns, relatedColumns: b.relatedColumns };
  const full = withComputed(item, b.columns, ctx);
  const values: Record<string, string> = {};
  for (const c of b.columns) {
    const text = valueToText(c, full.vals[c.id], full, ctx);
    if (text) values[c.title] = text;
  }
  return {
    id: item.id,
    name: item.name,
    group: b.groups.find((g) => g.id === item.group_id)?.name,
    ...(item.parent_id ? { parent_item_id: item.parent_id } : {}),
    values,
    ...(b.columns.some((c) => isOverdue(c, item.vals[c.id], item, b.columns)) ? { overdue: true } : {}),
    ...(item.update_count ? { comments: item.update_count } : {}),
    url: `${origin}/boards/${b.board.id}?item=${item.id}`,
  };
}

export function describeBoard(origin: string, b: Bundle) {
  return {
    id: b.board.id,
    name: b.board.name,
    description: b.board.description || undefined,
    workspace_id: b.board.workspace_id,
    url: `${origin}/boards/${b.board.id}`,
    groups: b.groups.map((g) => ({ id: g.id, name: g.name, items: b.items.filter((i) => i.group_id === g.id && !i.parent_id).length })),
    columns: b.columns.map((c) => ({
      title: c.title,
      type: c.type,
      ...(c.settings.labels ? { labels: c.settings.labels.map((l) => (l.done ? `${l.label} (counts as done)` : l.label)) } : {}),
      ...(c.settings.options?.length ? { options: c.settings.options.map((o) => o.label) } : {}),
      ...(isComputed(c.type) ? { read_only: true } : {}),
    })),
    people: b.members.map((m) => ({ name: m.name, email: m.email })),
  };
}

export interface ItemFilter { search?: string; group?: string; person?: string; where?: Record<string, string>; overdue?: boolean; include_subitems?: boolean; updated_since?: number; sort?: string }

/** Filters and sorts a board's items. Without `sort` they keep the order shown on the board. */
export function filterItems(b: Bundle, f: ItemFilter, me: AuthUser): Item[] {
  const group = f.group ? findGroup(b, f.group).id : undefined;
  const person = f.person ? findPerson(b, f.person, me) : undefined;
  const people = b.columns.filter((c) => c.type === "people");
  const where = Object.entries(f.where ?? {}).map(([t, v]) => [findColumn(b, t).title, v] as const);
  const groupOrder = new Map(b.groups.map((g, i) => [g.id, i]));
  const needText = where.length > 0 || !!f.search || !!f.overdue;
  const hits = b.items.filter((i) => {
    if (!f.include_subitems && i.parent_id) return false;
    if (group && i.group_id !== group) return false;
    if (f.updated_since && i.updated_at < f.updated_since) return false;
    if (person && !people.some((c) => (i.vals[c.id] as { ids?: string[] } | null)?.ids?.includes(person))) return false;
    if (!needText) return true;
    const text = describeItem("", b, i);
    if (f.overdue && !text.overdue) return false;
    if (!where.every(([t, v]) => same(text.values[t] ?? "", v))) return false;
    const q = f.search?.toLowerCase();
    return !q || [i.name, ...Object.values(text.values)].some((s) => s.toLowerCase().includes(q));
  });
  const key = f.sort?.replace(/^-/, "") as "name" | "created_at" | "updated_at" | undefined;
  const dir = f.sort?.startsWith("-") ? -1 : 1;
  return hits.sort((x, y) =>
    key === "name" ? dir * x.name.localeCompare(y.name) : key ? dir * (x[key] - y[key]) : (groupOrder.get(x.group_id) ?? 0) - (groupOrder.get(y.group_id) ?? 0) || x.position - y.position,
  );
}

// ---- Writing -----------------------------------------------------------------

export function findColumn(b: Bundle, title: string) {
  const col = b.columns.find((c) => c.id === title) ?? b.columns.find((c) => same(c.title, title));
  if (!col) throw new PlainError(`There's no column called "${title}" on this board. Columns: ${b.columns.map((c) => c.title).join(", ")}.`);
  return col;
}

export function findGroup(b: Bundle, name: string) {
  const g = b.groups.find((x) => x.id === name) ?? b.groups.find((x) => same(x.name, name));
  if (!g) throw new PlainError(`There's no group called "${name}" on this board. Groups: ${b.groups.map((x) => x.name).join(", ")}.`);
  return g;
}

export function findPerson(b: Bundle, who: string, me: AuthUser) {
  if (same(who, "me")) return me.id;
  const exact = b.members.filter((m) => m.id === who || same(m.email, who) || same(m.name, who));
  const hits = exact.length ? exact : b.members.filter((m) => m.name.toLowerCase().split(/\s+/).includes(who.trim().toLowerCase()));
  if (hits.length === 1) return hits[0].id;
  const list = (hits.length ? hits : b.members).map((m) => `${m.name} <${m.email}>`).join(", ");
  throw new PlainError(hits.length ? `"${who}" matches several people: ${list}. Use an email.` : `Nobody called "${who}" can be assigned on this board. People: ${list}.`);
}

/** "a, b", ["a", "b"] or [{ id }, { email }] → list of strings, so values read from the API can be sent back as they are. */
const asList = (v: unknown) =>
  (Array.isArray(v) ? v : typeof v === "object" ? [v] : String(v).split(","))
    .map((x) => {
      const o = x as { id?: string; email?: string; name?: string } | null;
      return String(o && typeof o === "object" ? (o.id ?? o.email ?? o.name ?? "") : x).trim();
    })
    .filter(Boolean);

function asDate(v: unknown, title: string) {
  const s = String(v).trim();
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/.exec(s);
  const day = m && new Date(`${m[1]}T00:00:00Z`);
  if (!m || !day || isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== m[1]) throw new PlainError(`"${s}" isn't a valid date for ${title}. Use YYYY-MM-DD.`);
  return { date: m[1], ...(m[2] ? { time: m[2] } : {}) };
}

/** Plain value from Claude → stored column value. Unknown labels and people are errors, never silently dropped. */
export function toStored(b: Bundle, col: Column, v: unknown, me: AuthUser, newTags: Set<Column>): unknown {
  if (v === null || v === "" || (Array.isArray(v) && !v.length)) return null;
  switch (col.type) {
    case "status": {
      const l = col.settings.labels?.find((x) => x.label && same(x.label, String(v)));
      if (!l) throw new PlainError(`"${v}" isn't a label of ${col.title}. Labels: ${(col.settings.labels ?? []).map((x) => x.label).filter(Boolean).join(", ")}.`);
      return { label: l.id };
    }
    case "dropdown":
    case "tags":
      return {
        ids: asList(v).map((label) => {
          let o = col.settings.options?.find((x) => same(x.label, label));
          if (!o && col.type === "tags") {
            const options = (col.settings.options ??= []);
            o = { id: newId("o", 5), label, color: GROUP_COLORS[options.length % GROUP_COLORS.length] };
            options.push(o);
            newTags.add(col);
          }
          if (!o) throw new PlainError(`"${label}" isn't an option of ${col.title}. Options: ${(col.settings.options ?? []).map((x) => x.label).join(", ") || "none yet"}.`);
          return o.id;
        }),
      };
    case "people":
      return { ids: [...new Set(asList(v).map((who) => findPerson(b, who, me)))] };
    case "date":
      return asDate(typeof v === "object" ? (v as { date?: string }).date : v, col.title);
    case "timeline": {
      const t = typeof v === "object" ? (v as { from?: string; to?: string }) : { from: String(v).split(/\s*(?:→|\/|\bto\b)\s*/)[0], to: String(v).split(/\s*(?:→|\/|\bto\b)\s*/)[1] };
      const from = asDate(t.from, col.title).date;
      const to = asDate(t.to ?? t.from, col.title).date;
      if (to < from) throw new PlainError(`${col.title}: the end date is before the start date.`);
      return { from, to };
    }
    case "numbers":
    case "rating": {
      const n = typeof v === "number" ? v : Number(String(v).replace(/[^0-9.-]/g, "") || NaN);
      if (!isFinite(n)) throw new PlainError(`"${v}" isn't a number for ${col.title}.`);
      return n;
    }
    case "checkbox":
      return { checked: v === true || /^(true|yes|1|done)$/i.test(String(v)) };
    case "link":
      return plainLink(v);
    case "location":
      return { address: String(v) };
    case "board_relation":
    case "dependency":
      return { ids: asList(v) };
    case "text":
    case "long_text":
    case "email":
    case "phone":
    case "color":
      return String(v);
    default:
      throw new PlainError(`${col.title} is a ${col.type} column and can't be set from here.`);
  }
}

/** Converts `{ "Column title": plain value }` to `[column id, stored value]` pairs. New tags are added to `tags`. */
export const convertValues = (b: Bundle, values: Json | undefined, me: AuthUser, tags: Set<Column>) =>
  Object.entries(values ?? {}).map(([title, v]) => {
    const col = findColumn(b, title);
    return [col.id, toStored(b, col, v, me, tags)] as const;
  });

/** Saves tag options that convertValues created. */
export async function saveTags(call: ApiCall, b: Bundle, tags: Set<Column>) {
  for (const c of tags) await call("PATCH", `/boards/${b.board.id}/columns/${c.id}`, { settings: { options: c.settings.options } });
}

export async function addColumn(call: ApiCall, b: Bundle, input: { title: string; type: (typeof COLUMN_KINDS)[number]; options?: string[]; description?: string }) {
  if (b.columns.some((c) => same(c.title, input.title))) throw new PlainError(`This board already has a column called "${input.title}".`);
  const settings = input.options && ["status", "dropdown", "tags"].includes(input.type) ? { [input.type === "status" ? "labels" : "options"]: makeOptions(input.type, input.options) } : {};
  return call<Column>("POST", `/boards/${b.board.id}/columns`, { title: input.title, type: input.type, description: input.description, settings, width: COLUMN_TYPE_MAP[input.type].defaultWidth });
}

/** New labels/options. Status labels that read like "Done" count as finished. */
export const makeOptions = (type: string, labels: string[], offset = 0) =>
  labels.map((label, i) => ({
    id: newId("l", 5),
    label,
    color: GROUP_COLORS[(offset + i) % GROUP_COLORS.length],
    ...(type === "status" ? { done: /^(done|complete|completed|closed|shipped|won)$/i.test(label) } : {}),
  }));

export interface NewItem { name: string; group?: string; parent_item_id?: string; values?: Json }

/** Creates items in order. Everything is checked first, so a bad value means nothing is created. */
export async function createItems(call: ApiCall, b: Bundle, items: NewItem[], me: AuthUser) {
  const tags = new Set<Column>();
  const ready = items.map((i) => {
    if (i.parent_item_id && !b.items.some((x) => x.id === i.parent_item_id)) throw new PlainError(`Item ${i.parent_item_id} isn't on this board.`);
    return { boardId: b.board.id, name: i.name, groupId: i.group ? findGroup(b, i.group).id : b.groups[0]?.id, parentId: i.parent_item_id ?? null, vals: Object.fromEntries(convertValues(b, i.values, me, tags)) };
  });
  await saveTags(call, b, tags);
  const created: Item[] = [];
  for (const body of ready) {
    try {
      created.push(await call<Item>("POST", "/items", body));
    } catch (e) {
      if (!created.length) throw e;
      return { created, stopped: `"${body.name}" and the items after it weren't created: ${(e as Error).message}` };
    }
  }
  return { created };
}

/** Renames, moves and/or sets values. All input is checked before anything changes. */
export async function updateItem(call: ApiCall, loadBoard: (id: string) => Promise<Bundle>, itemId: string, input: { name?: string; group?: string; board_id?: string; values?: Json }, me: AuthUser) {
  const path = `/items/${encodeURIComponent(itemId)}`;
  const { item } = await call<{ item: Item }>("GET", path);
  const b = await loadBoard(input.board_id ?? item.board_id);
  const moving = b.board.id !== item.board_id;
  if (moving && item.parent_id) throw new PlainError("Subitems can't be moved to another board on their own.");
  const tags = new Set<Column>();
  const vals = convertValues(b, input.values, me, tags);
  const groupId = input.group ? findGroup(b, input.group).id : moving ? b.groups[0]?.id : undefined;
  await saveTags(call, b, tags);
  if (input.name || groupId) await call("PATCH", path, { name: input.name, groupId, ...(moving ? { boardId: b.board.id } : {}) });
  for (const [col, value] of vals) await call("PUT", `${path}/values/${encodeURIComponent(col)}`, { value });
  return { b, item: (await call<{ item: Item }>("GET", path)).item };
}

const PROTOCOL = /^(https?:|mailto:|tel:)/i;
export const plainLink = (v: unknown) => {
  const l = typeof v === "object" ? (v as { url?: unknown; text?: unknown }) : { url: v };
  const url = String(l.url ?? "").trim();
  if (!PROTOCOL.test(url)) throw new PlainError(`"${url}" isn't a full link. Start it with https://`);
  return { url, ...(l.text ? { text: String(l.text) } : {}) };
};

/** Portfolio summary for a workspace, with people's names. */
export async function workspaceSummary(call: ApiCall, workspaceId: string) {
  const ws = encodeURIComponent(workspaceId);
  const [p, m] = await Promise.all([
    call<{ today: string; totals: { items: number; done: number; open: number; stuck: number; overdue: number; dueSoon: number }; boards: { id: string; name: string; health: string; total: number; done: number; open: number; stuck: number; overdue: number; dueSoon: number; unassigned: number; start: string | null; end: string | null; nextMilestone: { name: string; date: string } | null }[]; people: { userId: string; open: number; overdue: number }[]; weekly: Json[] }>("GET", `/portfolio?workspace=${ws}`),
    call<{ members: Person[] }>("GET", `/workspaces/${ws}/members`),
  ]);
  return {
    today: p.today,
    totals: { items: p.totals.items, done: p.totals.done, open: p.totals.open, stuck: p.totals.stuck, overdue: p.totals.overdue, due_in_7_days: p.totals.dueSoon },
    boards: p.boards.map(({ id, name, health, total, done, open, stuck, overdue, dueSoon, unassigned, start, end, nextMilestone }) => ({ id, name, health, total, done, open, stuck, overdue, due_in_7_days: dueSoon, unassigned, start, end, next_milestone: nextMilestone && { name: nextMilestone.name, date: nextMilestone.date } })),
    people: p.people.map((x) => ({ name: m.members.find((u) => u.id === x.userId)?.name ?? "Former member", open: x.open, overdue: x.overdue })),
    weekly: p.weekly,
  };
}

/** Items assigned to the caller, soonest due first. */
export async function myWork(call: ApiCall, origin: string, includeDone: boolean) {
  const r = await call<{ items: Item[]; columns: Column[]; boards: { id: string; name: string }[] }>("GET", "/my-work");
  const items = r.items
    .map((i) => {
      const cols = r.columns.filter((c) => c.board_id === i.board_id);
      const date = cols.find((c) => (c.type === "date" || c.type === "timeline") && i.vals[c.id]);
      const v = date && (i.vals[date.id] as { date?: string; to?: string });
      const statuses = cols.filter((c) => c.type === "status").map((c) => [c.title, statusLabel(c, i.vals[c.id])] as const);
      return {
        id: i.id,
        name: i.name,
        board: { id: i.board_id, name: r.boards.find((b) => b.id === i.board_id)?.name },
        due: v?.date ?? v?.to,
        values: Object.fromEntries(statuses.filter(([, l]) => l?.label).map(([t, l]) => [t, l!.label])),
        done: statuses.some(([, l]) => l?.done),
        overdue: cols.some((c) => isOverdue(c, i.vals[c.id], i, cols)),
        url: `${origin}/boards/${i.board_id}?item=${i.id}`,
      };
    })
    .filter((i) => includeDone || !i.done)
    .sort((x, y) => (x.due ?? "9999").localeCompare(y.due ?? "9999"));
  return { total: items.length, items: items.slice(0, 200) };
}
