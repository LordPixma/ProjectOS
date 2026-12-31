import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import type { Column, Item, AutomationTrigger, AutomationAction, ColumnType } from "../../shared/types";
import { all, badRequest, first, loadUpdates, parseJSON, toItem, qs } from "../lib/db";
import { requireBoard, requireItem, requireWorkspace, visibleBoardIds } from "../lib/perms";
import { chat, chatJSON, embed, itemToText } from "../lib/ai";
import { boardColumns, createItem, getItem, setColumnValue, type Actor } from "../lib/items";
import { loadBundle } from "./boards";
import { instantiateBoard, type BoardSpec } from "../lib/templates";
import { COLUMN_TYPE_MAP, newId, PALETTE } from "../../shared/columns";
import { track, type Waiter, indexBoardLater } from "../lib/events";
import { HTTPException } from "hono/http-exception";

const r = new Hono<AppEnv>();

r.use("*", async (c, next) => {
  if (!c.env.AI) throw new HTTPException(503, { message: "Workers AI is not configured" });
  const { success } = await c.env.API_LIMITER.limit({ key: `ai:${c.get("user").id}` }).catch(() => ({ success: true }));
  if (!success) throw new HTTPException(429, { message: "Slow down a little" });
  track(c.env, "ai." + c.req.path.split("/").pop());
  await next();
});

const SYSTEM = "You are ProjectOS AI, a concise assistant inside a work-management app (boards, groups, items, columns). Be practical and brief.";

r.post("/summarize-item", async (c) => {
  const { itemId } = z.object({ itemId: z.string() }).parse(await c.req.json());
  const board = await requireItem(c.env, itemId, c.get("user").id);
  const b = await loadBundle(c.env, board, c.get("user").id);
  const item = b.items.find((i) => i.id === itemId) ?? (await getItem(c.env, itemId));
  const users = Object.fromEntries(b.members.map((m) => [m.id, { name: m.name }]));
  const ctx = { users, related: b.related, relatedColumns: b.relatedColumns };
  const updates = await loadUpdates(c.env.DB, itemId);
  const subs = b.items.filter((i) => i.parent_id === itemId);
  const text = [
    `Item: ${itemToText(item, b.columns, ctx, b.groups.find((g) => g.id === item.group_id)?.name)}`,
    subs.length ? `Subitems:\n${subs.map((s) => "- " + itemToText(s, b.columns, ctx)).join("\n")}` : "",
    updates.length
      ? `Updates (oldest first):\n${updates.map((u) => `- ${users[u.user_id]?.name ?? "Someone"} (${new Date(u.created_at).toISOString().slice(0, 10)}): ${u.body.replace(/<[^>]+>/g, "").slice(0, 600)}`).join("\n")}`
      : "No updates yet.",
  ].join("\n\n");
  const summary = await chat(c.env, [
    { role: "system", content: SYSTEM },
    { role: "user", content: `Summarise the current state of this work item in 3–5 bullet points, then list any blockers and suggested next steps.\n\n${text}` },
  ]);
  return c.json({ summary });
});

r.post("/write", async (c) => {
  const body = z.object({ text: z.string().max(20000), instruction: z.string().max(500).default("Improve the writing: clearer, concise, friendly and professional.") }).parse(await c.req.json());
  const text = await chat(c.env, [
    { role: "system", content: SYSTEM + " Return only the rewritten text, no preamble." },
    { role: "user", content: `${body.instruction}\n\n---\n${body.text}` },
  ]);
  return c.json({ text: text.trim() });
});

