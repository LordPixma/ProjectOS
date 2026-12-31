import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import type { Board, Column, Item, Member } from "../../shared/types";
import { all, badRequest, first, notFound, now, run, toColumn, toGroup, toItem, toView, nextPosition, qs, parseJSON, toBoard, sentOnly } from "../lib/db";
import { requireBoard, requireWorkspace, visibleBoardIds, workspaceRole } from "../lib/perms";
import { COLUMN_TYPE_MAP, GROUP_COLORS, newId, valueToText } from "../../shared/columns";
import { withComputed } from "../../shared/derived";
import { broadcast, logActivity, track, indexBoardLater } from "../lib/events";
import { templates, instantiateBoard, templateList, type BoardSpec } from "../lib/templates";
import { createItem } from "../lib/items";
import { dropLive } from "../realtime";

const r = new Hono<AppEnv>();

/** Guests see who's on the board or named in it, without email addresses, and not the rest of the workspace. */
async function peopleForGuest(env: Env, board: Board, members: Member[], items: Record<string, unknown>[], userId: string | null) {
  const rows = await all<{ id: string }>(env.DB, "SELECT user_id AS id FROM board_members WHERE board_id = ?1 UNION SELECT user_id FROM updates WHERE board_id = ?1", board.id);
  const ids = new Set([board.owner_id, userId, ...rows.map((r) => r.id), ...items.map((i) => i.created_by as string)]);
  const text = items.map((i) => i.vals).join();
  return members.filter((m) => ids.has(m.id) || text.includes(m.id)).map((m) => (m.id === userId ? m : { ...m, email: "" }));
}

export async function loadBundle(env: Env, board: Board, userId: string | null, opts: { includeArchived?: boolean } = {}) {
  const [groups, columns, items, views, members, counts] = await Promise.all([
    all(env.DB, "SELECT * FROM groups_ WHERE board_id = ? AND archived_at IS NULL ORDER BY position", board.id),
    all(env.DB, "SELECT * FROM columns WHERE board_id = ? ORDER BY position", board.id),
    all(env.DB, `SELECT * FROM items WHERE board_id = ? AND deleted_at IS NULL ${opts.includeArchived ? "" : "AND archived_at IS NULL"} ORDER BY position`, board.id),
    all(env.DB, "SELECT * FROM views WHERE board_id = ? AND (owner_id IS NULL OR owner_id = ?) ORDER BY position", board.id, userId ?? ""),
    all<Member>(
      env.DB,
      `SELECT u.id, u.email, u.name, u.color, u.title, u.avatar_key, COALESCE(wm.role, 'guest') AS role
         FROM users u
         LEFT JOIN workspace_members wm ON wm.user_id = u.id AND wm.workspace_id = ?1
        WHERE wm.user_id IS NOT NULL OR u.id IN (SELECT user_id FROM board_members WHERE board_id = ?2)
        ORDER BY u.name`,
      board.workspace_id,
      board.id,
    ),
    all<{ item_id: string; n: number }>(env.DB, "SELECT item_id, COUNT(*) AS n FROM updates WHERE board_id = ? GROUP BY item_id", board.id),
  ]);
  const cols = columns.map(toColumn);
  const countMap = new Map(counts.map((x) => [x.item_id, x.n]));
  const itemList = items.map((r) => ({ ...toItem(r), update_count: countMap.get(r.id as string) ?? 0 }));

  // Related items for connect-boards / dependency columns + their board columns (for mirror)
  const relIds = new Set<string>();
  for (const it of itemList)
    for (const c of cols) if (c.type === "board_relation" || c.type === "dependency") for (const id of (it.vals[c.id] as { ids?: string[] } | null)?.ids ?? []) relIds.add(id);
  const related: Record<string, { id: string; name: string; board_id: string; vals: Record<string, unknown> }> = {};
  const ids = [...relIds].slice(0, 2000);
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const rows = await all(env.DB, `SELECT id, name, board_id, vals FROM items WHERE id IN (${qs(chunk.length)}) AND deleted_at IS NULL`, ...chunk);
    for (const r of rows) related[r.id as string] = { id: r.id as string, name: r.name as string, board_id: r.board_id as string, vals: parseJSON(r.vals, {}) };
  }
  const allRelBoardIds = [...new Set(cols.flatMap((c) => (c.type === "board_relation" ? c.settings.boardIds ?? [] : [])))].filter((b) => b !== board.id);
  const seen = board.guest && userId ? new Set(await visibleBoardIds(env, userId, board.workspace_id)) : null;
  const relBoardIds = seen ? allRelBoardIds.filter((b) => seen.has(b)) : allRelBoardIds;
  if (seen) for (const [id, r] of Object.entries(related)) if (r.board_id !== board.id && !seen.has(r.board_id)) delete related[id];
  const relatedColumns = relBoardIds.length ? (await all(env.DB, `SELECT * FROM columns WHERE board_id IN (${qs(relBoardIds.length)})`, ...relBoardIds)).map(toColumn) : [];
  return { board, groups: groups.map(toGroup), columns: cols, items: itemList, views: views.map(toView), members: board.guest ? await peopleForGuest(env, board, members, items, userId) : members, related, relatedColumns: [...relatedColumns, ...cols] };
}

