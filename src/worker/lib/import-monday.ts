// Copies a monday.com board, read through monday's API with the person's own token. The token is used for the
// request it came with and never stored.
import type { Env } from "../env";
import type { Column, ColumnType } from "../../shared/types";
import { COLUMN_TYPE_MAP, GROUP_COLORS, newId } from "../../shared/columns";
import { all, badRequest, nextPosition, now, parseJSON } from "./db";
import { inBatches, labelId, meansDone, optionId } from "./import-csv";

const API = "https://api.monday.com/v2";
const VERSION = "2026-10";
const PAGE = 100;
const MAX_ITEMS = 5000;

interface MColumn { id: string; title: string; type: string; settings_str: string }
interface MValue {
  id: string; type: string; text: string | null; column?: { title: string };
  index?: number | null; label_style?: { color: string } | null;
  persons_and_teams?: { id: string; kind: string }[];
  date?: string | null; time?: string | null; from?: string | null; to?: string | null; start_date?: string | null; end_date?: string | null;
  number?: number | null; checked?: boolean | null; values?: { label: string }[]; tags?: { name: string }[];
  url?: string | null; url_text?: string | null; email?: string | null; phone?: string | null; rating?: number | null; address?: string | null; color?: string | null;
  duration?: number | null; history?: { started_at: string | null; ended_at: string | null; started_user_id: string | null }[];
  display_value?: string | null; linked_item_ids?: string[];
}
interface MUpdate { text_body: string | null; created_at: string; creator: { id: string; name: string } | null; replies?: MUpdate[] }
interface MItem { id: string; name: string; created_at: string | null; creator_id: string | null; group: { id: string } | null; column_values: MValue[]; subitems?: MItem[] | null; updates?: MUpdate[] }

const VALUES = `id type text
  ... on StatusValue { index label_style { color } }
  ... on PeopleValue { persons_and_teams { id kind } }
  ... on DateValue { date time }
  ... on TimelineValue { from to }
  ... on WeekValue { start_date end_date }
  ... on NumbersValue { number }
  ... on CheckboxValue { checked }
  ... on DropdownValue { values { label } }
  ... on TagsValue { tags { name } }
  ... on LinkValue { url url_text }
  ... on EmailValue { email }
  ... on PhoneValue { phone }
  ... on RatingValue { rating }
  ... on LocationValue { address }
  ... on ColorPickerValue { color }
  ... on TimeTrackingValue { duration history { started_at ended_at started_user_id } }
  ... on BoardRelationValue { display_value }
  ... on MirrorValue { display_value }
  ... on FormulaValue { display_value }
  ... on DependencyValue { linked_item_ids }`;

const itemFields = (comments: boolean) => `id name created_at creator_id group { id } column_values { ${VALUES} }
  subitems { id name created_at creator_id column_values { column { title } ${VALUES} } }
  ${comments ? "updates(limit: 100) { text_body created_at creator { id name } replies { text_body created_at creator { id name } } }" : ""}`;

export async function mondayQuery<T>(token: string, query: string, variables: Record<string, unknown> = {}, retried = false): Promise<T> {
  const res = await fetch(API, {
    method: "POST",
    headers: { Authorization: token, "Content-Type": "application/json", "API-Version": VERSION },
    body: JSON.stringify({ query, variables }),
  }).catch(() => badRequest("Couldn't reach monday.com. Try again in a moment."));
  if (res.status === 401 || res.status === 403) badRequest("monday.com didn't accept that token. Copy it again from your monday.com profile, under Developers.");
  const body = (await res.json().catch(() => ({}))) as { data?: T; errors?: { message: string; extensions?: { code?: string; retry_in_seconds?: number } }[]; error_message?: string };
  const e = body.errors?.[0];
  const busy = res.status === 429 || /complexity|rate.?limit|concurrency/i.test(e?.extensions?.code ?? "");
  if (busy && !retried) {
    await new Promise((r) => setTimeout(r, Math.min(60, Number(e?.extensions?.retry_in_seconds ?? res.headers.get("Retry-After")) || 15) * 1000));
    return mondayQuery(token, query, variables, true);
  }
  if (busy) badRequest("monday.com is limiting requests right now. Wait a minute and try again.");
  if (e || !body.data) {
    console.warn("monday import", res.status, e?.extensions?.code ?? "", e?.message?.slice(0, 200) ?? "");
    if (/not authenticated|unauthor/i.test(e?.message ?? body.error_message ?? "")) badRequest("monday.com didn't accept that token. Copy it again from your monday.com profile, under Developers.");
    badRequest("monday.com couldn't answer. Try again in a moment.");
  }
  return body.data!;
}