r.post("/generate-items", async (c) => {
  const body = z.object({ boardId: z.string(), groupId: z.string().optional(), prompt: z.string().min(3).max(2000), count: z.number().min(1).max(30).default(8) }).parse(await c.req.json());
  const board = await requireBoard(c.env, body.boardId, c.get("user").id, "manage");
  const columns = await boardColumns(c.env, board.id);
  const editable = columns.filter((x) => ["status", "text", "numbers", "date", "dropdown", "long_text"].includes(x.type));
  const schema = editable.map((x) => `- "${x.title}" (${x.type}${x.type === "status" ? `: one of ${x.settings.labels?.map((l) => `"${l.label}"`).join(", ")}` : x.type === "dropdown" ? `: one of ${x.settings.options?.map((o) => `"${o.label}"`).join(", ")}` : x.type === "date" ? ": YYYY-MM-DD" : ""})`).join("\n");
  const out = await chatJSON<{ items: { name: string; values?: Record<string, unknown>; subitems?: string[] }[] }>(c.env, [
    { role: "system", content: SYSTEM },
    {
      role: "user",
      content: `Board "${board.name}". Today is ${new Date().toISOString().slice(0, 10)}. Create up to ${body.count} ${board.item_noun}s for: ${body.prompt}\n\nColumns you may fill:\n${schema}\n\nRespond with JSON: {"items":[{"name":"...","values":{"<column title>":"<value>"},"subitems":["..."]}]}`,
    },
  ], { maxTokens: 2500 });
  const created: Item[] = [];
  const actor: Actor = { userId: c.get("user").id };
  for (const it of (out.items ?? []).slice(0, body.count)) {
    if (!it?.name) continue;
    const vals = mapValuesByTitle(columns, it.values ?? {});
    const item = await createItem(c.env, c.executionCtx, actor, { boardId: board.id, groupId: body.groupId, name: String(it.name), vals });
    created.push(item);
    for (const s of (it.subitems ?? []).slice(0, 10)) await createItem(c.env, c.executionCtx, actor, { boardId: board.id, parentId: item.id, name: String(s) });
  }
  return c.json({ created: created.length, items: created });
});

function mapValuesByTitle(columns: Column[], values: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [title, raw] of Object.entries(values)) {
    const col = columns.find((x) => x.title.toLowerCase() === title.toLowerCase());
    if (!col || raw === null || raw === undefined || raw === "") continue;
    out[col.id] = coerce(col, raw);
    if (out[col.id] === null) delete out[col.id];
  }
  return out;
}

function coerce(col: Column, raw: unknown): unknown {
  const s = String(Array.isArray(raw) ? raw[0] : raw).trim();
  switch (col.type) {
    case "status": {
      const l = col.settings.labels?.find((x) => x.label.toLowerCase() === s.toLowerCase() || x.id === s);
      return l ? { label: l.id } : null;
    }
    case "dropdown":
    case "tags": {
      const labels = (Array.isArray(raw) ? raw : String(raw).split(",")).map((x) => String(x).trim().toLowerCase());
      const ids = (col.settings.options ?? []).filter((o) => labels.includes(o.label.toLowerCase())).map((o) => o.id);
      return ids.length ? { ids } : null;
    }
    case "numbers":
    case "rating": {
      const n = parseFloat(s.replace(/[^0-9.\-]/g, ""));
      return isFinite(n) ? n : null;
    }
    case "date":
      return /^\d{4}-\d{2}-\d{2}/.test(s) ? { date: s.slice(0, 10) } : null;
    case "checkbox":
      return { checked: /^(true|yes|1)$/i.test(s) };
    default:
      return s;
  }
}