// ---- Templates ----
r.get("/templates", (c) => c.json(templateList()));

// ---- Boards ----
r.post("/", async (c) => {
  const body = z
    .object({
      workspaceId: z.string(),
      name: z.string().min(1).max(200).optional(),
      template: z.string().optional(),
      folderId: z.string().nullable().optional(),
      kind: z.enum(["public", "private", "shareable"]).default("public"),
      fromBoardId: z.string().optional(), // create from a saved custom template board
      withItems: z.boolean().default(true),
    })
    .parse(await c.req.json());
  const uid = c.get("user").id;
  await requireWorkspace(c.env, body.workspaceId, uid, "edit");
  let spec: BoardSpec;
  if (body.fromBoardId) {
    const src = await requireBoard(c.env, body.fromBoardId, uid);
    spec = await boardToSpec(c.env, src, body.withItems);
  } else {
    spec = templates()[body.template ?? "blank"] ?? templates().blank;
  }
  if (body.name) spec.name = body.name;
  const id = await instantiateBoard(c.env, body.workspaceId, uid, spec, { folderId: body.folderId, kind: body.kind, withItems: body.withItems });
  indexBoardLater(c.env, c.executionCtx, body.workspaceId, id);
  track(c.env, "board.created", [body.workspaceId, body.template ?? "custom"]);
  return c.json({ id });
});

export async function boardToSpec(env: Env, board: Board, withItems: boolean): Promise<BoardSpec> {
  const b = await loadBundle(env, board, null);
  const title = (id: string) => b.columns.find((c) => c.id === id)?.title ?? id;
  const remapVals = (vals: Record<string, unknown>) => Object.fromEntries(Object.entries(vals).map(([k, v]) => [title(k), v]));
  return {
    name: board.name,
    description: board.description ?? undefined,
    icon: board.icon ?? undefined,
    itemNoun: board.item_noun,
    groups: b.groups.map((g) => ({ name: g.name, color: g.color })),
    columns: b.columns.map((col) => ({ title: col.title, type: col.type, settings: col.settings, width: col.width })),
    items: withItems
      ? b.items
          .filter((i) => !i.parent_id)
          .map((i) => ({
            group: b.groups.findIndex((g) => g.id === i.group_id),
            name: i.name,
            // raw values; instantiateBoard wraps scalars only for status/date/dropdown — so unwrap those here
            vals: Object.fromEntries(
              Object.entries(remapVals(i.vals)).map(([t, v]) => {
                const col = b.columns.find((c) => c.title === t);
                if (col?.type === "status") return [t, (v as { label?: string })?.label];
                if (col?.type === "date") return [t, (v as { date?: string })?.date];
                if (col && ["dropdown", "tags", "people"].includes(col.type)) return [t, (v as { ids?: string[] })?.ids];
                return [t, v];
              }),
            ),
            subitems: b.items.filter((s) => s.parent_id === i.id).map((s) => s.name),
          }))
      : [],
    views: b.views.filter((v) => v.type !== "table" && !v.owner_id).map((v) => ({ name: v.name, type: v.type, settings: v.settings as Record<string, unknown> })),
  };
}

r.get("/:id", async (c) => {
  const board = await requireBoard(c.env, c.req.param("id"), c.get("user").id);
  return c.json(await loadBundle(c.env, board, c.get("user").id, { includeArchived: c.req.query("archived") === "1" }));
});

