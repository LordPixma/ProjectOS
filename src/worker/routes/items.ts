import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { all, badRequest, Conflict, first, loadUpdate, loadUpdates, notFound, now, run, toItem, qs } from "../lib/db";
import { requireBoard, requireItem } from "../lib/perms";
import { archiveItem, createItem, duplicateItem, getItem, moveItem, renameItem, setColumnValue } from "../lib/items";
import { broadcast, emit, logActivity } from "../lib/events";
import { newId } from "../../shared/columns";
import { mentionedUserIds, notify } from "../lib/notify";

const r = new Hono<AppEnv>();
const actor = (c: { get(k: "user"): { id: string } }) => ({ userId: c.get("user").id });

r.post("/", async (c) => {
  const body = z
    .object({
      id: z.string().regex(/^i_[0-9A-Za-z]{12}$/).optional(), // made by the app, so that sending again is safe
      boardId: z.string(),
      groupId: z.string().optional(),
      parentId: z.string().nullable().optional(),
      name: z.string().max(500),
      vals: z.record(z.string(), z.unknown()).optional(),
      top: z.boolean().optional(),
    })
    .parse(await c.req.json());
  await requireBoard(c.env, body.boardId, c.get("user").id, "edit");
  if (body.id) {
    const had = await first<{ board_id: string; created_by: string }>(c.env.DB, "SELECT board_id, created_by FROM items WHERE id = ?", body.id);
    if (had) return had.board_id === body.boardId && had.created_by === c.get("user").id ? c.json(await getItem(c.env, body.id)) : badRequest("That id is taken");
  }
  const item = await createItem(c.env, c.executionCtx, actor(c), body);
  return c.json(item);
});

r.get("/:id", async (c) => {
  await requireItem(c.env, c.req.param("id"), c.get("user").id);
  const item = await getItem(c.env, c.req.param("id"));
  const [subitems, updates, files] = await Promise.all([
    all(c.env.DB, "SELECT * FROM items WHERE parent_id = ? AND deleted_at IS NULL AND archived_at IS NULL ORDER BY position", item.id),
    loadUpdates(c.env.DB, item.id),
    all(c.env.DB, "SELECT * FROM files WHERE item_id = ? ORDER BY created_at DESC", item.id),
  ]);
  return c.json({ item, subitems: subitems.map(toItem), updates, files });
});

r.patch("/:id", async (c) => {
  const id = c.req.param("id");
  await requireItem(c.env, id, c.get("user").id, "edit");
  const body = z.object({ name: z.string().min(1).max(500).optional(), groupId: z.string().optional(), position: z.number().optional(), boardId: z.string().optional(), baseName: z.string().optional() }).parse(await c.req.json());
  let item = await getItem(c.env, id);
  if (body.name !== undefined && body.name !== item.name && body.baseName !== undefined && body.baseName !== item.name) throw new Conflict("Someone else renamed this", item.name);
  if (body.name !== undefined && body.name !== item.name) item = await renameItem(c.env, c.executionCtx, actor(c), id, body.name);
  if (body.boardId && body.boardId !== item.board_id) {
    await requireBoard(c.env, body.boardId, c.get("user").id, "edit");
    if (!body.groupId) badRequest("groupId required when moving boards");
  }
  if (body.groupId !== undefined || body.position !== undefined) item = await moveItem(c.env, c.executionCtx, actor(c), id, body.groupId ?? item.group_id, body.position, body.boardId);
  return c.json(item);
});

/** Set a single column value. */
r.put("/:id/values/:columnId", async (c) => {
  const id = c.req.param("id");
  await requireItem(c.env, id, c.get("user").id, "edit");
  const body = z.object({ value: z.unknown(), base: z.unknown().optional() }).parse(await c.req.json());
  const item = await setColumnValue(c.env, c.executionCtx, actor(c), id, c.req.param("columnId"), body.value, body.base === undefined ? undefined : { was: body.base });
  return c.json(item);
});