/** AI-fill one column for one item: used by the "AI column" action and the ai_fill automation. */
export async function aiFillValue(env: Env, ctx: Waiter, actor: Actor, item: Item, columns: Column[], columnId: string, prompt: string, extraCtx: Parameters<typeof itemToText>[2] = {}) {
  const col = columns.find((x) => x.id === columnId);
  if (!col) throw new Error("Unknown column");
  const choices =
    col.type === "status" ? col.settings.labels?.map((l) => l.label) : col.type === "dropdown" || col.type === "tags" ? col.settings.options?.map((o) => o.label) : undefined;
  const instruction = choices
    ? `Answer with exactly one of: ${choices.map((x) => `"${x}"`).join(", ")}.`
    : col.type === "numbers" || col.type === "rating"
      ? "Answer with a single number only."
      : col.type === "date"
        ? "Answer with a single date as YYYY-MM-DD only."
        : "Answer with the value only (no preamble), at most 2 sentences.";
  const answer = await chat(env, [
    { role: "system", content: SYSTEM + " You fill in a single field of a work item." },
    { role: "user", content: `Item: ${itemToText(item, columns, extraCtx)}\n\nTask for column "${col.title}": ${prompt}\n${instruction}` },
  ], { maxTokens: 200, temperature: 0.1 });
  const cleaned = answer.trim().replace(/^["'`]+|["'`.]+$/g, "");
  const v = coerce(col, cleaned);
  if (v === null) return null;
  return setColumnValue(env, ctx, actor, item.id, col.id, v);
}

r.post("/fill-column", async (c) => {
  const body = z.object({ boardId: z.string(), columnId: z.string(), itemIds: z.array(z.string()).min(1).max(50), prompt: z.string().min(2).max(1000) }).parse(await c.req.json());
  const board = await requireBoard(c.env, body.boardId, c.get("user").id, "manage");
  const b = await loadBundle(c.env, board, c.get("user").id);
  const users = Object.fromEntries(b.members.map((m) => [m.id, { name: m.name }]));
  let filled = 0;
  const errors: string[] = [];
  for (const id of body.itemIds) {
    const item = b.items.find((i) => i.id === id);
    if (!item) continue;
    try {
      if (await aiFillValue(c.env, c.executionCtx, { userId: c.get("user").id }, item, b.columns, body.columnId, body.prompt, { users, related: b.related })) filled++;
    } catch (e) {
      errors.push(String(e));
    }
  }
  return c.json({ filled, errors: errors.slice(0, 3) });
});

/** "Ask your board / workspace" assistant: retrieval via Vectorize (when indexed) + board snapshot. */
r.post("/ask", async (c) => {
  const body = z.object({ question: z.string().min(2).max(2000), boardId: z.string().optional(), workspaceId: z.string().optional(), history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(4000) })).max(10).default([]) }).parse(await c.req.json());
  const uid = c.get("user").id;
  let context = "";
  const sources: { id: string; name: string; board_id: string }[] = [];
  if (body.boardId) {
    const board = await requireBoard(c.env, body.boardId, uid);
    const b = await loadBundle(c.env, board, uid);
    const users = Object.fromEntries(b.members.map((m) => [m.id, { name: m.name }]));
    const ctx = { users, related: b.related, relatedColumns: b.relatedColumns };
    const lines = b.items.filter((i) => !i.parent_id).slice(0, 300).map((i) => "- " + itemToText(i, b.columns, ctx, b.groups.find((g) => g.id === i.group_id)?.name));
    context = `Board "${board.name}" (${b.items.length} items; groups: ${b.groups.map((g) => g.name).join(", ")}; members: ${b.members.map((m) => m.name).join(", ")})\n${lines.join("\n")}`;
  } else {
    const wsId = body.workspaceId;
    if (wsId) await requireWorkspace(c.env, wsId, uid);
    const allowed = new Set(await visibleBoardIds(c.env, uid, wsId));
    let ids: string[] = [];
    try {
      const res = await c.env.VECTORS.query(await embed(c.env, body.question), { topK: 25, ...(wsId ? { filter: { workspace_id: wsId } } : {}) });
      ids = res.matches.map((m) => m.id);
    } catch {
      /* Vectorize not available — fall back to recent items */
    }
    let rows: Record<string, unknown>[] = [];
    if (ids.length) rows = await all(c.env.DB, `SELECT i.*, b.name AS board_name FROM items i JOIN boards b ON b.id = i.board_id WHERE i.id IN (${qs(ids.length)}) AND i.deleted_at IS NULL`, ...ids);
    else if (allowed.size) {
      const bid = [...allowed].slice(0, 90);
      rows = await all(c.env.DB, `SELECT i.*, b.name AS board_name FROM items i JOIN boards b ON b.id = i.board_id WHERE i.board_id IN (${qs(bid.length)}) AND i.deleted_at IS NULL AND i.archived_at IS NULL ORDER BY i.updated_at DESC LIMIT 60`, ...bid);
    }
    rows = rows.filter((r) => allowed.has(r.board_id as string));
    const boardIds = [...new Set(rows.map((r) => r.board_id as string))];
    const cols = boardIds.length ? (await all(c.env.DB, `SELECT * FROM columns WHERE board_id IN (${qs(boardIds.length)})`, ...boardIds)).map((x) => ({ ...(x as unknown as Column), settings: parseJSON(x.settings, {}) })) : [];
    const users = Object.fromEntries((await all<{ id: string; name: string }>(c.env.DB, "SELECT id, name FROM users")).map((u) => [u.id, { name: u.name }]));
    context = rows
      .map((r) => {
        const it = toItem(r);
        sources.push({ id: it.id, name: it.name, board_id: it.board_id });
        return `- [${r.board_name}] ${itemToText(it, cols.filter((x) => x.board_id === it.board_id), { users })}`;
      })
      .join("\n");
  }
  const answer = await chat(c.env, [
    { role: "system", content: `${SYSTEM} Today is ${new Date().toISOString().slice(0, 10)}. Answer using ONLY the workspace data below. If the data doesn't contain the answer, say so. Use short markdown (bullets, bold).\n\nDATA:\n${context.slice(0, 24000)}` },
    ...body.history,
    { role: "user", content: body.question },
  ], { maxTokens: 900 });
  return c.json({ answer, sources: sources.slice(0, 10) });
});