r.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const board = await requireBoard(c.env, id, c.get("user").id, "manage");
  const body = z
    .object({
      name: z.string().min(1).max(200).optional(),
      description: z.string().max(5000).nullable().optional(),
      icon: z.string().nullable().optional(),
      kind: z.enum(["public", "private", "shareable"]).optional(),
      folder_id: z.string().nullable().optional(),
      position: z.number().optional(),
      item_noun: z.string().max(40).optional(),
      is_template: z.number().optional(),
      settings: z.record(z.string(), z.unknown()).optional(),
    })
    .parse(await c.req.json());
  if (body.kind && board.my_role !== "owner") badRequest("Only owners can change board privacy");
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const [k, v] of Object.entries(body)) {
    if (v === undefined) continue;
    sets.push(`${k} = ?`);
    vals.push(k === "settings" ? JSON.stringify({ ...board.settings, ...(v as object) }) : v);
  }
  if (sets.length) await run(c.env.DB, `UPDATE boards SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`, ...vals, now(), id);
  broadcast(c.env, c.executionCtx, id, { t: "board.update", board: { id, ...(body as Partial<Board>) } as Partial<Board> & { id: string } });
  if (body.name && body.name !== board.name) logActivity(c.env, c.executionCtx, { boardId: id, userId: c.get("user").id, action: "board_renamed", oldValue: board.name, newValue: body.name });
  return c.json({ ok: true });
});

r.delete("/:id", async (c) => {
  const id = c.req.param("id");
  await requireBoard(c.env, id, c.get("user").id, "owner");
  if (c.req.query("hard") === "1") await run(c.env.DB, "DELETE FROM boards WHERE id = ?", id);
  else await run(c.env.DB, "UPDATE boards SET archived_at = ? WHERE id = ?", now(), id);
  return c.json({ ok: true });
});

r.post("/:id/restore", async (c) => {
  const id = c.req.param("id");
  const row = await first(c.env.DB, "SELECT * FROM boards WHERE id = ?", id);
  if (!row) notFound("Board not found");
  await requireWorkspace(c.env, toBoard(row).workspace_id, c.get("user").id, "edit");
  await run(c.env.DB, "UPDATE boards SET archived_at = NULL WHERE id = ?", id);
  return c.json({ ok: true });
});

r.post("/:id/duplicate", async (c) => {
  const uid = c.get("user").id;
  const board = await requireBoard(c.env, c.req.param("id"), uid);
  await requireWorkspace(c.env, board.workspace_id, uid, "edit");
  const body = z.object({ withItems: z.boolean().default(true), name: z.string().optional() }).parse(await c.req.json().catch(() => ({})));
  const spec = await boardToSpec(c.env, board, body.withItems);
  spec.name = body.name ?? `${board.name} (copy)`;
  const id = await instantiateBoard(c.env, board.workspace_id, uid, spec, { folderId: board.folder_id, kind: board.kind, withItems: body.withItems });
  indexBoardLater(c.env, c.executionCtx, board.workspace_id, id);
  return c.json({ id });
});

// ---- Board members (private boards, guests) ----
r.get("/:id/members", async (c) => {
  const board = await requireBoard(c.env, c.req.param("id"), c.get("user").id);
  const rows = await all<{ id: string; email: string }>(
    c.env.DB,
    `SELECT u.id, u.name, u.email, u.color, bm.role, wm.role = 'guest' AS guest FROM board_members bm JOIN users u ON u.id = bm.user_id
       JOIN boards b ON b.id = bm.board_id JOIN workspace_members wm ON wm.workspace_id = b.workspace_id AND wm.user_id = u.id WHERE bm.board_id = ? ORDER BY u.name`,
    c.req.param("id"),
  );
  const uid = c.get("user").id;
  return c.json(board.guest ? rows.map((m) => (m.id === uid ? m : { ...m, email: "" })) : rows);
});
r.put("/:id/members/:userId", async (c) => {
  const board = await requireBoard(c.env, c.req.param("id"), c.get("user").id, "owner");
  const { role } = z.object({ role: z.enum(["owner", "editor", "viewer"]) }).parse(await c.req.json());
  if (!(await workspaceRole(c.env, board.workspace_id, c.req.param("userId")))) badRequest("They aren't in this workspace");
  await run(c.env.DB, "INSERT INTO board_members (board_id, user_id, role) VALUES (?, ?, ?) ON CONFLICT(board_id, user_id) DO UPDATE SET role = excluded.role", c.req.param("id"), c.req.param("userId"), role);
  return c.json({ ok: true });
});
r.delete("/:id/members/:userId", async (c) => {
  await requireBoard(c.env, c.req.param("id"), c.get("user").id, "owner");
  await run(c.env.DB, "DELETE FROM board_members WHERE board_id = ? AND user_id = ?", c.req.param("id"), c.req.param("userId"));
  c.executionCtx.waitUntil(dropLive(c.env, [`board:${c.req.param("id")}`], c.req.param("userId")));
  return c.json({ ok: true });
});

