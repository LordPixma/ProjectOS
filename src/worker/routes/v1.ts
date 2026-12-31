// Public REST API, version 1. Each endpoint is one entry in `routes`: that entry sets up the route, checks
// the input and writes its section of the OpenAPI document (which the reference page at /developers renders).
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { z, ZodError } from "zod";
import type { AppEnv, AuthUser } from "../env";
import type { Automation, Column, Doc, FileRecord, Goal, Group, Item, TimeEntry, Update, Widget } from "../../shared/types";
import { isComputed, isOverdue, valueToText } from "../../shared/columns";
import { withComputed } from "../../shared/derived";
import { requireAuth } from "../lib/auth";
import { track } from "../lib/events";
import {
  addColumn, COLUMN_KINDS, createItems, filterItems, findColumn, findGroup, internalApi, makeOptions, myWork, PlainError, saveTags, updateItem, workspaceSummary,
  type ApiCall, type Bundle, type Dispatch, type Json, type Person,
} from "../lib/plain";
import { actionInput, automationIn, automationOut, conditionInput, triggerInput } from "../lib/plain-rules";
import { dashboardOut, goalIn, goalOut, widgetData, widgetOut, widgetSettingsIn, type DashboardBundle } from "../lib/plain-dashboards";
import { WIDGET_SIZE } from "../../shared/widgets";
import { appOrigin } from "../oauth";
import { WEBHOOK_EVENTS } from "./automations";

interface Ctx<Q, B> {
  c: Context<AppEnv>;
  me: AuthUser;
  origin: string;
  /** Path parameter, URL-encoded and ready to put in an internal path. */
  id: (name?: string) => string;
  query: Q;
  body: B;
  call: ApiCall;
  send: ReturnType<typeof internalApi>["send"];
  loadBoard: (id: string, archived?: boolean) => Promise<Bundle>;
}
type Shape = z.ZodRawShape;
type Out<S extends Shape> = z.output<z.ZodObject<S>>;
interface Route {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  tag: string;
  summary: string;
  description?: string;
  query?: Shape;
  body?: Shape;
  /** Example request body, for endpoints whose fields don't explain themselves. */
  sample?: unknown;
  /** Example response. Omit for 204 (nothing returned). */
  example?: unknown;
  upload?: boolean;
  download?: boolean;
  handler: (x: Ctx<never, never>) => Promise<unknown>;
}
const route = <Q extends Shape = Shape, B extends Shape = Shape>(r: Omit<Route, "query" | "body" | "handler"> & { query?: Q; body?: B; handler: (x: Ctx<Out<Q>, Out<B>>) => Promise<unknown> }) => r as unknown as Route;

// ---- Shapes ------------------------------------------------------------------

const iso = (t: number | null | undefined) => (t ? new Date(t).toISOString() : null);
const seg = encodeURIComponent;
const eventList = (s: string) => JSON.parse(s) as string[];

/** Stored value → plain JSON. For columns that can be set, the result is also accepted back as input. */
function plainValue(b: Bundle, col: Column, v: unknown, item: Item): unknown {
  if (v === null || v === undefined) return null;
  const ids = (v as { ids?: string[] }).ids ?? [];
  switch (col.type) {
    case "numbers":
    case "rating":
      return Number(v);
    case "checkbox":
      return !!(v as { checked?: boolean }).checked;
    case "people":
    case "vote":
      return ids.map((id) => ({ id, name: b.members.find((m) => m.id === id)?.name ?? null }));
    case "dropdown":
    case "tags":
      return ids.flatMap((id) => col.settings.options?.find((o) => o.id === id)?.label ?? []);
    case "board_relation":
    case "dependency":
      return ids.map((id) => ({ id, name: b.related[id]?.name ?? null }));
    case "timeline": {
      const t = v as { from: string; to?: string };
      return { from: t.from, to: t.to ?? t.from };
    }
    case "link":
    case "location":
      return col.type === "link" ? v : ((v as { address?: string }).address ?? null);
    case "files":
      return ids;
    default:
      return valueToText(col, v, item, { columns: b.columns, related: b.related, relatedColumns: b.relatedColumns }) || null;
  }
}

function itemOut(origin: string, b: Bundle, item: Item, keys: "title" | "id" = "title") {
  const full = withComputed(item, b.columns, { users: Object.fromEntries(b.members.map((m) => [m.id, { name: m.name }])), related: b.related, columns: b.columns, relatedColumns: b.relatedColumns });
  const group = b.groups.find((g) => g.id === item.group_id);
  return {
    id: item.id,
    name: item.name,
    board_id: item.board_id,
    group: group ? { id: group.id, name: group.name } : null,
    parent_item_id: item.parent_id,
    values: Object.fromEntries(b.columns.map((c) => [keys === "id" ? c.id : c.title, plainValue(b, c, full.vals[c.id], full)])),
    overdue: b.columns.some((c) => isOverdue(c, item.vals[c.id], item, b.columns)),
    archived: !!item.archived_at,
    created_at: iso(item.created_at),
    updated_at: iso(item.updated_at),
    url: `${origin}/boards/${b.board.id}?item=${item.id}`,
  };
}

const groupOut = (g: Group) => ({ id: g.id, name: g.name, color: g.color });
const columnOut = (c: Column) => ({
  id: c.id,
  title: c.title,
  type: c.type,
  description: c.description ?? null,
  read_only: isComputed(c.type),
  options: (c.settings.labels ?? c.settings.options ?? []).map((o) => ({ label: o.label, color: o.color, ...("done" in o && o.done ? { done: true } : {}) })),
});
const personOut = (m: Person & { role?: string }) => ({ id: m.id, name: m.name, email: m.email, role: m.role ?? null });
const boardOut = (origin: string, b: Bundle) => ({
  id: b.board.id,
  name: b.board.name,
  description: b.board.description ?? null,
  workspace_id: b.board.workspace_id,
  privacy: b.board.kind,
  archived: !!b.board.archived_at,
  groups: b.groups.map(groupOut),
  columns: b.columns.map(columnOut),
  people: b.members.map(personOut),
  item_count: b.items.filter((i) => !i.archived_at).length,
  url: `${origin}/boards/${b.board.id}`,
});
const commentOut = (u: Update) => ({ id: u.id, item_id: u.item_id, reply_to: u.parent_id, author_id: u.user_id, text: u.body, pinned: !!u.pinned, created_at: iso(u.created_at), edited_at: iso(u.edited_at) });
const fileOut = (origin: string, f: Pick<FileRecord, "id" | "name" | "size" | "mime" | "uploaded_by" | "created_at">) => ({ id: f.id, name: f.name, size: f.size, type: f.mime, uploaded_by: f.uploaded_by, created_at: iso(f.created_at), download_url: `${origin}/api/v1/files/${f.id}` });
const docOut = (origin: string, d: Doc) => ({ id: d.id, title: d.title, content: d.content, workspace_id: d.workspace_id, created_at: iso(d.created_at), updated_at: iso(d.updated_at), url: `${origin}/docs/${d.id}` });
interface HookRow { id: string; url: string; events: string; enabled: number; created_at: number; last_status: number | null; last_delivery_at: number | null }
const hookOut = (h: HookRow) => ({ id: h.id, url: h.url, events: eventList(h.events), enabled: !!h.enabled, created_at: iso(h.created_at), last_status: h.last_status, last_delivery_at: iso(h.last_delivery_at) });

interface Tree { folders: { id: string; name: string }[]; boards: { id: string; name: string; kind: string; folder_id: string | null; is_template: number; updated_at: number; workspace_id: string }[]; docs: { id: string; title: string; updated_at: number; workspace_id: string }[]; dashboards: { id: string; name: string; workspace_id: string; board_ids: string[] }[] }
async function trees(call: ApiCall, workspaceId?: string) {
  const ids = workspaceId ? [workspaceId] : (await call<{ id: string }[]>("GET", "/workspaces")).map((w) => w.id);
  return Promise.all(ids.map((id) => call<Tree>("GET", `/workspaces/${seg(id)}/tree`)));
}

// ---- Input -------------------------------------------------------------------