/** Natural-language → whole board. */
r.post("/build-board", async (c) => {
  const body = z.object({ workspaceId: z.string(), prompt: z.string().min(3).max(2000), folderId: z.string().nullable().optional() }).parse(await c.req.json());
  const uid = c.get("user").id;
  await requireWorkspace(c.env, body.workspaceId, uid, "edit");
  const types = Object.keys(COLUMN_TYPE_MAP).filter((t) => !["mirror", "board_relation", "dependency", "formula", "creation_log", "last_updated", "item_id"].includes(t));
  const spec = await chatJSON<{
    name: string;
    icon?: string;
    itemNoun?: string;
    groups: string[];
    columns: { title: string; type: string; labels?: { label: string; done?: boolean }[]; options?: string[] }[];
    items: { name: string; group: number; values?: Record<string, unknown> }[];
    views?: string[];
  }>(c.env, [
    { role: "system", content: SYSTEM + " You design boards." },
    {
      role: "user",
      content: `Design a board for: ${body.prompt}\nToday is ${new Date().toISOString().slice(0, 10)}.\nAllowed column types: ${types.join(", ")}.\nReturn JSON: {"name":"...","icon":"<one emoji>","itemNoun":"task","groups":["..."],"columns":[{"title":"...","type":"status","labels":[{"label":"Done","done":true}]},{"title":"...","type":"dropdown","options":["..."]}],"items":[{"name":"...","group":0,"values":{"<column title>":"<value>"}}],"views":["kanban","calendar","timeline","chart"]}\nUse 2–5 groups, 4–8 columns, 5–12 realistic example items.`,
    },
  ], { maxTokens: 3000 });
  if (!spec?.name || !Array.isArray(spec.columns)) badRequest("AI could not design a board — try rephrasing");
  const columns: BoardSpec["columns"] = spec.columns
    .filter((x) => types.includes(x.type))
    .slice(0, 12)
    .map((x) => ({
      title: x.title,
      type: x.type as ColumnType,
      settings:
        x.type === "status"
          ? { labels: (x.labels?.length ? x.labels : [{ label: "Working on it" }, { label: "Done", done: true }, { label: "Stuck" }]).map((l, i) => ({ id: newId("l", 5), label: l.label, done: !!l.done, color: l.done ? "#00c875" : PALETTE[(i + 1) % 6] })) }
          : x.type === "dropdown" || x.type === "tags"
            ? { options: (x.options ?? []).map((o, i) => ({ id: `o${i + 1}`, label: o, color: PALETTE[i % 12] })) }
            : undefined,
    }));
  const full: BoardSpec = {
    name: spec.name,
    icon: spec.icon,
    itemNoun: spec.itemNoun,
    groups: (spec.groups ?? ["To do"]).slice(0, 8).map((n) => ({ name: n })),
    columns,
    items: (spec.items ?? []).slice(0, 30).map((it) => {
      const vals: Record<string, unknown> = {};
      for (const [t, v] of Object.entries(it.values ?? {})) {
        const col = columns.find((x) => x.title.toLowerCase() === t.toLowerCase());
        if (!col) continue;
        if (col.type === "status") vals[col.title] = col.settings?.labels?.find((l) => l.label.toLowerCase() === String(v).toLowerCase())?.id;
        else if (col.type === "dropdown" || col.type === "tags") vals[col.title] = (col.settings?.options ?? []).filter((o) => String(v).toLowerCase().includes(o.label.toLowerCase())).map((o) => o.id);
        else if (col.type === "people") continue;
        else if (col.type === "numbers" || col.type === "rating") vals[col.title] = parseFloat(String(v)) || undefined;
        else if (col.type === "checkbox") vals[col.title] = { checked: !!v };
        else if (col.type === "timeline") continue;
        else vals[col.title] = String(v);
        if (vals[col.title] === undefined) delete vals[col.title];
      }
      return { name: it.name, group: Math.max(0, Math.min((spec.groups?.length ?? 1) - 1, it.group ?? 0)), vals };
    }),
    views: (spec.views ?? [])
      .filter((v) => ["kanban", "calendar", "timeline", "chart"].includes(v))
      .map((v) => {
        const status = columns.find((x) => x.type === "status");
        const date = columns.find((x) => x.type === "date");
        const tl = columns.find((x) => x.type === "timeline");
        const settings: Record<string, unknown> =
          v === "kanban" && status ? { groupBy: "@" + status.title } : v === "calendar" && date ? { dateColumnId: "@" + date.title } : v === "timeline" && tl ? { timelineColumnId: "@" + tl.title } : v === "chart" && status ? { chart: { type: "pie", xColumnId: "@" + status.title, agg: "count" } } : {};
        return { name: v[0].toUpperCase() + v.slice(1), type: v as "kanban", settings };
      }),
  };
  const id = await instantiateBoard(c.env, body.workspaceId, uid, full, { folderId: body.folderId });
  indexBoardLater(c.env, c.executionCtx, body.workspaceId, id);
  return c.json({ id });
});