// ---- Public read-only share link ----
r.post("/:id/share", async (c) => {
  const id = c.req.param("id");
  await requireBoard(c.env, id, c.get("user").id, "owner");
  const { enabled } = z.object({ enabled: z.boolean() }).parse(await c.req.json());
  const token = enabled ? newId("", 24) : null;
  await run(c.env.DB, "UPDATE boards SET share_token = ? WHERE id = ?", token, id);
  return c.json({ token });
});

// ---- Groups ----
r.post("/:id/groups", async (c) => {
  const id = c.req.param("id");
  await requireBoard(c.env, id, c.get("user").id, "manage");
  const body = z.object({ name: z.string().max(200).default("New group"), color: z.string().optional(), top: z.boolean().default(true) }).parse(await c.req.json().catch(() => ({})));
  const count = await first<{ n: number; minp: number | null }>(c.env.DB, "SELECT COUNT(*) AS n, MIN(position) AS minp FROM groups_ WHERE board_id = ?", id);
  const group = {
    id: newId("g_"),
    board_id: id,
    name: body.name,
    color: body.color ?? GROUP_COLORS[(count?.n ?? 0) % GROUP_COLORS.length],
    position: body.top ? (count?.minp ?? 1024) - 1024 : await nextPosition(c.env.DB, "groups_", "board_id = ?", id),
    collapsed: 0,
  };
  await run(c.env.DB, "INSERT INTO groups_ (id, board_id, name, color, position) VALUES (?, ?, ?, ?, ?)", group.id, id, group.name, group.color, group.position);
  broadcast(c.env, c.executionCtx, id, { t: "group.upsert", group });
  logActivity(c.env, c.executionCtx, { boardId: id, userId: c.get("user").id, action: "group_created", newValue: group.name });
  return c.json(group);
});

r.patch("/:id/groups/:gid", async (c) => {
  const id = c.req.param("id");
  await requireBoard(c.env, id, c.get("user").id, "manage");
  const body = z.object({ name: z.string().max(200).optional(), color: z.string().optional(), position: z.number().optional(), collapsed: z.number().optional() }).parse(await c.req.json());
  for (const [k, v] of Object.entries(body)) if (v !== undefined) await run(c.env.DB, `UPDATE groups_ SET ${k} = ? WHERE id = ? AND board_id = ?`, v, c.req.param("gid"), id);
  const g = await first(c.env.DB, "SELECT * FROM groups_ WHERE id = ?", c.req.param("gid"));
  if (g) broadcast(c.env, c.executionCtx, id, { t: "group.upsert", group: toGroup(g) });
  return c.json({ ok: true });
});

r.delete("/:id/groups/:gid", async (c) => {
  const id = c.req.param("id");
  await requireBoard(c.env, id, c.get("user").id, "manage");
  const n = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) AS n FROM groups_ WHERE board_id = ? AND archived_at IS NULL", id);
  if ((n?.n ?? 0) <= 1) badRequest("A board needs at least one group");
  if (c.req.query("archive") === "1") await run(c.env.DB, "UPDATE groups_ SET archived_at = ? WHERE id = ?", now(), c.req.param("gid"));
  else await run(c.env.DB, "DELETE FROM groups_ WHERE id = ? AND board_id = ?", c.req.param("gid"), id);
  broadcast(c.env, c.executionCtx, id, { t: "group.delete", id: c.req.param("gid") });
  return c.json({ ok: true });
});