const name = z.string().trim().min(1).max(500);
const ref = z.string().min(1).max(200);
const flag = z.stringbool();
const paging = {
  limit: z.coerce.number().int().min(1).max(200).default(50).describe("How many to return"),
  offset: z.coerce.number().int().min(0).default(0).describe("How many to skip. Use `next_offset` from the previous page"),
};
const keysParam = z.enum(["title", "id"]).default("title").describe("Key `values` by column title or by column id. Ids keep working when a column is renamed");
const values = z.record(z.string(), z.unknown()).describe("Column values keyed by column title or id. See Column values. `null` clears a value");
const newItem = {
  name,
  group: ref.optional().describe("Group name or id. Defaults to the first group"),
  parent_item_id: ref.optional().describe("Create as a subitem of this item"),
  values: values.optional(),
};
const text = z.string().min(1).max(50_000).describe("Markdown");
const content = z.string().max(1_000_000).describe("Markdown");
const hookUrl = z.url({ protocol: /^https$/ }).describe("Must start with https://");
const hookEvents = z.array(z.enum(["*", ...WEBHOOK_EVENTS])).min(1).describe("`*` means every event");

const ruleFields = {
  name: z.string().trim().min(1).max(300),
  enabled: z.boolean(),
  trigger: triggerInput.describe("What starts it. See Automations"),
  conditions: z.array(conditionInput).max(20).describe("All must hold. See Automations"),
  actions: z.array(actionInput).min(1).max(10).describe("Run in order. See Automations"),
};
const day = z.iso.date();
const goalFields = {
  title: z.string().trim().min(1).max(300),
  description: z.string().max(5000).nullable().optional(),
  parent_id: ref.nullable().optional().describe("Goal this one counts towards"),
  owner: ref.nullable().optional().describe("Name, email, id or `me`"),
  due_date: day.nullable().optional(),
  status: z.enum(["on_track", "at_risk", "off_track", "done"]).optional(),
  measure: z.enum(["percent", "number", "achieved", "board_items"]).optional().describe("How progress is counted. `board_items` uses the share of a board's items that are done"),
  current: z.number().optional().describe("For `percent` and `number`. Send this to report progress"),
  start: z.number().optional().describe("For `number`. Starts at 0 if left out"),
  target: z.number().optional().describe("For `number`"),
  unit: z.string().max(40).optional().describe("For `number`, such as `£` or `users`"),
  achieved: z.boolean().optional().describe("For `achieved`"),
  board_id: ref.optional().describe("For `board_items`"),
  status_column: ref.optional().describe("For `board_items`. Title or id, by default the first status column"),
};
const widgetSettings = z.strictObject({
  board_ids: z.array(ref).max(50).nullable().optional(),
  column: ref.nullable().optional(),
  calc: z.enum(["count", "sum", "avg", "min", "max"]).optional(),
  group_by: ref.optional(),
  chart: z.enum(["bar", "pie", "donut", "line"]).optional(),
  filters: z.array(conditionInput).max(20).optional(),
  show: z.enum(["both", "overdue", "upcoming"]).optional(),
  days: z.number().int().min(1).max(365).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  text: z.string().max(20_000).optional(),
  goal_id: ref.optional(),
  date: day.optional(),
}).describe("Depends on `type`. See Dashboard widgets");
const box = {
  x: z.number().int().min(0).max(11).optional().describe("Column, counted from 0"),
  y: z.number().int().min(0).max(1000).optional().describe("Row. New widgets go below the others"),
  width: z.number().int().min(1).max(12).optional().describe("In columns"),
  height: z.number().int().min(1).max(12).optional().describe("In rows"),
};
const fitsGrid = (x: number, w: number) => { if (x + w > 12) throw new PlainError("x plus width can't be more than 12."); };

const loadRule = async (x: Pick<Ctx<unknown, unknown>, "id" | "call" | "loadBoard">) => {
  const a = await x.call<Automation>("GET", `/automations/${x.id()}`);
  return { a, b: await x.loadBoard(a.board_id) };
};
const peopleIn = async (call: ApiCall, workspaceId: string) => (await call<{ members: Person[] }>("GET", `/workspaces/${seg(workspaceId)}/members`)).members;
const loadDashboard = (x: Pick<Ctx<unknown, unknown>, "id" | "call">) => x.call<DashboardBundle>("GET", `/dashboards/${x.id()}`);
async function checkBoards(call: ApiCall, workspaceId: string, ids: string[] | undefined) {
  if (!ids?.length) return;
  const [t] = await trees(call, workspaceId);
  const off = ids.find((id) => !t.boards.some((b) => b.id === id));
  if (off) throw new PlainError(`board_ids: there's no board ${off} in this workspace.`);
}
function findWidget(d: DashboardBundle, id: string) {
  const w = d.widgets.find((x) => x.id === id);
  if (!w) throw new PlainError("Widget not found", 404);
  return w;
}
async function findGoalIn(call: ApiCall, workspaceId: string, id: string) {
  if (!(await call<Goal[]>("GET", `/workspaces/${seg(workspaceId)}/goals`)).some((g) => g.id === id)) throw new PlainError("settings.goal_id: there's no such goal in this workspace.");
}
async function loadGoal(x: Pick<Ctx<unknown, unknown>, "id" | "call">) {
  const g = await x.call<Goal>("GET", `/goals/${x.id()}`);
  return { g, people: await peopleIn(x.call, g.workspace_id) };
}

function page<T>(rows: T[], q: { limit: number; offset: number }) {
  const data = rows.slice(q.offset, q.offset + q.limit);
  return { data, total: rows.length, next_offset: q.offset + data.length < rows.length ? q.offset + data.length : null };
}

async function findItemBoard(x: Pick<Ctx<unknown, unknown>, "id" | "call" | "loadBoard">) {
  const d = await x.call<{ item: Item; subitems: Item[]; files: FileRecord[] }>("GET", `/items/${x.id()}`);
  return { ...d, b: await x.loadBoard(d.item.board_id) };
}

// ---- Examples ------------------------------------------------------------------