/** Natural-language → automation draft (client reviews, then saves). */
r.post("/automation", async (c) => {
  const body = z.object({ boardId: z.string(), prompt: z.string().min(3).max(1000) }).parse(await c.req.json());
  const board = await requireBoard(c.env, body.boardId, c.get("user").id, "manage");
  const b = await loadBundle(c.env, board, c.get("user").id);
  const colDesc = b.columns.map((x) => `${x.id} = "${x.title}" (${x.type}${x.type === "status" ? ` labels: ${x.settings.labels?.map((l) => `${l.id}="${l.label}"`).join(", ")}` : ""})`).join("\n");
  const groupDesc = b.groups.map((g) => `${g.id} = "${g.name}"`).join("\n");
  const userDesc = b.members.map((m) => `${m.id} = ${m.name}`).join("\n");
  const draft = await chatJSON<{ name: string; trigger: AutomationTrigger; actions: AutomationAction[]; conditions?: unknown[] }>(c.env, [
    { role: "system", content: SYSTEM + " You convert plain-English rules into automation JSON." },
    {
      role: "user",
      content: `Rule: "${body.prompt}"

Columns:\n${colDesc}\nGroups:\n${groupDesc}\nPeople:\n${userDesc}

Trigger types: item_created, status_changed{columnId,value:labelId}, column_changed{columnId}, person_assigned{columnId}, item_moved_to_group{groupId}, update_created, date_arrives{columnId,offsetDays,hour}, recurring{every:"day"|"weekday"|"week"|"month",hour,weekday}, subitem_created, form_submitted.
Action types: set_status{columnId,value:labelId}, set_column{columnId,value}, assign_person{columnId,userIds}, clear_column{columnId}, set_date_today{columnId}, move_to_group{groupId}, create_item{groupId,name}, create_subitem{name}, duplicate_item, archive_item, notify{userIds|peopleColumnId,text}, create_update{text}, send_email{userIds|peopleColumnId,text}, webhook{url}, ai_fill{columnId,prompt}, wait{minutes}.
Text may use {item.name} and {Column Title} placeholders.
Return JSON: {"name":"short description","trigger":{...},"conditions":[{"columnId":"...","op":"is","value":"..."}],"actions":[{...}]}`,
    },
  ], { maxTokens: 800 });
  return c.json(draft);
});

export default r;