r.post("/:id/groups/:gid/duplicate", async (c) => {
  const id = c.req.param("id");
  const uid = c.get("user").id;
  await requireBoard(c.env, id, uid, "manage");
  const src = await first<{ name: string; color: string; position: number }>(c.env.DB, "SELECT * FROM groups_ WHERE id = ?", c.req.param("gid"));
  if (!src) badRequest("No group");
  const gid = newId("g_");
  await run(c.env.DB, "INSERT INTO groups_ (id, board_id, name, color, position) VALUES (?, ?, ?, ?, ?)", gid, id, `${src.name} (copy)`, src.color, src.position + 1);
  const items = (await all(c.env.DB, "SELECT * FROM items WHERE group_id = ? AND parent_id IS NULL AND deleted_at IS NULL AND archived_at IS NULL ORDER BY position", c.req.param("gid"))).map(toItem);
  const g = await first(c.env.DB, "SELECT * FROM groups_ WHERE id = ?", gid);
  broadcast(c.env, c.executionCtx, id, { t: "group.upsert", group: toGroup(g!) });
  for (const it of items) await createItem(c.env, c.executionCtx, { userId: uid }, { boardId: id, groupId: gid, name: it.name, vals: it.vals });
  return c.json({ id: gid });
});

// ---- Columns ----
const ColumnBody = z.object({
  title: z.string().min(1).max(200),
  type: z.string(),
  settings: z.record(z.string(), z.unknown()).optional(),
  width: z.number().optional(),
  afterColumnId: z.string().optional(),
  description: z.string().max(1000).nullable().optional(),
});

r.post("/:id/columns", async (c) => {
  const id = c.req.param("id");
  await requireBoard(c.env, id, c.get("user").id, "manage");
  const body = ColumnBody.parse(await c.req.json());
  const def = COLUMN_TYPE_MAP[body.type];
  if (!def) badRequest("Unknown column type");
  let position: number;
  if (body.afterColumnId) {
    const cols = (await all<{ id: string; position: number }>(c.env.DB, "SELECT id, position FROM columns WHERE board_id = ? ORDER BY position", id));
    const idx = cols.findIndex((x) => x.id === body.afterColumnId);
    position = idx >= 0 ? (cols[idx].position + (cols[idx + 1]?.position ?? cols[idx].position + 2048)) / 2 : await nextPosition(c.env.DB, "columns", "board_id = ?", id);
  } else position = await nextPosition(c.env.DB, "columns", "board_id = ?", id);
  const col: Column = {
    id: `${body.type.slice(0, 6)}_${newId("", 6)}`,
    board_id: id,
    title: body.title,
    type: def.type,
    description: body.description ?? null,
    settings: { ...(def.defaultSettings?.() ?? {}), ...(body.settings ?? {}) },
    width: body.width ?? def.defaultWidth,
    position,
    is_subitem: 0,
  };
  await run(c.env.DB, "INSERT INTO columns (id, board_id, title, type, description, settings, width, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", col.id, id, col.title, col.type, col.description, JSON.stringify(col.settings), col.width, col.position);
  broadcast(c.env, c.executionCtx, id, { t: "column.upsert", column: col });
  logActivity(c.env, c.executionCtx, { boardId: id, userId: c.get("user").id, action: "column_created", columnId: col.id, newValue: col.title });
  return c.json(col);
});

r.patch("/:id/columns/:cid", async (c) => {
  const id = c.req.param("id");
  await requireBoard(c.env, id, c.get("user").id, "manage");
  const raw = (await c.req.json()) as Record<string, unknown>;
  const body = sentOnly(ColumnBody.partial().parse(raw), raw) as Record<string, unknown> & { position?: number };
  const extra = z.object({ position: z.number().optional() }).parse(body);
  const cur = await first(c.env.DB, "SELECT * FROM columns WHERE id = ? AND board_id = ?", c.req.param("cid"), id);
  if (!cur) badRequest("No column");
  const col = toColumn(cur);
  if (body.title) col.title = body.title as string;
  if (body.width) col.width = body.width as number;
  if (body.description !== undefined) col.description = body.description as string | null;
  if (body.settings) col.settings = { ...col.settings, ...(body.settings as object) };
  if (extra.position !== undefined) col.position = extra.position;
  if (body.type && body.type !== col.type) {
    // changing type: drop incompatible values
    if (!COLUMN_TYPE_MAP[body.type as string]) badRequest("Unknown type");
    col.type = body.type as Column["type"];
    col.settings = { ...(COLUMN_TYPE_MAP[col.type].defaultSettings?.() ?? {}), ...(body.settings ?? {}) };
    await c.env.DB.prepare(`UPDATE items SET vals = json_remove(vals, '$."' || ?1 || '"') WHERE board_id = ?2`).bind(col.id, id).run();
  }
  await run(c.env.DB, "UPDATE columns SET title = ?, type = ?, description = ?, settings = ?, width = ?, position = ? WHERE id = ?", col.title, col.type, col.description ?? null, JSON.stringify(col.settings), col.width, col.position, col.id);
  broadcast(c.env, c.executionCtx, id, { t: "column.upsert", column: col });
  return c.json(col);
});