/** Bulk operations from the multi-select action bar. */
r.post("/bulk", async (c) => {
  const body = z
    .object({
      ids: z.array(z.string()).min(1).max(500),
      action: z.enum(["set", "move", "archive", "delete", "duplicate", "restore"]),
      columnId: z.string().optional(),
      value: z.unknown().optional(),
      groupId: z.string().optional(),
      boardId: z.string().optional(),
    })
    .parse(await c.req.json());
  const uid = c.get("user").id;
  const boards = await all<{ id: string; board_id: string }>(c.env.DB, `SELECT id, board_id FROM items WHERE id IN (${qs(body.ids.length)})`, ...body.ids);
  for (const b of new Set(boards.map((x) => x.board_id))) await requireBoard(c.env, b, uid, "edit");
  if (body.boardId) await requireBoard(c.env, body.boardId, uid, "edit");
  const a = actor(c);
  for (const id of boards.map((x) => x.id)) {
    if (body.action === "set" && body.columnId) await setColumnValue(c.env, c.executionCtx, a, id, body.columnId, body.value);
    else if (body.action === "move" && body.groupId) await moveItem(c.env, c.executionCtx, a, id, body.groupId, undefined, body.boardId);
    else if (body.action === "archive") await archiveItem(c.env, c.executionCtx, a, id, "archive");
    else if (body.action === "delete") await archiveItem(c.env, c.executionCtx, a, id, "delete");
    else if (body.action === "restore") await archiveItem(c.env, c.executionCtx, a, id, "restore");
    else if (body.action === "duplicate") await duplicateItem(c.env, c.executionCtx, a, id);
  }
  return c.json({ ok: true, count: boards.length });
});

/** Batch reorder after drag & drop. */
r.post("/reorder", async (c) => {
  const body = z.object({ boardId: z.string(), moves: z.array(z.object({ id: z.string(), groupId: z.string(), position: z.number() })).max(500) }).parse(await c.req.json());
  await requireBoard(c.env, body.boardId, c.get("user").id, "edit");
  const t = now();
  const before = await all<{ id: string; group_id: string }>(c.env.DB, `SELECT id, group_id FROM items WHERE board_id = ? AND id IN (${qs(body.moves.length)})`, body.boardId, ...body.moves.map((m) => m.id));
  await c.env.DB.batch(body.moves.map((m) => c.env.DB.prepare("UPDATE items SET group_id = ?, position = ?, updated_at = ? WHERE id = ? AND board_id = ?").bind(m.groupId, m.position, t, m.id, body.boardId)));
  broadcast(c.env, c.executionCtx, body.boardId, { t: "items.reorder", items: body.moves.map((m) => ({ id: m.id, group_id: m.groupId, position: m.position })) });
  const ws = await first<{ workspace_id: string }>(c.env.DB, "SELECT workspace_id FROM boards WHERE id = ?", body.boardId);
  for (const m of body.moves) {
    const prev = before.find((b) => b.id === m.id);
    if (prev && prev.group_id !== m.groupId) {
      logActivity(c.env, c.executionCtx, { boardId: body.boardId, itemId: m.id, userId: c.get("user").id, action: "moved_group", oldValue: prev.group_id, newValue: m.groupId });
      emit(c.env, c.executionCtx, { type: "item.moved", workspaceId: ws?.workspace_id ?? "", boardId: body.boardId, itemId: m.id, userId: c.get("user").id, groupId: m.groupId, fromGroupId: prev.group_id });
    }
  }
  return c.json({ ok: true });
});

r.post("/:id/duplicate", async (c) => {
  await requireItem(c.env, c.req.param("id"), c.get("user").id, "edit");
  const { withUpdates } = z.object({ withUpdates: z.boolean().default(false) }).parse(await c.req.json().catch(() => ({})));
  return c.json(await duplicateItem(c.env, c.executionCtx, actor(c), c.req.param("id"), withUpdates));
});

r.post("/:id/archive", async (c) => {
  await requireItem(c.env, c.req.param("id"), c.get("user").id, "edit");
  return c.json(await archiveItem(c.env, c.executionCtx, actor(c), c.req.param("id"), "archive"));
});