export async function mondayBoards(token: string) {
  const boards: { id: string; name: string; items: number; workspace: string }[] = [];
  let account = "";
  for (let page = 1; page <= 10; page++) {
    const d = await mondayQuery<{ me: { account: { name: string } }; boards: { id: string; name: string; type: string; items_count: number; workspace: { name: string } | null }[] }>(
      token,
      "query ($page: Int!) { me { account { name } } boards(limit: 100, page: $page, order_by: used_at, state: active) { id name type items_count workspace { name } } }",
      { page },
    );
    account = d.me.account.name;
    boards.push(...d.boards.filter((b) => b.type === "board").map((b) => ({ id: b.id, name: b.name, items: b.items_count, workspace: b.workspace?.name ?? "Main workspace" })));
    if (d.boards.length < 100) break;
  }
  return { account, boards };
}

/** What each monday column becomes. Kinds left out here can't be copied, and are listed for the person. */
const TYPES: Record<string, ColumnType> = {
  status: "status", people: "people", person: "people", date: "date", timeline: "timeline", week: "timeline", numbers: "numbers", text: "text", long_text: "long_text",
  dropdown: "dropdown", tags: "tags", checkbox: "checkbox", link: "link", email: "email", phone: "phone", rating: "rating", location: "location", color_picker: "color",
  time_tracking: "time_tracking", dependency: "dependency", creation_log: "creation_log",
  // these hold what monday showed on the day of the copy
  board_relation: "text", mirror: "text", formula: "text", country: "text", hour: "text", world_clock: "text", vote: "text", item_id: "text", auto_number: "text", team: "text",
};
const SNAPSHOT = new Set(["board_relation", "mirror", "formula"]);
const SILENT = new Set(["name", "subtasks", "last_updated", "button"]);

const color = (c: string | undefined, i: number) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? c! : GROUP_COLORS[i % GROUP_COLORS.length]);

function settingsFor(c: MColumn, type: ColumnType): Column["settings"] {
  const s = parseJSON<Record<string, unknown>>(c.settings_str, {});
  if (type === "status") {
    const done = (s.done_colors as number[]) ?? [];
    const labels = (s.labels as Record<string, string>) ?? {};
    const colors = (s.labels_colors as Record<string, { color?: string }>) ?? {};
    const order = (s.labels_positions_v2 as Record<string, number>) ?? {};
    // monday counts one colour as done in every status column, also in ones like Priority or Channel. Here a done
    // label finishes the item, so it has to be a column about progress or a label that says so.
    const progress = /status|stage|state|progress|phase/i.test(c.title);
    return {
      labels: Object.entries(labels)
        .filter(([, l]) => l)
        .sort(([a], [b]) => (order[a] ?? +a) - (order[b] ?? +b))
        .map(([k, label], i) => ({ id: `m${k}`, label, color: color(colors[k]?.color, i), ...(meansDone(label) || (progress && done.includes(+k)) ? { done: true } : {}) })),
    };
  }
  if (type === "dropdown") return { options: ((s.labels as { id: number; name: string }[]) ?? []).map((l, i) => ({ id: `m${l.id}`, label: l.name, color: GROUP_COLORS[i % GROUP_COLORS.length] })) };
  if (type === "numbers") {
    const u = s.unit as { symbol?: string; custom_unit?: string; direction?: string } | undefined;
    const unit = u?.symbol === "custom" ? u.custom_unit : u?.symbol || u?.custom_unit;
    return { ...COLUMN_TYPE_MAP.numbers.defaultSettings?.(), ...(unit ? { unit, unitPosition: u?.direction === "left" ? "left" : "right" } : {}) };
  }
  return COLUMN_TYPE_MAP[type]?.defaultSettings?.() ?? {};
}