r.delete("/:id/columns/:cid", async (c) => {
  const id = c.req.param("id");
  await requireBoard(c.env, id, c.get("user").id, "manage");
  const cid = c.req.param("cid");
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM columns WHERE id = ? AND board_id = ?").bind(cid, id),
    c.env.DB.prepare(`UPDATE items SET vals = json_remove(vals, '$."' || ?1 || '"') WHERE board_id = ?2`).bind(cid, id),
  ]);
  broadcast(c.env, c.executionCtx, id, { t: "column.delete", id: cid });
  logActivity(c.env, c.executionCtx, { boardId: id, userId: c.get("user").id, action: "column_deleted", columnId: cid });
  return c.json({ ok: true });
});

// ---- Views ----
r.post("/:id/views", async (c) => {
  const id = c.req.param("id");
  const uid = c.get("user").id;
  await requireBoard(c.env, id, uid, "manage");
  const body = z.object({ name: z.string().min(1).max(100), type: z.enum(["table", "kanban", "calendar", "timeline", "chart", "form", "files", "workload"]), settings: z.record(z.string(), z.unknown()).default({}), personal: z.boolean().default(false) }).parse(await c.req.json());
  if (body.type === "form" && !body.settings.form) {
    // a new form is open straight away, asking for the board's simple input columns
    const cols = (await all(c.env.DB, "SELECT * FROM columns WHERE board_id = ? ORDER BY position", id)).map(toColumn);
    const askable = ["text", "long_text", "status", "dropdown", "tags", "numbers", "date", "email", "phone", "link", "rating", "checkbox", "people", "files"];
    const fields = cols.filter((col) => askable.includes(col.type)).slice(0, 8).map((col) => ({ columnId: col.id, required: false }));
    body.settings = { ...body.settings, form: { isPublic: true, title: "", description: "", fields } };
  }
  const view = {
    id: newId("v_"),
    board_id: id,
    name: body.name,
    type: body.type,
    settings: body.settings,
    owner_id: body.personal ? uid : null,
    position: await nextPosition(c.env.DB, "views", "board_id = ?", id),
    public_token: body.type === "form" ? newId("", 20) : null,
  };
  await run(c.env.DB, "INSERT INTO views (id, board_id, name, type, settings, owner_id, position, public_token, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", view.id, id, view.name, view.type, JSON.stringify(view.settings), view.owner_id, view.position, view.public_token, now());
  if (!view.owner_id) broadcast(c.env, c.executionCtx, id, { t: "view.upsert", view });
  return c.json(view);
});

r.patch("/:id/views/:vid", async (c) => {
  const id = c.req.param("id");
  await requireBoard(c.env, id, c.get("user").id, "manage");
  const body = z.object({ name: z.string().min(1).max(100).optional(), settings: z.record(z.string(), z.unknown()).optional(), position: z.number().optional() }).parse(await c.req.json());
  const cur = await first(c.env.DB, "SELECT * FROM views WHERE id = ? AND board_id = ?", c.req.param("vid"), id);
  if (!cur) badRequest("No view");
  const view = toView(cur);
  if (body.name) view.name = body.name;
  if (body.settings) view.settings = { ...view.settings, ...body.settings };
  if (body.position !== undefined) view.position = body.position;
  await run(c.env.DB, "UPDATE views SET name = ?, settings = ?, position = ? WHERE id = ?", view.name, JSON.stringify(view.settings), view.position, view.id);
  if (!view.owner_id) broadcast(c.env, c.executionCtx, id, { t: "view.upsert", view });
  return c.json(view);
});

r.delete("/:id/views/:vid", async (c) => {
  const id = c.req.param("id");
  await requireBoard(c.env, id, c.get("user").id, "manage");
  await run(c.env.DB, "DELETE FROM views WHERE id = ? AND board_id = ?", c.req.param("vid"), id);
  broadcast(c.env, c.executionCtx, id, { t: "view.delete", id: c.req.param("vid") });
  return c.json({ ok: true });
});