r.post("/:id/restore", async (c) => {
  const row = await first<{ board_id: string }>(c.env.DB, "SELECT board_id FROM items WHERE id = ?", c.req.param("id"));
  if (!row) notFound("Item not found");
  await requireBoard(c.env, row.board_id, c.get("user").id, "edit");
  return c.json(await archiveItem(c.env, c.executionCtx, actor(c), c.req.param("id"), "restore"));
});

r.delete("/:id", async (c) => {
  await requireItem(c.env, c.req.param("id"), c.get("user").id, "edit");
  await archiveItem(c.env, c.executionCtx, actor(c), c.req.param("id"), "delete");
  return c.json({ ok: true });
});

/** Vote column toggle. */
r.post("/:id/vote/:columnId", async (c) => {
  const id = c.req.param("id");
  await requireItem(c.env, id, c.get("user").id, "view");
  const item = await getItem(c.env, id);
  const ids = new Set((item.vals[c.req.param("columnId")] as { ids?: string[] } | undefined)?.ids ?? []);
  const uid = c.get("user").id;
  if (ids.has(uid)) ids.delete(uid);
  else ids.add(uid);
  return c.json(await setColumnValue(c.env, c.executionCtx, actor(c), id, c.req.param("columnId"), [...ids]));
});

// ---- Updates (comments) ----
r.get("/:id/updates", async (c) => {
  await requireItem(c.env, c.req.param("id"), c.get("user").id);
  return c.json(await loadUpdates(c.env.DB, c.req.param("id")));
});

r.post("/:id/updates", async (c) => {
  const itemId = c.req.param("id");
  const board = await requireItem(c.env, itemId, c.get("user").id, "view");
  const body = z.object({ body: z.string().min(1).max(50000), parentId: z.string().nullable().optional(), fileIds: z.array(z.string()).optional(), id: z.string().regex(/^up_[0-9A-Za-z]{12}$/).optional() }).parse(await c.req.json());
  const u = c.get("user");
  if (body.id) {
    const had = await first<{ item_id: string; user_id: string }>(c.env.DB, "SELECT item_id, user_id FROM updates WHERE id = ?", body.id);
    if (had) return had.item_id === itemId && had.user_id === u.id ? c.json(await loadUpdate(c.env.DB, body.id)) : badRequest("That id is taken");
  }
  const id = body.id ?? newId("up_");
  const t = now();
  await run(c.env.DB, "INSERT INTO updates (id, item_id, board_id, parent_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id, itemId, board.id, body.parentId ?? null, u.id, body.body, t);
  if (body.fileIds?.length) await c.env.DB.prepare(`UPDATE files SET update_id = ?, item_id = ? WHERE id IN (${qs(body.fileIds.length)}) AND uploaded_by = ?`).bind(id, itemId, ...body.fileIds, u.id).run();
  const update = await loadUpdate(c.env.DB, id);
  broadcast(c.env, c.executionCtx, board.id, { t: "update.upsert", update: update! });
  logActivity(c.env, c.executionCtx, { boardId: board.id, itemId, userId: u.id, action: body.parentId ? "reply_created" : "update_created" });
  emit(c.env, c.executionCtx, { type: "update.created", workspaceId: board.workspace_id, boardId: board.id, itemId, userId: u.id, updateId: id });

  // notifications: @mentions, reply-to author, item subscribers (people columns)
  const item = await getItem(c.env, itemId);
  const plain = body.body.replace(/@\[([^\]]+)\]\(user:[^)]+\)/g, "@$1").replace(/<[^>]+>/g, "").slice(0, 140);
  const mentioned = mentionedUserIds(body.body);
  c.executionCtx.waitUntil(
    (async () => {
      if (mentioned.length)
        await notify(c.env, { userIds: mentioned, actorId: u.id, type: "mention", workspaceId: board.workspace_id, boardId: board.id, itemId, updateId: id, text: `${u.name} mentioned you on “${item.name}”: ${plain}`, email: true });
      if (body.parentId) {
        const parent = await first<{ user_id: string }>(c.env.DB, "SELECT user_id FROM updates WHERE id = ?", body.parentId);
        if (parent && !mentioned.includes(parent.user_id))
          await notify(c.env, { userIds: [parent.user_id], actorId: u.id, type: "reply", workspaceId: board.workspace_id, boardId: board.id, itemId, updateId: id, text: `${u.name} replied on “${item.name}”: ${plain}` });
      }
    })(),
  );
  return c.json(update);
});