const T = "2026-03-02T09:30:00.000Z";
const URL0 = "https://projects.example.com";
const exItem = { id: "i_4kX9", name: "Draft homepage copy", board_id: "b_7Qm2", group: { id: "g_1aZ8", name: "This sprint" }, parent_item_id: null, values: { Status: "Working on it", Owner: [{ id: "u_81", name: "Maya Patel" }], "Due date": "2026-03-09", Estimate: 6 }, overdue: false, archived: false, created_at: T, updated_at: T, url: `${URL0}/boards/b_7Qm2?item=i_4kX9` };
const exGroup = { id: "g_1aZ8", name: "This sprint", color: "#579bfc" };
const exColumn = { id: "status_x81Kd2", title: "Status", type: "status", description: null, read_only: false, options: [{ label: "Working on it", color: "#fdab3d" }, { label: "Done", color: "#00c875", done: true }] };
const exPerson = { id: "u_81", name: "Maya Patel", email: "maya@example.com", role: "member" };
const exBoard = { id: "b_7Qm2", name: "Website relaunch", description: null, workspace_id: "ws_3Lp0", privacy: "public", archived: false, groups: [exGroup], columns: [exColumn], people: [exPerson], item_count: 42, url: `${URL0}/boards/b_7Qm2` };
const exComment = { id: "up_5Tr1", item_id: "i_4kX9", reply_to: null, author_id: "u_81", text: "First draft is ready for review.", pinned: false, created_at: T, edited_at: null };
const exFile = { id: "file_9Yb3", name: "brief.pdf", size: 48213, type: "application/pdf", uploaded_by: "u_81", created_at: T, download_url: `${URL0}/api/v1/files/file_9Yb3` };
const exDoc = { id: "doc_2Hn6", title: "Launch plan", content: "# Launch plan\n…", workspace_id: "ws_3Lp0", created_at: T, updated_at: T, url: `${URL0}/docs/doc_2Hn6` };
const exHook = { id: "wh_6Vc4", url: "https://example.com/hooks/projectos", events: ["item.created", "column.changed"], enabled: true, created_at: T, last_status: 200, last_delivery_at: T };
const exRule = {
  id: "au_3Fj8", board_id: "b_7Qm2", name: "Tell the owner when work gets stuck", enabled: true,
  trigger: { type: "status_changed", column: "Status", to: "Stuck" },
  conditions: [{ column: "Priority", op: "is", value: "High" }],
  actions: [{ type: "notify", people_column: "Owner", text: "{item.name} is stuck" }],
  run_count: 12, last_run_at: T, created_at: T,
};
const exWidget = { id: "w_8Kd2", type: "chart", title: "Hours by status", x: 0, y: 0, width: 6, height: 4, settings: { board_ids: [], column: "Estimate", calc: "sum", filters: [{ column: "Owner", op: "not_empty" }], group_by: "Status", chart: "bar" } };
const exDashboard = { id: "d_5Gh1", name: "Studio overview", workspace_id: "ws_3Lp0", boards: [{ id: "b_7Qm2", name: "Website relaunch" }], widgets: [exWidget], created_at: T, url: `${URL0}/dashboards/d_5Gh1` };
const exGoal = { id: "goal_1Vn7", workspace_id: "ws_3Lp0", parent_id: null, title: "Win 20 new clients", description: null, owner: { id: "u_81", name: "Maya Patel" }, due_date: "2026-06-30", status: "on_track", progress: 45, measure: "number", start: 0, target: 20, current: 9, unit: "clients", created_at: T, updated_at: T, url: `${URL0}/goals` };
const exTime = { id: "te_4Rk2", item: { id: "i_4kX9", name: "Draft homepage copy" }, board: { id: "b_7Qm2", name: "Website relaunch" }, person: { id: "u_81", name: "Maya Patel" }, started_at: T, minutes: 90, running: false, note: "First draft" };
const timeOut = (e: TimeEntry) => ({
  id: e.id, item: { id: e.item_id, name: e.item_name }, board: { id: e.board_id, name: e.board_name }, person: e.user_id ? { id: e.user_id, name: e.user_name } : null,
  started_at: iso(e.started_at), minutes: Math.round(((e.seconds ?? (Date.now() - e.started_at) / 1000) / 60) * 100) / 100, running: e.seconds === null, note: e.note,
});
const timeFields = {
  minutes: z.number().min(1).max(1440),
  started_at: z.iso.datetime({ offset: true }).describe("When the work began, such as `2026-03-02T09:30:00Z`"),
  note: z.string().max(500).nullable().optional(),
};
const paged = (row: unknown) => ({ data: [row], total: 1, next_offset: null });

// ---- Endpoints -----------------------------------------------------------------