export async function importMondayBoard(env: Env, uid: string, input: { token: string; mondayBoardId: string; workspaceId: string; folderId?: string | null; kind: string; comments: boolean }) {
  const { token } = input;
  const users = new Map<string, { email: string; name: string }>();
  for (let page = 1; page <= 10; page++) {
    const d = await mondayQuery<{ users: { id: string; email: string; name: string }[] }>(token, "query ($page: Int!) { users(limit: 200, page: $page) { id email name } }", { page });
    for (const u of d.users) users.set(u.id, u);
    if (d.users.length < 200) break;
  }
  const d = await mondayQuery<{ boards: { id: string; name: string; description: string | null; items_count: number; groups: { id: string; title: string; color: string }[]; columns: MColumn[]; items_page: { cursor: string | null; items: MItem[] } }[] }>(
    token,
    `query ($id: [ID!]) { boards(ids: $id) { id name description items_count groups { id title color } columns { id title type settings_str } items_page(limit: ${PAGE}) { cursor items { ${itemFields(input.comments)} } } } }`,
    { id: [input.mondayBoardId] },
  );
  const src = d.boards[0];
  if (!src) badRequest("That board isn't there any more, or this token can't open it.");
  if (src.items_count > MAX_ITEMS) badRequest(`“${src.name}” has ${src.items_count.toLocaleString("en")} items. Boards of up to ${MAX_ITEMS.toLocaleString("en")} can be copied.`);
  const items = src.items_page.items;
  let cursor = src.items_page.cursor;
  while (cursor && items.length < MAX_ITEMS) {
    const next: { next_items_page: { cursor: string | null; items: MItem[] } } = await mondayQuery(token, `query ($cursor: String!) { next_items_page(limit: ${PAGE}, cursor: $cursor) { cursor items { ${itemFields(input.comments)} } } }`, { cursor });
    items.push(...next.next_items_page.items);
    cursor = next.next_items_page.cursor;
  }

  // ---- People: matched by email address
  const members = new Map((await all<{ id: string; email: string }>(env.DB, "SELECT u.id, u.email FROM users u JOIN workspace_members m ON m.user_id = u.id WHERE m.workspace_id = ?", input.workspaceId)).map((m) => [m.email.toLowerCase(), m.id]));
  const missing = new Set<string>();
  const person = (id: string | null | undefined, wanted = true) => {
    const u = id ? users.get(String(id)) : undefined;
    const here = u && members.get(u.email.toLowerCase());
    if (u && !here && wanted) missing.add(u.name);
    return here ?? null;
  };

  // ---- Columns
  const t = now();
  const boardId = newId("b_");
  const columns = new Map<string, Column>(); // by monday id
  const notCopied: string[] = [], snapshots: string[] = [];
  const addColumn = (key: string, title: string, type: ColumnType, settings: Column["settings"]) => {
    const col = { id: `${type.slice(0, 6)}_${newId("", 8)}`, board_id: boardId, title: title.slice(0, 200), type, settings, position: (columns.size + 1) * 1024 } as Column;
    columns.set(key, col);
    return col;
  };
  for (const c of src.columns) {
    if (SILENT.has(c.type)) continue;
    const type = TYPES[c.type];
    if (!type) notCopied.push(c.title);
    else {
      if (SNAPSHOT.has(c.type)) snapshots.push(c.title);
      addColumn(c.id, c.title, type, settingsFor(c, type));
    }
  }
  // subitems have columns of their own on monday; here they share the board's, so match them by name, then by kind
  const subColumns = new Map<string, Column | null>();
  const subColumn = (v: MValue) => {
    if (subColumns.has(v.id)) return subColumns.get(v.id)!;
    const type = SILENT.has(v.type) ? undefined : TYPES[v.type];
    const same = [...columns.values()].filter((c) => c.type === type);
    const title = v.column?.title ?? v.type;
    const col = !type ? null : same.find((c) => c.title.toLowerCase() === title.toLowerCase()) ?? (["people", "date", "status"].includes(type) && same.length === 1 ? same[0] : addColumn(`sub:${v.id}`, title, type, type === "status" ? { labels: [] } : COLUMN_TYPE_MAP[type]?.defaultSettings?.() ?? {}));
    subColumns.set(v.id, col);
    return col;
  };

  const ids = new Map<string, string>();
  for (const i of items) for (const x of [i, ...(i.subitems ?? [])]) ids.set(x.id, newId("i_"));

  const time: D1PreparedStatement[] = [];
  const value = (col: Column, v: MValue, itemId: string): unknown => {
    switch (col.type) {
      case "status":
        return v.text ? { label: labelId(col, v.text, v.label_style?.color && color(v.label_style.color, 0)) } : null;
      case "people": {
        const who = [...new Set((v.persons_and_teams ?? []).filter((p) => p.kind === "person").map((p) => person(p.id)).filter(Boolean))];
        return who.length ? { ids: who } : null;
      }
      case "date":
        if (!v.date) return null;
        if (v.time) col.settings.includeTime = true;
        return { date: v.date.slice(0, 10), ...(v.time ? { time: v.time.slice(0, 5) } : {}) };
      case "timeline": {
        const from = (v.from ?? v.start_date)?.slice(0, 10), to = (v.to ?? v.end_date)?.slice(0, 10);
        return from && to ? { from, to } : null;
      }
      case "numbers":
        if (typeof v.number !== "number") return null;
        col.settings.decimals = Math.max(col.settings.decimals ?? 0, Math.min(2, `${v.number}`.split(".")[1]?.length ?? 0));
        return v.number;
      case "rating":
        return v.rating || null;
      case "checkbox":
        return v.checked ? { checked: true } : null;
      case "dropdown":
      case "tags": {
        const names = (v.values?.map((x) => x.label) ?? v.tags?.map((x) => x.name) ?? []).filter(Boolean);
        return names.length ? { ids: names.map((n) => optionId(col, n)) } : null;
      }
      case "link":
        return v.url ? { url: v.url, ...(v.url_text && v.url_text !== v.url ? { text: v.url_text } : {}) } : null;
      case "email":
        return v.email || null;
      case "phone":
        return v.phone || null;
      case "location":
        return v.address ? { address: v.address } : null;
      case "color":
        return v.color || null;
      case "dependency": {
        const on = (v.linked_item_ids ?? []).map((x) => ids.get(String(x))).filter(Boolean);
        return on.length ? { ids: on } : null;
      }
      case "time_tracking": {
        if (!v.duration) return null;
        const past = (v.history ?? []).flatMap((h) => {
          const from = Date.parse(h.started_at ?? ""), to = Date.parse(h.ended_at ?? "");
          return to > from ? [{ from, seconds: Math.round((to - from) / 1000), who: person(h.started_user_id) }] : [];
        });
        // sessions that don't add up to monday's total (some were typed in) go in as one entry with that total
        const whole = Math.abs(past.reduce((n, h) => n + h.seconds, 0) - v.duration) <= past.length ? past : [{ from: past[0]?.from ?? t, seconds: v.duration, who: null }];
        for (const h of whole) time.push(env.DB.prepare("INSERT INTO time_entries (id, item_id, column_id, user_id, started_at, seconds, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(newId("te_"), itemId, col.id, h.who, h.from, h.seconds, t));
        return { total: whole.reduce((n, h) => n + h.seconds, 0) };
      }
      case "creation_log":
        return null; // from the item itself
      case "long_text":
        return v.text ? v.text.slice(0, 20_000) : null;
      default:
        return (v.display_value || v.text || "").slice(0, 2000) || null;
    }
  };

  // ---- Items, subitems and comments
  const groupIds = new Map(src.groups.map((g) => [g.id, newId("g_")]));
  const first = [...groupIds.values()][0] ?? newId("g_");
  if (!groupIds.size) groupIds.set("", first);
  const rows: D1PreparedStatement[] = [], comments: D1PreparedStatement[] = [];
  let subitems = 0, commentCount = 0;
  const when = (s: string | null) => Date.parse(s ?? "") || t;
  const addItem = (i: MItem, groupId: string, parentId: string | null, position: number) => {
    const id = ids.get(i.id)!;
    const vals: Record<string, unknown> = {};
    for (const v of i.column_values) {
      const col = parentId ? (hasValue(v) ? subColumn(v) : null) : columns.get(v.id);
      const nv = col && value(col, v, id);
      if (col && nv !== null && nv !== undefined && nv !== "") vals[col.id] = nv;
    }
    rows.push(env.DB.prepare("INSERT INTO items (id, board_id, group_id, parent_id, name, vals, position, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(id, boardId, groupId, parentId, (i.name || "Untitled").slice(0, 500), JSON.stringify(vals), position * 1024, person(i.creator_id, false), when(i.created_at), t));
    const say = (u: MUpdate, replyTo: string | null) => {
      const text = u.text_body?.trim();
      if (!text) return replyTo;
      const who = person(u.creator?.id, false);
      const cid = newId("up_");
      comments.push(env.DB.prepare("INSERT INTO updates (id, item_id, board_id, parent_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(cid, id, boardId, replyTo, who ?? uid, (who ? text : `**${(u.creator?.name ?? "Someone").replace(/[*_[\]\\]/g, "")} on monday.com:**\n${text}`).slice(0, 50_000), when(u.created_at)));
      commentCount++;
      return cid;
    };
    for (const u of i.updates ?? []) {
      const cid = say(u, null);
      if (cid) for (const r of u.replies ?? []) say(r, cid);
    }
    (i.subitems ?? []).forEach((s, n) => { subitems++; addItem(s, groupId, id, n + 1); });
  };
  items.forEach((i, n) => addItem(i, groupIds.get(i.group?.id ?? "") ?? first, null, n + 1));

  // ---- Save. The columns go in last to be made and first to be saved: reading the values adds labels to them.
  const position = await nextPosition(env.DB, "boards", "workspace_id = ?", input.workspaceId);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO boards (id, workspace_id, folder_id, name, description, kind, owner_id, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(boardId, input.workspaceId, input.folderId ?? null, src.name.slice(0, 200), src.description?.slice(0, 5000) || null, input.kind, uid, position, t, t),
    env.DB.prepare("INSERT INTO board_members (board_id, user_id, role) VALUES (?, ?, 'owner')").bind(boardId, uid),
    env.DB.prepare("INSERT INTO views (id, board_id, name, type, settings, position, created_at) VALUES (?, ?, 'Main table', 'table', '{}', 0, ?)").bind(newId("v_"), boardId, t),
  ]);
  try {
    const groups = src.groups.length ? src.groups : [{ id: "", title: "Items", color: "" }];
    await inBatches(env, [
      ...groups.map((g, i) => env.DB.prepare("INSERT INTO groups_ (id, board_id, name, color, position) VALUES (?, ?, ?, ?, ?)").bind(groupIds.get(g.id)!, boardId, g.title.slice(0, 200), color(g.color, i), (i + 1) * 1024)),
      ...[...columns.values()].map((c) => env.DB.prepare("INSERT INTO columns (id, board_id, title, type, settings, width, position) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(c.id, boardId, c.title, c.type, JSON.stringify(c.settings), COLUMN_TYPE_MAP[c.type]?.defaultWidth ?? 150, c.position)),
      ...rows,
      ...comments,
      ...time,
    ]);
  } catch (err) {
    await env.DB.prepare("DELETE FROM boards WHERE id = ?").bind(boardId).run(); // no half boards
    throw err;
  }
  return { id: boardId, name: src.name, items: items.length, subitems, comments: commentCount, people: [...missing].sort(), notCopied, snapshots };
}

/** Subitem columns are only made for ones that hold something. */
const hasValue = (v: MValue) => !!(v.text || v.display_value || v.persons_and_teams?.length || v.checked || v.duration);