// ---- Activity log ----
r.get("/:id/activity", async (c) => {
  const id = c.req.param("id");
  await requireBoard(c.env, id, c.get("user").id);
  const before = parseInt(c.req.query("before") ?? "") || now() + 1;
  const itemId = c.req.query("item");
  const rows = await all(
    c.env.DB,
    `SELECT a.*, i.name AS item_name FROM activity a LEFT JOIN items i ON i.id = a.item_id
      WHERE a.board_id = ? ${itemId ? "AND a.item_id = ?" : ""} AND a.created_at < ? ORDER BY a.created_at DESC LIMIT 100`,
    ...(itemId ? [id, itemId, before] : [id, before]),
  );
  return c.json(rows);
});

// ---- Files on this board ----
r.get("/:id/files", async (c) => {
  const id = c.req.param("id");
  await requireBoard(c.env, id, c.get("user").id);
  return c.json(await all(c.env.DB, "SELECT f.*, i.name AS item_name FROM files f LEFT JOIN items i ON i.id = f.item_id WHERE f.board_id = ? ORDER BY f.created_at DESC", id));
});

// ---- CSV export / import ----
function csvCell(s: string) {
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

r.get("/:id/export.csv", async (c) => {
  const board = await requireBoard(c.env, c.req.param("id"), c.get("user").id);
  const b = await loadBundle(c.env, board, c.get("user").id);
  const users = Object.fromEntries(b.members.map((m) => [m.id, { name: m.name }]));
  const ctx = { users, related: b.related, relatedColumns: b.relatedColumns, columns: b.columns };
  const header = ["Group", "Name", "Parent", ...b.columns.map((x) => x.title)];
  const lines = [header.map(csvCell).join(",")];
  const groupName = (gid: string) => b.groups.find((g) => g.id === gid)?.name ?? "";
  const byId = new Map(b.items.map((i) => [i.id, i]));
  for (const it of b.items) {
    const full = withComputed(it, b.columns, ctx);
    lines.push([groupName(it.group_id), it.name, it.parent_id ? byId.get(it.parent_id)?.name ?? "" : "", ...b.columns.map((col) => valueToText(col, full.vals[col.id], full, ctx))].map(csvCell).join(","));
  }
  return new Response("﻿" + lines.join("\n"), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${board.name.replace(/[^\w\- ]+/g, "")}.csv"` },
  });
});

export function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  text = text.replace(/^﻿/, "");
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((x) => x !== "")) rows.push(row);
  return rows;
}