r.patch("/updates/:uid", async (c) => {
  const up = await first<{ user_id: string; board_id: string; item_id: string }>(c.env.DB, "SELECT * FROM updates WHERE id = ?", c.req.param("uid"));
  if (!up) notFound("Comment not found");
  const board = await requireBoard(c.env, up.board_id, c.get("user").id);
  const body = z.object({ body: z.string().min(1).max(50000).optional(), pinned: z.boolean().optional() }).parse(await c.req.json());
  if (body.body !== undefined) {
    if (up.user_id !== c.get("user").id) badRequest("You can only edit your own updates");
    await run(c.env.DB, "UPDATE updates SET body = ?, edited_at = ? WHERE id = ?", body.body, now(), c.req.param("uid"));
  }
  if (body.pinned !== undefined) await run(c.env.DB, "UPDATE updates SET pinned = ? WHERE id = ?", body.pinned ? 1 : 0, c.req.param("uid"));
  const update = await loadUpdate(c.env.DB, c.req.param("uid"));
  broadcast(c.env, c.executionCtx, board.id, { t: "update.upsert", update: update! });
  return c.json(update);
});

r.delete("/updates/:uid", async (c) => {
  const up = await first<{ user_id: string; board_id: string; item_id: string }>(c.env.DB, "SELECT * FROM updates WHERE id = ?", c.req.param("uid"));
  if (!up) notFound("Comment not found");
  const board = await requireBoard(c.env, up.board_id, c.get("user").id);
  if (up.user_id !== c.get("user").id && board.my_role !== "owner") badRequest("You can only delete your own updates");
  await run(c.env.DB, "DELETE FROM updates WHERE id = ?", c.req.param("uid"));
  broadcast(c.env, c.executionCtx, board.id, { t: "update.delete", id: c.req.param("uid"), item_id: up.item_id });
  return c.json({ ok: true });
});

r.post("/updates/:uid/react", async (c) => {
  const up = await first<{ board_id: string; user_id: string; item_id: string }>(c.env.DB, "SELECT * FROM updates WHERE id = ?", c.req.param("uid"));
  if (!up) notFound("Comment not found");
  await requireBoard(c.env, up.board_id, c.get("user").id);
  const { emoji } = z.object({ emoji: z.string().min(1).max(16) }).parse(await c.req.json());
  const uid = c.get("user").id;
  const existing = await first(c.env.DB, "SELECT 1 FROM update_reactions WHERE update_id = ? AND user_id = ? AND emoji = ?", c.req.param("uid"), uid, emoji);
  if (existing) await run(c.env.DB, "DELETE FROM update_reactions WHERE update_id = ? AND user_id = ? AND emoji = ?", c.req.param("uid"), uid, emoji);
  else {
    await run(c.env.DB, "INSERT INTO update_reactions (update_id, user_id, emoji) VALUES (?, ?, ?)", c.req.param("uid"), uid, emoji);
    if (up.user_id !== uid)
      c.executionCtx.waitUntil(notify(c.env, { userIds: [up.user_id], actorId: uid, type: "reaction", boardId: up.board_id, itemId: up.item_id, updateId: c.req.param("uid"), text: `${c.get("user").name} reacted ${emoji} to your update` }));
  }
  const update = await loadUpdate(c.env.DB, c.req.param("uid"));
  broadcast(c.env, c.executionCtx, up.board_id, { t: "update.upsert", update: update! });
  return c.json(update);
});

r.post("/:id/updates/seen", async (c) => {
  const itemId = c.req.param("id");
  await requireItem(c.env, itemId, c.get("user").id);
  await run(c.env.DB, "INSERT OR IGNORE INTO update_seen (update_id, user_id, seen_at) SELECT id, ?, ? FROM updates WHERE item_id = ?", c.get("user").id, now(), itemId);
  return c.json({ ok: true });
});

export default r;