const routes: Route[] = [
  route({
    method: "GET", path: "/me", tag: "Account", summary: "Get the token's user",
    description: "Useful for checking that a token works.",
    example: { id: "u_81", name: "Maya Patel", email: "maya@example.com", access: "full" },
    handler: async ({ c, me }) => ({ id: me.id, name: me.name, email: me.email, access: c.get("access") ?? "full" }),
  }),
  route({
    method: "GET", path: "/my-work", tag: "Account", summary: "List my work", description: "Items assigned to the token's user on every board, soonest due first. At most 200.",
    query: { include_done: flag.default(false) },
    example: { total: 1, items: [{ id: "i_4kX9", name: "Draft homepage copy", board: { id: "b_7Qm2", name: "Website relaunch" }, due: "2026-03-09", values: { Status: "Working on it" }, done: false, overdue: false, url: exItem.url }] },
    handler: ({ call, origin, query }) => myWork(call, origin, query.include_done),
  }),

  route({
    method: "GET", path: "/workspaces", tag: "Workspaces", summary: "List workspaces",
    example: { data: [{ id: "ws_3Lp0", name: "Northwind Studio", role: "owner" }] },
    handler: async ({ call }) => ({ data: (await call<{ id: string; name: string; role: string }[]>("GET", "/workspaces")).map((w) => ({ id: w.id, name: w.name, role: w.role })) }),
  }),
  route({
    method: "GET", path: "/workspaces/{id}/people", tag: "Workspaces", summary: "List people",
    example: { data: [exPerson] },
    handler: async ({ call, id }) => ({ data: (await call<{ members: Person[] }>("GET", `/workspaces/${id()}/members`)).members.map(personOut) }),
  }),
  route({
    method: "GET", path: "/workspaces/{id}/summary", tag: "Workspaces", summary: "Get portfolio health",
    description: "Progress and risk per board, open work per person, and items created and finished per week.",
    example: { today: "2026-03-02", totals: { items: 42, done: 18, open: 24, stuck: 1, overdue: 2, due_in_7_days: 5 }, boards: [{ id: "b_7Qm2", name: "Website relaunch", health: "at_risk", total: 42, done: 18, open: 24, stuck: 1, overdue: 2, due_in_7_days: 5, unassigned: 3, start: "2026-02-02", end: "2026-04-10", next_milestone: { name: "Launch", date: "2026-04-10" } }], people: [{ name: "Maya Patel", open: 9, overdue: 1 }], weekly: [{ week: "2026-02-23", created: 8, done: 5 }] },
    handler: ({ call, c }) => workspaceSummary(call, c.req.param("id")!),
  }),

  route({
    method: "GET", path: "/boards", tag: "Boards", summary: "List boards",
    query: { workspace_id: ref.optional(), ...paging },
    example: paged({ id: "b_7Qm2", name: "Website relaunch", workspace_id: "ws_3Lp0", folder: null, privacy: "public", updated_at: T, url: exBoard.url }),
    handler: async ({ call, query, origin }) =>
      page(
        (await trees(call, query.workspace_id)).flatMap((t) =>
          t.boards.filter((b) => !b.is_template).map((b) => ({ id: b.id, name: b.name, workspace_id: b.workspace_id, folder: t.folders.find((f) => f.id === b.folder_id)?.name ?? null, privacy: b.kind, updated_at: iso(b.updated_at), url: `${origin}/boards/${b.id}` })),
        ),
        query,
      ),
  }),
  route({
    method: "POST", path: "/boards", tag: "Boards", summary: "Create a board",
    body: {
      workspace_id: ref, name: z.string().trim().min(1).max(200),
      template: z.enum(["blank", "project", "crm", "bugs", "content", "hiring", "okr"]).default("blank"),
      privacy: z.enum(["public", "private", "shareable"]).default("public"),
      sample_items: z.boolean().default(false).describe("Include the template's example items"),
    },
    example: exBoard,
    handler: async ({ call, body, loadBoard, origin }) => {
      const { id } = await call<{ id: string }>("POST", "/boards", { workspaceId: body.workspace_id, name: body.name, template: body.template, kind: body.privacy, withItems: body.sample_items });
      return boardOut(origin, await loadBoard(id));
    },
  }),
  route({ method: "GET", path: "/boards/{id}", tag: "Boards", summary: "Get a board", description: "Includes its groups, columns and people.", example: exBoard, handler: async ({ loadBoard, c, origin }) => boardOut(origin, await loadBoard(c.req.param("id")!)) }),
  route({
    method: "PATCH", path: "/boards/{id}", tag: "Boards", summary: "Update a board",
    body: { name: z.string().trim().min(1).max(200).optional(), description: z.string().max(5000).nullable().optional(), privacy: z.enum(["public", "private", "shareable"]).optional().describe("Board owners only") },
    example: exBoard,
    handler: async ({ call, id, c, body, loadBoard, origin }) => {
      await call("PATCH", `/boards/${id()}`, { name: body.name, description: body.description, kind: body.privacy });
      return boardOut(origin, await loadBoard(c.req.param("id")!));
    },
  }),
  route({ method: "DELETE", path: "/boards/{id}", tag: "Boards", summary: "Archive a board", description: "Board owners only. Restore it with the next endpoint.", handler: async ({ call, id }) => void (await call("DELETE", `/boards/${id()}`)) }),
  route({
    method: "POST", path: "/boards/{id}/restore", tag: "Boards", summary: "Restore an archived board", example: exBoard,
    handler: async ({ call, id, c, loadBoard, origin }) => {
      await call("POST", `/boards/${id()}/restore`);
      return boardOut(origin, await loadBoard(c.req.param("id")!));
    },
  }),
  route({
    method: "GET", path: "/boards/{id}/activity", tag: "Boards", summary: "List activity", description: "Newest first, 100 at a time.",
    query: { item_id: ref.optional(), before: z.iso.datetime({ offset: true }).optional().describe("Only entries older than this time. Pass the last entry's `at` to get the next page") },
    example: { data: [{ id: "a_1", action: "column_changed", item: { id: "i_4kX9", name: "Draft homepage copy" }, user_id: "u_81", column_id: "status_x81Kd2", from: "Not started", to: "Working on it", at: T }] },
    handler: async ({ call, id, c, query, loadBoard }) => {
      const q = new URLSearchParams({ ...(query.item_id ? { item: query.item_id } : {}), ...(query.before ? { before: String(Date.parse(query.before)) } : {}) });
      const [rows, b] = await Promise.all([
        call<{ id: string; action: string; item_id: string | null; item_name: string | null; user_id: string | null; column_id: string | null; old_value: string | null; new_value: string | null; created_at: number }[]>("GET", `/boards/${id()}/activity?${q}`),
        loadBoard(c.req.param("id")!),
      ]);
      const users = Object.fromEntries(b.members.map((m) => [m.id, { name: m.name }]));
      const readable = (columnId: string | null, raw: string | null) => {
        const col = b.columns.find((x) => x.id === columnId);
        if (!col || raw === null) return raw;
        let v: unknown = raw;
        try { v = JSON.parse(raw); } catch { /* plain text */ }
        return valueToText(col, v, undefined, { users, related: b.related }) || null;
      };
      return { data: rows.map((a) => ({ id: a.id, action: a.action, item: a.item_id ? { id: a.item_id, name: a.item_name } : null, user_id: a.user_id, column_id: a.column_id, from: readable(a.column_id, a.old_value), to: readable(a.column_id, a.new_value), at: iso(a.created_at) })) };
    },
  }),

  route({
    method: "POST", path: "/boards/{id}/groups", tag: "Groups and columns", summary: "Create a group",
    body: { name: z.string().trim().min(1).max(200), color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(), at_top: z.boolean().default(false) },
    example: exGroup,
    handler: async ({ call, id, body }) => groupOut(await call<Group>("POST", `/boards/${id()}/groups`, { name: body.name, color: body.color, top: body.at_top })),
  }),
  route({
    method: "PATCH", path: "/boards/{id}/groups/{group_id}", tag: "Groups and columns", summary: "Update a group",
    body: { name: z.string().trim().min(1).max(200).optional(), color: z.string().regex(/^#[0-9a-f]{6}$/i).optional() },
    example: exGroup,
    handler: async ({ call, id, c, body, loadBoard }) => {
      const g = findGroup(await loadBoard(c.req.param("id")!), c.req.param("group_id")!);
      await call("PATCH", `/boards/${id()}/groups/${seg(g.id)}`, body);
      return { ...groupOut(g), ...JSON.parse(JSON.stringify(body)) };
    },
  }),
  route({
    method: "DELETE", path: "/boards/{id}/groups/{group_id}", tag: "Groups and columns", summary: "Delete a group",
    description: "**Permanently deletes the group's items too.** A group that still has items is refused unless you pass `delete_items=true`.",
    query: { delete_items: flag.default(false) },
    handler: async ({ call, id, c, query, loadBoard }) => {
      const b = await loadBoard(c.req.param("id")!, true);
      const g = findGroup(b, c.req.param("group_id")!);
      const n = b.items.filter((i) => i.group_id === g.id).length;
      if (n && !query.delete_items) throw new PlainError(`"${g.name}" has ${n} ${n === 1 ? "item" : "items"}, including archived ones. Move them first, or pass delete_items=true to delete them permanently.`, 409);
      await call("DELETE", `/boards/${id()}/groups/${seg(g.id)}`);
    },
  }),
  route({
    method: "POST", path: "/boards/{id}/columns", tag: "Groups and columns", summary: "Create a column",
    body: { title: z.string().trim().min(1).max(200), type: z.enum(COLUMN_KINDS), description: z.string().max(1000).optional(), options: z.array(z.string().trim().min(1).max(100)).max(50).optional().describe("Labels for status, dropdown and tags columns") },
    example: exColumn,
    handler: async ({ call, c, body, loadBoard }) => columnOut(await addColumn(call, await loadBoard(c.req.param("id")!), body)),
  }),
  route({
    method: "PATCH", path: "/boards/{id}/columns/{column_id}", tag: "Groups and columns", summary: "Update a column",
    body: { title: z.string().trim().min(1).max(200).optional(), description: z.string().max(1000).optional(), add_options: z.array(z.string().trim().min(1).max(100)).min(1).max(50).optional().describe("Labels to add. Existing ones stay as they are") },
    example: exColumn,
    handler: async ({ call, id, c, body, loadBoard }) => {
      const b = await loadBoard(c.req.param("id")!);
      const col = findColumn(b, c.req.param("column_id")!);
      let settings: Json | undefined;
      if (body.add_options) {
        if (!["status", "dropdown", "tags"].includes(col.type)) throw new PlainError(`${col.title} is a ${col.type} column, so it has no options.`);
        const field = col.type === "status" ? "labels" : "options";
        const cur = (col.settings[field] ?? []) as { label: string }[];
        const have = new Set(cur.map((o) => o.label.toLowerCase()));
        settings = { [field]: [...cur, ...makeOptions(col.type, [...new Set(body.add_options)].filter((l) => !have.has(l.toLowerCase())), cur.length)] };
      }
      return columnOut(await call<Column>("PATCH", `/boards/${id()}/columns/${seg(col.id)}`, { title: body.title, description: body.description, settings }));
    },
  }),
  route({
    method: "DELETE", path: "/boards/{id}/columns/{column_id}", tag: "Groups and columns", summary: "Delete a column", description: "**Permanently deletes the column's values on every item.**",
    handler: async ({ call, id, c, loadBoard }) => {
      const col = findColumn(await loadBoard(c.req.param("id")!), c.req.param("column_id")!);
      await call("DELETE", `/boards/${id()}/columns/${seg(col.id)}`);
    },
  }),

  route({
    method: "GET", path: "/boards/{id}/items", tag: "Items", summary: "List a board's items",
    description: "Filters combine. Match column values with `where[Column title]=value`, for example `where[Status]=Stuck`. An empty value finds items where the column is empty.",
    query: {
      search: z.string().max(200).optional().describe("Text in the name or any value"),
      group: ref.optional().describe("Group name or id"),
      person: ref.optional().describe("Assigned person: name, email, id or `me`"),
      overdue: flag.optional().describe("`true` for overdue, unfinished items only"),
      updated_since: z.iso.datetime({ offset: true }).optional().describe("Changed at or after this time. Good for keeping another system in step"),
      include_subitems: flag.default(false),
      archived: flag.default(false).describe("`true` lists archived items instead"),
      sort: z.enum(["created_at", "-created_at", "updated_at", "-updated_at", "name", "-name"]).optional().describe("`-` means descending. Defaults to board order"),
      keys: keysParam,
      ...paging,
    },
    example: paged(exItem),
    handler: async ({ c, query: q, loadBoard, me, origin }) => {
      const b = await loadBoard(c.req.param("id")!, q.archived);
      b.items = b.items.filter((i) => !!i.archived_at === q.archived);
      const where = Object.fromEntries([...new URL(c.req.url).searchParams].flatMap(([k, v]) => { const m = /^where\[(.+)\]$/.exec(k); return m ? [[m[1], v]] : []; }));
      const { data, ...rest } = page(filterItems(b, { ...q, where, updated_since: q.updated_since ? Date.parse(q.updated_since) : undefined }, me), q);
      return { data: data.map((i) => itemOut(origin, b, i, q.keys)), ...rest };
    },
  }),
  route({
    method: "POST", path: "/boards/{id}/items", tag: "Items", summary: "Create an item", body: newItem, example: exItem,
    handler: async ({ call, c, body, loadBoard, me, origin }) => {
      const b = await loadBoard(c.req.param("id")!);
      return itemOut(origin, b, (await createItems(call, b, [body], me)).created[0]);
    },
  }),
  route({
    method: "POST", path: "/boards/{id}/items/batch", tag: "Items", summary: "Create up to 50 items",
    description: "Every item is checked first, so one bad value means nothing is created. If something fails part way, `error` says where it stopped.",
    body: { items: z.array(z.object(newItem)).min(1).max(50) },
    example: { data: [exItem], error: null },
    handler: async ({ call, c, body, loadBoard, me, origin }) => {
      const b = await loadBoard(c.req.param("id")!);
      const r = await createItems(call, b, body.items, me);
      return { data: r.created.map((i) => itemOut(origin, b, i)), error: r.stopped ?? null };
    },
  }),
  route({
    method: "GET", path: "/items/{id}", tag: "Items", summary: "Get an item", description: "Includes its subitems and files.",
    query: { keys: keysParam },
    example: { ...exItem, subitems: [], files: [exFile] },
    handler: async (x) => {
      const { b, item, subitems, files } = await findItemBoard(x);
      return { ...itemOut(x.origin, b, item, x.query.keys), subitems: subitems.map((s) => itemOut(x.origin, b, s, x.query.keys)), files: files.map((f) => fileOut(x.origin, f)) };
    },
  }),
  route({
    method: "PATCH", path: "/items/{id}", tag: "Items", summary: "Update an item", description: "Only what you send changes. Everything is checked before anything is saved.",
    body: { name: name.optional(), group: ref.optional().describe("Move to this group (name or id)"), board_id: ref.optional().describe("Move to another board. `group` and `values` then refer to that board"), values: values.optional() },
    example: exItem,
    handler: async ({ call, c, body, loadBoard, me, origin }) => {
      const { b, item } = await updateItem(call, loadBoard, c.req.param("id")!, body, me);
      return itemOut(origin, b, item);
    },
  }),
  route({ method: "DELETE", path: "/items/{id}", tag: "Items", summary: "Delete an item", description: "Moves it to the trash, where it can be restored for 30 days.", handler: async ({ call, id }) => void (await call("DELETE", `/items/${id()}`)) }),
  ...(["archive", "restore"] as const).map((action) =>
    route({
      method: "POST", path: `/items/{id}/${action}`, tag: "Items", summary: action === "archive" ? "Archive an item" : "Restore an archived or deleted item", example: { ...exItem, archived: action === "archive" },
      handler: async (x) => {
        await x.call("POST", `/items/${x.id()}/${action}`);
        const { b, item } = await findItemBoard(x);
        return itemOut(x.origin, b, item);
      },
    }),
  ),

  route({ method: "GET", path: "/items/{id}/comments", tag: "Comments", summary: "List an item's comments", description: "Oldest first.", example: { data: [exComment] }, handler: async ({ call, id }) => ({ data: (await call<Update[]>("GET", `/items/${id()}/updates`)).map(commentOut) }) }),
  route({
    method: "POST", path: "/items/{id}/comments", tag: "Comments", summary: "Add a comment", body: { text, reply_to: ref.optional().describe("Comment id to reply to") }, example: exComment,
    handler: async ({ call, id, body }) => {
      const path = `/items/${id()}/updates`;
      if (body.reply_to && !(await call<Update[]>("GET", path)).some((u) => u.id === body.reply_to)) throw new PlainError("reply_to: that comment isn't on this item.");
      return commentOut(await call<Update>("POST", path, { body: body.text, parentId: body.reply_to ?? null }));
    },
  }),
  route({ method: "PATCH", path: "/comments/{id}", tag: "Comments", summary: "Edit a comment", description: "You can only edit your own text. Anyone who can see the board can pin.", body: { text: text.optional(), pinned: z.boolean().optional() }, example: exComment, handler: async ({ call, id, body }) => commentOut(await call<Update>("PATCH", `/items/updates/${id()}`, { body: body.text, pinned: body.pinned })) }),
  route({ method: "DELETE", path: "/comments/{id}", tag: "Comments", summary: "Delete a comment", description: "Your own, or any comment if you own the board.", handler: async ({ call, id }) => void (await call("DELETE", `/items/updates/${id()}`)) }),

  route({
    method: "GET", path: "/workspaces/{id}/time", tag: "Time", summary: "List time entries", description: "Entries that started between two dates (UTC, both included), newest first, on the boards you can see. Up to 10,000 are searched.",
    query: { from: day, to: day, board_id: ref.optional(), person_id: ref.optional(), ...paging },
    example: paged(exTime),
    handler: async ({ call, id, query }) => {
      const q = new URLSearchParams({ workspace: decodeURIComponent(id()), from: String(Date.parse(query.from)), to: String(Date.parse(query.to) + 86_400_000) });
      if (query.board_id) q.set("board", query.board_id);
      if (query.person_id) q.set("user", query.person_id);
      return page((await call<{ entries: TimeEntry[] }>("GET", `/time?${q}`)).entries.map(timeOut), query);
    },
  }),
  route({ method: "GET", path: "/items/{id}/time", tag: "Time", summary: "List an item's time entries", description: "Newest first.", example: { data: [exTime] }, handler: async ({ call, id }) => ({ data: (await call<TimeEntry[]>("GET", `/items/${id()}/time`)).map(timeOut) }) }),
  route({
    method: "POST", path: "/items/{id}/time", tag: "Time", summary: "Log time", description: "Adds to the board's first Time tracking column. Board owners can log time for someone else with `person_id`.",
    body: { minutes: timeFields.minutes, started_at: timeFields.started_at.optional().describe("Defaults to `minutes` ago"), note: timeFields.note, person_id: ref.optional() },
    example: exTime,
    handler: async ({ call, id, body }) => {
      const seconds = Math.round(body.minutes * 60);
      return timeOut(await call<TimeEntry>("POST", `/items/${id()}/time`, { seconds, startedAt: body.started_at ? Date.parse(body.started_at) : Date.now() - seconds * 1000, note: body.note, userId: body.person_id }));
    },
  }),
  route({
    method: "PATCH", path: "/time/{id}", tag: "Time", summary: "Change a time entry", description: "Your own, or anyone's if you own the board.",
    body: { minutes: timeFields.minutes.optional(), started_at: timeFields.started_at.optional(), note: timeFields.note }, example: exTime,
    handler: async ({ call, id, body }) => timeOut(await call<TimeEntry>("PATCH", `/time/${id()}`, { seconds: body.minutes === undefined ? undefined : Math.round(body.minutes * 60), startedAt: body.started_at ? Date.parse(body.started_at) : undefined, note: body.note })),
  }),
  route({ method: "DELETE", path: "/time/{id}", tag: "Time", summary: "Delete a time entry", description: "Your own, or anyone's if you own the board.", handler: async ({ call, id }) => void (await call("DELETE", `/time/${id()}`)) }),

  route({
    method: "POST", path: "/items/{id}/files", tag: "Files", summary: "Upload a file", description: "Send `multipart/form-data` with one `file`, up to 100 MB.", upload: true, example: exFile,
    handler: async ({ c, send, origin }) => {
      const file = (await c.req.formData().catch(() => null))?.get("file");
      if (!file || typeof file === "string") throw new PlainError("Send multipart/form-data with a `file` field.");
      const form = new FormData();
      form.set("file", file);
      form.set("itemId", c.req.param("id")!);
      return fileOut(origin, await (await send("POST", "/files", form)).json());
    },
  }),
  route({ method: "GET", path: "/files/{id}", tag: "Files", summary: "Download a file", download: true, handler: ({ send, id }) => send("GET", `/files/${id()}?download=1`) }),
  route({ method: "DELETE", path: "/files/{id}", tag: "Files", summary: "Delete a file", description: "Permanent.", handler: async ({ call, id }) => void (await call("DELETE", `/files/${id()}`)) }),

  route({
    method: "GET", path: "/docs", tag: "Docs", summary: "List docs", query: { workspace_id: ref.optional(), ...paging },
    example: paged({ id: "doc_2Hn6", title: "Launch plan", workspace_id: "ws_3Lp0", updated_at: T, url: exDoc.url }),
    handler: async ({ call, query, origin }) => page((await trees(call, query.workspace_id)).flatMap((t) => t.docs.map((d) => ({ id: d.id, title: d.title, workspace_id: d.workspace_id, updated_at: iso(d.updated_at), url: `${origin}/docs/${d.id}` }))), query),
  }),
  route({
    method: "POST", path: "/docs", tag: "Docs", summary: "Create a doc", body: { workspace_id: ref, title: z.string().trim().min(1).max(300), content: content.default("") }, example: exDoc,
    handler: async ({ call, body, origin }) => {
      const { id } = await call<{ id: string }>("POST", "/docs", { workspaceId: body.workspace_id, title: body.title, content: body.content });
      return docOut(origin, await call<Doc>("GET", `/docs/${id}`));
    },
  }),
  route({ method: "GET", path: "/docs/{id}", tag: "Docs", summary: "Get a doc", example: exDoc, handler: async ({ call, id, origin }) => docOut(origin, await call<Doc>("GET", `/docs/${id()}`)) }),
  route({
    method: "PATCH", path: "/docs/{id}", tag: "Docs", summary: "Update a doc", body: { title: z.string().trim().min(1).max(300).optional(), content: content.optional().describe("Replaces all of the text. Markdown") }, example: exDoc,
    handler: async ({ call, id, body, origin }) => {
      await call("PATCH", `/docs/${id()}`, body);
      return docOut(origin, await call<Doc>("GET", `/docs/${id()}`));
    },
  }),
  route({ method: "DELETE", path: "/docs/{id}", tag: "Docs", summary: "Delete a doc", description: "Permanent.", handler: async ({ call, id }) => void (await call("DELETE", `/docs/${id()}`)) }),

  route({
    method: "GET", path: "/search", tag: "Search", summary: "Search everything", description: "Items, comments, boards and docs. Up to 50 items.",
    query: { q: z.string().trim().min(1).max(200), by_meaning: flag.default(false).describe("Match items by meaning rather than exact words"), workspace_id: ref.optional() },
    example: { items: [{ id: "i_4kX9", name: "Draft homepage copy", board: { id: "b_7Qm2", name: "Website relaunch" }, url: exItem.url }], boards: [], docs: [] },
    handler: async ({ call, query, origin }) => {
      const p = new URLSearchParams({ q: query.q, mode: query.by_meaning ? "semantic" : "keyword", ...(query.workspace_id ? { workspace: query.workspace_id } : {}) });
      const r = await call<{ items: { id: string; name: string; board_id: string; board_name: string }[]; boards: { id: string; name: string }[]; docs: { id: string; title: string }[] }>("GET", `/search?${p}`);
      return {
        items: r.items.map((i) => ({ id: i.id, name: i.name, board: { id: i.board_id, name: i.board_name }, url: `${origin}/boards/${i.board_id}?item=${i.id}` })),
        boards: r.boards.map((b) => ({ id: b.id, name: b.name, url: `${origin}/boards/${b.id}` })),
        docs: r.docs.map((d) => ({ id: d.id, title: d.title, url: `${origin}/docs/${d.id}` })),
      };
    },
  }),

  route({
    method: "GET", path: "/boards/{id}/automations", tag: "Automations", summary: "List a board's automations", example: { data: [exRule] },
    handler: async ({ call, id, c, loadBoard }) => {
      const [rows, b] = await Promise.all([call<Automation[]>("GET", `/boards/${id()}/automations`), loadBoard(c.req.param("id")!)]);
      return { data: rows.map((a) => automationOut(b, a)) };
    },
  }),
  route({
    method: "POST", path: "/boards/{id}/automations", tag: "Automations", summary: "Create an automation",
    body: { ...ruleFields, enabled: ruleFields.enabled.default(true), conditions: ruleFields.conditions.default([]) },
    sample: { name: exRule.name, trigger: exRule.trigger, conditions: exRule.conditions, actions: exRule.actions },
    example: { ...exRule, run_count: 0, last_run_at: null },
    handler: async ({ call, id, c, body, loadBoard, me }) => {
      const b = await loadBoard(c.req.param("id")!), tags = new Set<Column>();
      const rule = automationIn(b, body, me, tags);
      await saveTags(call, b, tags);
      return automationOut(b, await call<Automation>("POST", `/boards/${id()}/automations`, { name: body.name, enabled: body.enabled, ...rule }));
    },
  }),
  route({ method: "GET", path: "/automations/{id}", tag: "Automations", summary: "Get an automation", example: exRule, handler: async (x) => { const { a, b } = await loadRule(x); return automationOut(b, a); } }),
  route({
    method: "PATCH", path: "/automations/{id}", tag: "Automations", summary: "Update an automation", description: "Send `enabled` on its own to switch it on or off. `trigger`, `conditions` and `actions` each replace what was there.",
    body: { name: ruleFields.name.optional(), enabled: ruleFields.enabled.optional(), trigger: ruleFields.trigger.optional(), conditions: ruleFields.conditions.optional(), actions: ruleFields.actions.optional() },
    sample: { enabled: false }, example: { ...exRule, enabled: false },
    handler: async (x) => {
      const { a, b } = await loadRule(x), tags = new Set<Column>();
      const rule = automationIn(b, x.body, x.me, tags, a);
      await saveTags(x.call, b, tags);
      return automationOut(b, await x.call<Automation>("PATCH", `/automations/${x.id()}`, { name: x.body.name, enabled: x.body.enabled, ...rule }));
    },
  }),
  route({ method: "DELETE", path: "/automations/{id}", tag: "Automations", summary: "Delete an automation", description: "Permanent. Its run history goes too.", handler: async ({ call, id }) => void (await call("DELETE", `/automations/${id()}`)) }),
  route({
    method: "POST", path: "/automations/{id}/run", tag: "Automations", summary: "Run an automation now", description: "Runs the actions for real, without checking the trigger or conditions, even if the automation is off. Check the result under List automation runs.",
    body: { item_id: ref.optional().describe("Item to run it on. Needed unless it's a recurring automation") }, sample: { item_id: "i_4kX9" }, example: { run_id: "run_7Pz4" },
    handler: async ({ call, id, body }) => {
      const a = await call<Automation>("GET", `/automations/${id()}`);
      if (!body.item_id && a.trigger.type !== "recurring") throw new PlainError("Send the item_id to run this on.");
      return { run_id: (await call<{ runId: string }>("POST", `/automations/${id()}/run`, { itemId: body.item_id })).runId };
    },
  }),
  route({
    method: "GET", path: "/boards/{id}/automation-runs", tag: "Automations", summary: "List automation runs", description: "Newest first, 100 at a time. `status` is queued, running, success, failed or skipped, and `detail` says why one failed.",
    query: { automation_id: ref.optional(), before: z.iso.datetime({ offset: true }).optional().describe("Only runs started before this time. Pass the last run's `started_at` to get the next page") },
    example: { data: [{ id: "run_7Pz4", automation: { id: "au_3Fj8", name: exRule.name }, item: { id: "i_4kX9", name: "Draft homepage copy" }, status: "success", detail: null, started_at: T, finished_at: T }] },
    handler: async ({ call, id, query }) => {
      const q = new URLSearchParams({ ...(query.automation_id ? { automation: query.automation_id } : {}), ...(query.before ? { before: String(Date.parse(query.before)) } : {}) });
      const rows = await call<{ id: string; automation_id: string; automation_name: string; item_id: string | null; item_name: string | null; status: string; detail: string | null; created_at: number; finished_at: number | null }[]>("GET", `/boards/${id()}/automation-runs?${q}`);
      return { data: rows.map((r) => ({ id: r.id, automation: { id: r.automation_id, name: r.automation_name }, item: r.item_id ? { id: r.item_id, name: r.item_name } : null, status: r.status, detail: r.detail, started_at: iso(r.created_at), finished_at: iso(r.finished_at) })) };
    },
  }),

  route({
    method: "GET", path: "/dashboards", tag: "Dashboards", summary: "List dashboards", query: { workspace_id: ref.optional(), ...paging },
    example: paged({ id: "d_5Gh1", name: "Studio overview", workspace_id: "ws_3Lp0", url: exDashboard.url }),
    handler: async ({ call, query, origin }) => page((await trees(call, query.workspace_id)).flatMap((t) => t.dashboards.map((d) => ({ id: d.id, name: d.name, workspace_id: d.workspace_id, url: `${origin}/dashboards/${d.id}` }))), query),
  }),
  route({
    method: "POST", path: "/dashboards", tag: "Dashboards", summary: "Create a dashboard", description: "Starts empty. Add widgets with Add a widget.",
    body: { workspace_id: ref, name: z.string().trim().min(1).max(200), board_ids: z.array(ref).max(50).default([]).describe("Boards its widgets draw from") },
    sample: { workspace_id: "ws_3Lp0", name: "Studio overview", board_ids: ["b_7Qm2"] }, example: { ...exDashboard, widgets: [] },
    handler: async ({ call, body, origin }) => {
      await checkBoards(call, body.workspace_id, body.board_ids);
      const { id } = await call<{ id: string }>("POST", "/dashboards", { workspaceId: body.workspace_id, name: body.name, boardIds: body.board_ids });
      return dashboardOut(origin, await call<DashboardBundle>("GET", `/dashboards/${id}`));
    },
  }),
  route({ method: "GET", path: "/dashboards/{id}", tag: "Dashboards", summary: "Get a dashboard", description: "Its boards and how each widget is set up. Boards you can't see are left out.", example: exDashboard, handler: async (x) => dashboardOut(x.origin, await loadDashboard(x)) }),
  route({
    method: "GET", path: "/dashboards/{id}/data", tag: "Dashboards", summary: "Get the numbers on a dashboard", description: "What each widget shows right now, for the boards you can see. `result` depends on the widget's type and is `null` when the widget isn't fully set up. Days are counted in UTC.",
    example: { data: [{ widget_id: "w_8Kd2", type: "chart", title: "Hours by status", result: { points: [{ label: "Working on it", value: 34, items: 6 }, { label: "Done", value: 21.5, items: 4 }] } }] },
    handler: async (x) => {
      const d = await loadDashboard(x);
      const goals = d.widgets.some((w) => w.type === "goal") ? await x.call<Goal[]>("GET", `/workspaces/${seg(d.dashboard.workspace_id)}/goals`) : [];
      return { data: d.widgets.map((w) => ({ widget_id: w.id, type: w.type, title: w.title, result: widgetData(x.origin, d, w, x.me, goals) })) };
    },
  }),
  route({
    method: "PATCH", path: "/dashboards/{id}", tag: "Dashboards", summary: "Update a dashboard", body: { name: z.string().trim().min(1).max(200).optional(), board_ids: z.array(ref).max(50).optional().describe("Replaces the list of boards") },
    sample: { name: "Studio overview" }, example: exDashboard,
    handler: async (x) => {
      const d = await loadDashboard(x);
      // boards the caller can't see stay connected
      const hidden = d.dashboard.board_ids.filter((b) => !d.boards.some((v) => v.id === b));
      await checkBoards(x.call, d.dashboard.workspace_id, x.body.board_ids?.filter((b) => !hidden.includes(b)));
      await x.call("PATCH", `/dashboards/${x.id()}`, { name: x.body.name, boardIds: x.body.board_ids && [...new Set([...x.body.board_ids, ...hidden])] });
      return dashboardOut(x.origin, await loadDashboard(x));
    },
  }),
  route({ method: "DELETE", path: "/dashboards/{id}", tag: "Dashboards", summary: "Delete a dashboard", description: "Permanent. Its boards aren't affected.", handler: async ({ call, id }) => void (await call("DELETE", `/dashboards/${id()}`)) }),
  route({
    method: "POST", path: "/dashboards/{id}/widgets", tag: "Dashboards", summary: "Add a widget",
    body: { type: z.enum(["number", "chart", "battery", "workload", "list", "goal", "countdown", "text"]), title: z.string().trim().min(1).max(200), settings: widgetSettings.default({}), ...box },
    sample: { type: "chart", title: "Hours by status", settings: { column: "Estimate", calc: "sum", group_by: "Status" } }, example: exWidget,
    handler: async (x) => {
      const d = await loadDashboard(x), b = x.body, size = WIDGET_SIZE[b.type];
      const w = b.width ?? size.w;
      fitsGrid(b.x ?? 0, w);
      const settings = widgetSettingsIn(d, b.type, b.settings, x.me);
      if (b.settings.goal_id) await findGoalIn(x.call, d.dashboard.workspace_id, b.settings.goal_id);
      return widgetOut(d, await x.call<Widget>("POST", `/dashboards/${x.id()}/widgets`, { type: b.type, title: b.title, settings, x: b.x, y: b.y, w, h: b.height ?? size.h }));
    },
  }),
  route({
    method: "PATCH", path: "/dashboards/{id}/widgets/{widget_id}", tag: "Dashboards", summary: "Update a widget", description: "Only the settings you send change. `filters` replaces the whole list.",
    body: { title: z.string().trim().min(1).max(200).optional(), settings: widgetSettings.optional(), ...box },
    sample: { settings: { chart: "donut" } }, example: { ...exWidget, settings: { ...exWidget.settings, chart: "donut" } },
    handler: async (x) => {
      const d = await loadDashboard(x), b = x.body, w = findWidget(d, x.c.req.param("widget_id")!);
      fitsGrid(b.x ?? w.x, b.width ?? w.w);
      const settings = b.settings && widgetSettingsIn(d, w.type, b.settings, x.me, w.settings);
      if (b.settings?.goal_id) await findGoalIn(x.call, d.dashboard.workspace_id, b.settings.goal_id);
      return widgetOut(d, await x.call<Widget>("PATCH", `/widgets/${seg(w.id)}`, { title: b.title, settings, x: b.x, y: b.y, w: b.width, h: b.height }));
    },
  }),
  route({ method: "DELETE", path: "/dashboards/{id}/widgets/{widget_id}", tag: "Dashboards", summary: "Delete a widget", handler: async (x) => void (await x.call("DELETE", `/widgets/${seg(findWidget(await loadDashboard(x), x.c.req.param("widget_id")!).id)}`)) }),

  route({
    method: "GET", path: "/workspaces/{id}/goals", tag: "Goals", summary: "List goals", description: "Oldest first. A goal with others under it takes its `progress` from their average. The fields after `measure` depend on it: `start`, `target`, `current` and `unit` for a number, `current` for a percent, `achieved`, or `board_id` and `status_column`.", example: { data: [exGoal] },
    handler: async ({ call, id, c, origin }) => {
      const [goals, people] = await Promise.all([call<Goal[]>("GET", `/workspaces/${id()}/goals`), peopleIn(call, c.req.param("id")!)]);
      return { data: goals.map((g) => goalOut(origin, g, people)) };
    },
  }),
  route({
    method: "POST", path: "/workspaces/{id}/goals", tag: "Goals", summary: "Create a goal", description: "Counts a percentage unless you choose another `measure`.",
    body: goalFields, sample: { title: "Win 20 new clients", owner: "maya@example.com", due_date: "2026-06-30", measure: "number", target: 20, unit: "clients" }, example: { ...exGoal, progress: 0, current: 0 },
    handler: async ({ call, id, c, body, loadBoard, me, origin }) => {
      const people = await peopleIn(call, c.req.param("id")!);
      const { id: goalId } = await call<{ id: string }>("POST", `/workspaces/${id()}/goals`, await goalIn(call, loadBoard, body, people, me));
      return goalOut(origin, await call<Goal>("GET", `/goals/${goalId}`), people);
    },
  }),
  route({ method: "GET", path: "/goals/{id}", tag: "Goals", summary: "Get a goal", example: exGoal, handler: async (x) => { const { g, people } = await loadGoal(x); return goalOut(x.origin, g, people); } }),
  route({
    method: "PATCH", path: "/goals/{id}", tag: "Goals", summary: "Update a goal", body: { ...goalFields, title: goalFields.title.optional() }, sample: { current: 9, status: "on_track" }, example: exGoal,
    handler: async (x) => {
      const { g, people } = await loadGoal(x);
      await x.call("PATCH", `/goals/${x.id()}`, await goalIn(x.call, x.loadBoard, x.body, people, x.me, g));
      return goalOut(x.origin, await x.call<Goal>("GET", `/goals/${x.id()}`), people);
    },
  }),
  route({ method: "DELETE", path: "/goals/{id}", tag: "Goals", summary: "Delete a goal", description: "**Permanently deletes the goals under it too.**", handler: async ({ call, id }) => void (await call("DELETE", `/goals/${id()}`)) }),

  route({ method: "GET", path: "/boards/{id}/webhooks", tag: "Webhooks", summary: "List a board's webhooks", description: "Webhook endpoints are for board owners only.", example: { data: [exHook] }, handler: async ({ call, id }) => ({ data: (await call<HookRow[]>("GET", `/boards/${id()}/webhooks`)).map(hookOut) }) }),
  route({
    method: "POST", path: "/boards/{id}/webhooks", tag: "Webhooks", summary: "Create a webhook", description: "`secret` signs every delivery. It's only shown here, so store it.",
    body: { url: hookUrl, events: hookEvents.default(["*"]) }, example: { ...exHook, last_status: null, last_delivery_at: null, secret: "k3J…" },
    handler: async ({ call, id, body }) => {
      const { id: hookId, secret } = await call<{ id: string; secret: string }>("POST", `/boards/${id()}/webhooks`, body);
      return { ...hookOut((await call<HookRow[]>("GET", `/boards/${id()}/webhooks`)).find((h) => h.id === hookId)!), secret };
    },
  }),
  route({ method: "PATCH", path: "/webhooks/{id}", tag: "Webhooks", summary: "Update a webhook", body: { url: hookUrl.optional(), events: hookEvents.optional(), enabled: z.boolean().optional() }, example: exHook, handler: async ({ call, id, body }) => hookOut(await call<HookRow>("PATCH", `/webhooks/${id()}`, body)) }),
  route({ method: "POST", path: "/webhooks/{id}/test", tag: "Webhooks", summary: "Send a test delivery", description: "Queues a `ping` event. Check `last_status` a few seconds later.", example: { queued: true }, handler: async ({ call, id }) => { await call("POST", `/webhooks/${id()}/test`); return { queued: true }; } }),
  route({ method: "DELETE", path: "/webhooks/{id}", tag: "Webhooks", summary: "Delete a webhook", handler: async ({ call, id }) => void (await call("DELETE", `/webhooks/${id()}`)) }),
];

// ---- OpenAPI ---------------------------------------------------------------------

type JsonSchema = { properties?: Record<string, JsonSchema & { description?: string }>; required?: string[]; $schema?: string };
const toSchema = (shape: Shape, io: "input" | "output") => {
  const { $schema: _, ...s } = z.toJSONSchema(z.strictObject(shape), { io, unrepresentable: "any" }) as JsonSchema;
  return s;
};
const statusOf = (r: Route) => (!r.example && !r.download ? 204 : r.method === "POST" && !/\/(restore|archive|test|run)$/.test(r.path) ? 201 : /\/(test|run)$/.test(r.path) ? 202 : 200);

function openapi(origin: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of routes) {
    const q = r.query && toSchema(r.query, "output");
    const status = statusOf(r);
    (paths[r.path] ??= {})[r.method.toLowerCase()] = {
      operationId: `${r.method.toLowerCase()}_${r.path.replace(/[{}]/g, "").replace(/\W+/g, "_").replace(/^_|_$/g, "")}`,
      tags: [r.tag],
      summary: r.summary,
      description: r.description,
      parameters: [
        ...[...r.path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string" } })),
        ...Object.entries(q?.properties ?? {}).map(([k, { description, ...schema }]) => ({ name: k, in: "query", required: !(r.query![k] as z.ZodType).safeParse(undefined).success, description, schema })),
        ...(r.query && "updated_since" in r.query ? [{ name: "where", in: "query", required: false, style: "deepObject", explode: true, description: "Exact column values, as `where[Column title]=value`", schema: { type: "object", additionalProperties: { type: "string" } } }] : []),
      ],
      ...(r.body ? { requestBody: { required: true, content: { "application/json": { schema: toSchema(r.body, "input"), ...(r.sample ? { example: r.sample } : {}) } } } } : {}),
      ...(r.upload ? { requestBody: { required: true, content: { "multipart/form-data": { schema: { type: "object", required: ["file"], properties: { file: { type: "string", format: "binary" } } } } } } } : {}),
      responses: {
        [status]: {
          description: status === 204 ? "Done, nothing returned" : "Success",
          ...(r.example ? { content: { "application/json": { example: r.example } } } : {}),
          ...(r.download ? { content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } } : {}),
        },
        default: { $ref: "#/components/responses/Error" },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "ProjectOS API", version: "1", description: `Reference: ${origin}/developers` },
    servers: [{ url: `${origin}/api/v1` }],
    security: [{ token: [] }],
    tags: [...new Set(routes.map((r) => r.tag))].map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: { token: { type: "http", scheme: "bearer", description: "A token from My account → API tokens" } },
      responses: { Error: { description: "Something went wrong", content: { "application/json": { schema: { type: "object", properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" } } } } }, example: { error: { code: "invalid_request", message: '"Nope" isn\'t a label of Status. Labels: Working on it, Done, Stuck.' } } } } } },
    },
  };
}

// ---- Router ----------------------------------------------------------------------

const CODES: Record<number, string> = { 400: "invalid_request", 401: "unauthorized", 403: "forbidden", 404: "not_found", 405: "method_not_allowed", 409: "conflict", 429: "rate_limited" };

export function apiV1(dispatcher: (c: Context<AppEnv>) => Dispatch) {
  const app = new Hono<AppEnv>();
  const fail = (c: Context<AppEnv>, status: number, message: string) => {
    if (status === 429) c.header("Retry-After", "60");
    if (status === 401) c.header("WWW-Authenticate", "Bearer");
    return c.json({ error: { code: CODES[status] ?? (status < 500 ? "invalid_request" : "internal_error"), message } }, status as 400);
  };

  app.onError((err, c) => {
    if (err instanceof PlainError || err instanceof HTTPException) return fail(c, err.status, err.message);
    if (err instanceof ZodError) {
      const i = err.issues[0];
      return fail(c, 400, `${i.path.length ? `${i.path.join(".")}: ` : ""}${i.message}`);
    }
    console.error("api v1 failed", c.req.method, c.req.path, err);
    return fail(c, 500, "Something went wrong in ProjectOS. Try again.");
  });

  // Tokens only, never cookies, so allowing any website's scripts to call this is safe
  app.use("*", cors({ origin: "*", allowMethods: ["GET", "POST", "PATCH", "DELETE"], allowHeaders: ["Authorization", "Content-Type"], exposeHeaders: ["Retry-After"], maxAge: 86400 }));
  app.get("/openapi.json", (c) => c.json(openapi(appOrigin(c.env))));
  app.use("*", async (c, next) => {
    if (!c.req.header("Authorization")?.startsWith("Bearer dw_")) return fail(c, 401, "Send an API token as `Authorization: Bearer dw_…`. Create one in My account → API tokens.");
    return requireAuth(c, next);
  });

  for (const r of routes) {
    const query = z.strictObject(r.query ?? {});
    const body = r.body && z.strictObject(r.body);
    app.on(r.method, r.path.replace(/\{(\w+)\}/g, ":$1"), async (c) => {
      const me = c.get("user");
      const { call, send } = internalApi(c.env, me, dispatcher(c));
      const params = Object.fromEntries([...new URL(c.req.url).searchParams].filter(([k]) => !(r.query && "updated_since" in r.query && k.startsWith("where["))));
      const out = await r.handler({
        c, me, call, send,
        origin: appOrigin(c.env),
        id: (n = "id") => seg(c.req.param(n) ?? ""),
        query: query.parse(params) as never,
        body: (body ? body.parse(await c.req.json().catch(() => { throw new PlainError("The request body isn't valid JSON."); })) : undefined) as never,
        loadBoard: (id, archived) => call<Bundle>("GET", `/boards/${seg(id)}${archived ? "?archived=1" : ""}`),
      });
      track(c.env, "api.v1", [`${r.method} ${r.path}`]);
      if (out instanceof Response) return new Response(out.body, out);
      const status = statusOf(r);
      return status === 204 ? c.body(null, 204) : c.json(out as object, status as 200);
    });
  }
  app.all("*", (c) => fail(c, 404, `There's no ${c.req.method} ${c.req.path}. See ${appOrigin(c.env)}/developers.`));
  return app;
}