/** Import rows into an existing board. Mapping: csv column index → column id | "name" | "group" | "". */
r.post("/:id/import", async (c) => {
  const id = c.req.param("id");
  const uid = c.get("user").id;
  await requireBoard(c.env, id, uid, "manage");
  const body = z.object({ csv: z.string().max(5_000_000), mapping: z.array(z.string()), hasHeader: z.boolean().default(true), createColumns: z.boolean().default(false) }).parse(await c.req.json());
  const rows = parseCSV(body.csv);
  const header = body.hasHeader ? rows.shift() ?? [] : [];
  const columns = (await all(c.env.DB, "SELECT * FROM columns WHERE board_id = ?", id)).map(toColumn);
  const mapping = [...body.mapping];
  // auto-create text columns for "new:<title>" mappings
  for (let i = 0; i < mapping.length; i++) {
    if (mapping[i] === "new") {
      const col = { id: `text_${newId("", 6)}`, title: header[i] || `Column ${i + 1}` };
      await run(c.env.DB, "INSERT INTO columns (id, board_id, title, type, settings, width, position) VALUES (?, ?, ?, 'text', '{}', 160, ?)", col.id, id, col.title, await nextPosition(c.env.DB, "columns", "board_id = ?", id));
      columns.push(toColumn({ ...col, board_id: id, type: "text", settings: "{}", width: 160, position: 0 } as unknown as Record<string, unknown>));
      mapping[i] = col.id;
    }
  }
  const groups = (await all<{ id: string; name: string }>(c.env.DB, "SELECT id, name FROM groups_ WHERE board_id = ? AND archived_at IS NULL ORDER BY position", id));
  const members = await all<{ id: string; name: string; email: string }>(c.env.DB, "SELECT u.id, u.name, u.email FROM users u JOIN boards b ON b.id = ? JOIN workspace_members wm ON wm.workspace_id = b.workspace_id AND wm.user_id = u.id", id);
  let created = 0;
  const stmts: D1PreparedStatement[] = [];
  const t = now();
  let pos = await nextPosition(c.env.DB, "items", "board_id = ?", id);
  for (const row of rows.slice(0, 5000)) {
    let name = "";
    let groupId = groups[0]?.id;
    const vals: Record<string, unknown> = {};
    mapping.forEach((target, i) => {
      const raw = (row[i] ?? "").trim();
      if (!raw || !target) return;
      if (target === "name") name = raw;
      else if (target === "group") {
        let g = groups.find((x) => x.name.toLowerCase() === raw.toLowerCase());
        if (!g) {
          g = { id: newId("g_"), name: raw };
          groups.push(g);
          stmts.push(c.env.DB.prepare("INSERT INTO groups_ (id, board_id, name, color, position) VALUES (?, ?, ?, ?, ?)").bind(g.id, id, raw, GROUP_COLORS[groups.length % GROUP_COLORS.length], groups.length * 1024 + 100000));
        }
        groupId = g.id;
      } else {
        const col = columns.find((x) => x.id === target);
        if (!col) return;
        vals[col.id] = csvToValue(col, raw, members);
        if (vals[col.id] === null) delete vals[col.id];
      }
    });
    if (!name) continue;
    stmts.push(c.env.DB.prepare("INSERT INTO items (id, board_id, group_id, name, vals, position, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(newId("i_"), id, groupId, name.slice(0, 500), JSON.stringify(vals), pos, uid, t, t));
    pos += 1024;
    created++;
  }
  // also persist any new status/dropdown options discovered
  for (const col of columns) await run(c.env.DB, "UPDATE columns SET settings = ? WHERE id = ?", JSON.stringify(col.settings), col.id);
  for (let i = 0; i < stmts.length; i += 100) await c.env.DB.batch(stmts.slice(i, i + 100));
  logActivity(c.env, c.executionCtx, { boardId: id, userId: uid, action: "imported", newValue: `${created} items` });
  const ws = await first<{ workspace_id: string }>(c.env.DB, "SELECT workspace_id FROM boards WHERE id = ?", id);
  if (ws && created) indexBoardLater(c.env, c.executionCtx, ws.workspace_id, id);
  return c.json({ created });
});

function csvToValue(col: Column, raw: string, members: { id: string; name: string; email: string }[]): unknown {
  switch (col.type) {
    case "numbers":
    case "rating": {
      const n = parseFloat(raw.replace(/[^0-9.\-]/g, ""));
      return isFinite(n) ? n : null;
    }
    case "status": {
      const labels = (col.settings.labels ??= []);
      let l = labels.find((x) => x.label.toLowerCase() === raw.toLowerCase());
      if (!l) {
        l = { id: newId("l", 5), label: raw, color: GROUP_COLORS[labels.length % GROUP_COLORS.length] };
        labels.push(l);
      }
      return { label: l.id };
    }
    case "dropdown":
    case "tags": {
      const options = (col.settings.options ??= []);
      const ids = raw.split(/[,;]/).map((s) => s.trim()).filter(Boolean).map((label) => {
        let o = options.find((x) => x.label.toLowerCase() === label.toLowerCase());
        if (!o) { o = { id: newId("o", 5), label, color: GROUP_COLORS[options.length % GROUP_COLORS.length] }; options.push(o); }
        return o.id;
      });
      return ids.length ? { ids } : null;
    }
    case "people": {
      const ids = raw.split(/[,;]/).map((s) => s.trim().toLowerCase()).map((s) => members.find((m) => m.name.toLowerCase() === s || m.email.toLowerCase() === s)?.id).filter(Boolean) as string[];
      return ids.length ? { ids } : null;
    }
    case "date": {
      const d = new Date(raw);
      return isNaN(d.getTime()) ? null : { date: d.toISOString().slice(0, 10) };
    }
    case "timeline": {
      const [a, b] = raw.split(/\s*(?:→|->| - |to)\s*/);
      const da = new Date(a), db = new Date(b ?? a);
      return isNaN(da.getTime()) ? null : { from: da.toISOString().slice(0, 10), to: (isNaN(db.getTime()) ? da : db).toISOString().slice(0, 10) };
    }
    case "checkbox":
      return /^(true|yes|1|✓|x|done)$/i.test(raw) ? { checked: true } : null;
    case "link":
      return { url: raw };
    case "location":
      return { address: raw };
    case "time_tracking":
      return null;
    default:
      return raw;
  }
}

export default r;
export type { Item };
