// Item mutation service — shared by REST routes, public forms, AI and the automation engine,
// so every change consistently writes D1, logs activity, broadcasts realtime and emits domain events.
import type { Env } from "../env";
import type { Board, Column, Item } from "../../shared/types";
import { newId, isComputed } from "../../shared/columns";
import { all, first, notFound, now, toColumn, toItem, nextPosition, badRequest, Conflict } from "./db";
import { broadcast, emit, logActivity, type Waiter } from "./events";

export interface Actor {
  userId: string | null;
  depth?: number; // automation chain depth
  time?: true; // set by the time entries, the only thing that changes tracked time
}

export async function getItem(env: Env, id: string): Promise<Item> {
  const r = await first(env.DB, "SELECT * FROM items WHERE id = ? AND deleted_at IS NULL", id);
  if (!r) notFound("Item not found");
  return toItem(r);
}

export async function boardColumns(env: Env, boardId: string): Promise<Column[]> {
  return (await all(env.DB, "SELECT * FROM columns WHERE board_id = ? ORDER BY position", boardId)).map(toColumn);
}

async function boardWorkspace(env: Env, boardId: string) {
  const b = await first<{ workspace_id: string }>(env.DB, "SELECT workspace_id FROM boards WHERE id = ?", boardId);
  return b?.workspace_id ?? "";
}

/** Normalise an incoming value for a column type; returns null to clear. */
export function normaliseValue(col: Column, v: unknown): unknown {
  if (v === null || v === undefined || v === "") return null;
  switch (col.type) {
    case "numbers":
    case "rating": {
      const n = typeof v === "number" ? v : parseFloat(String(v));
      return isFinite(n) ? n : null;
    }
    case "text":
    case "long_text":
    case "email":
    case "phone":
    case "color":
      return String(v).slice(0, col.type === "long_text" ? 20000 : 2000);
    case "status":
      if (typeof v === "string") {
        const l = col.settings.labels?.find((x) => x.id === v || x.label.toLowerCase() === v.toLowerCase());
        return l ? { label: l.id } : null;
      }
      return v;
    case "checkbox":
      return typeof v === "boolean" ? { checked: v } : v;
    case "date":
      return typeof v === "string" ? { date: v.slice(0, 10) } : v;
    case "link":
      return typeof v === "string" ? { url: v } : v;
    case "people":
    case "dropdown":
    case "tags":
    case "board_relation":
    case "dependency":
    case "files":
    case "vote":
      if (Array.isArray(v)) return v.length ? { ids: v.map(String) } : null;
      if (typeof v === "string") return { ids: [v] };
      return (v as { ids?: unknown[] }).ids?.length ? v : null;
    case "location":
      return typeof v === "string" ? { address: v } : v;
    default:
      return v;
  }
}

export async function createItem(
  env: Env,
  ctx: Waiter,
  actor: Actor,
  input: { id?: string; boardId: string; groupId?: string; name: string; vals?: Record<string, unknown>; parentId?: string | null; position?: number; top?: boolean },
): Promise<Item> {
  let groupId = input.groupId;
  if (input.parentId) {
    const parent = await getItem(env, input.parentId);
    groupId = parent.group_id;
  }
  if (!groupId) {
    const g = await first<{ id: string }>(env.DB, "SELECT id FROM groups_ WHERE board_id = ? AND archived_at IS NULL ORDER BY position LIMIT 1", input.boardId);
    if (!g) badRequest("Board has no groups");
    groupId = g.id;
  } else {
    const g = await first(env.DB, "SELECT 1 FROM groups_ WHERE id = ? AND board_id = ?", groupId, input.boardId);
    if (!g) badRequest("Group not on board");
  }
  const columns = await boardColumns(env, input.boardId);
  const vals: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input.vals ?? {})) {
    const col = columns.find((c) => c.id === k || c.title.toLowerCase() === k.toLowerCase());
    if (!col || isComputed(col.type) || col.type === "time_tracking") continue; // time comes from entries
    const nv = normaliseValue(col, v);
    if (nv !== null) vals[col.id] = nv;
  }
  let position = input.position;
  if (position === undefined) {
    if (input.top) {
      const r = await first<{ p: number | null }>(env.DB, "SELECT MIN(position) AS p FROM items WHERE group_id = ? AND parent_id IS NULL", groupId);
      position = (r?.p ?? 1024) - 1024;
    } else {
      position = input.parentId
        ? await nextPosition(env.DB, "items", "parent_id = ?", input.parentId)
        : await nextPosition(env.DB, "items", "group_id = ? AND parent_id IS NULL", groupId);
    }
  }
  const t = now();
  const item: Item = {
    id: input.id ?? newId("i_"),
    board_id: input.boardId,
    group_id: groupId,
    parent_id: input.parentId ?? null,
    name: (input.name || "New item").slice(0, 500),
    vals,
    position,
    created_by: actor.userId,
    created_at: t,
    updated_at: t,
    update_count: 0,
  };
  await env.DB.prepare(
    "INSERT INTO items (id, board_id, group_id, parent_id, name, vals, position, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(item.id, item.board_id, item.group_id, item.parent_id, item.name, JSON.stringify(vals), position, actor.userId, t, t)
    .run();
  broadcast(env, ctx, input.boardId, { t: "item.upsert", item });
  logActivity(env, ctx, { boardId: input.boardId, itemId: item.id, userId: actor.userId, action: input.parentId ? "subitem_created" : "item_created", newValue: item.name });
  emit(env, ctx, {
    type: "item.created",
    workspaceId: await boardWorkspace(env, input.boardId),
    boardId: input.boardId,
    itemId: item.id,
    userId: actor.userId,
    groupId,
    parentId: item.parent_id,
    depth: actor.depth ?? 0,
  });
  return item;
}

export async function setColumnValue(env: Env, ctx: Waiter, actor: Actor, itemId: string, columnId: string, value: unknown, base?: { was: unknown }): Promise<Item> {
  const item = await getItem(env, itemId);
  const col = (await boardColumns(env, item.board_id)).find((c) => c.id === columnId);
  if (!col) badRequest("Unknown column");
  if (isComputed(col.type)) badRequest("Column is computed");
  if (col.type === "time_tracking" && !actor.time) badRequest("Add or remove time entries to change tracked time");
  const nv = normaliseValue(col, value);
  const old = item.vals[columnId] ?? null;
  if (JSON.stringify(old) === JSON.stringify(nv)) return item;
  // made offline, against a value that has changed since
  if (base && JSON.stringify(old) !== JSON.stringify(normaliseValue(col, base.was))) throw new Conflict("Someone else changed this", old);
  const t = now();
  if (nv === null) {
    await env.DB.prepare(`UPDATE items SET vals = json_remove(vals, '$."' || ?1 || '"'), updated_at = ?2 WHERE id = ?3`).bind(columnId, t, itemId).run();
    delete item.vals[columnId];
  } else {
    await env.DB.prepare(`UPDATE items SET vals = json_set(vals, '$."' || ?1 || '"', json(?2)), updated_at = ?3 WHERE id = ?4`)
      .bind(columnId, JSON.stringify(nv), t, itemId)
      .run();
    item.vals[columnId] = nv;
  }
  item.updated_at = t;
  broadcast(env, ctx, item.board_id, { t: "item.upsert", item });
  logActivity(env, ctx, { boardId: item.board_id, itemId, userId: actor.userId, action: "column_changed", columnId, oldValue: old, newValue: nv });
  emit(env, ctx, {
    type: "column.changed",
    workspaceId: await boardWorkspace(env, item.board_id),
    boardId: item.board_id,
    itemId,
    userId: actor.userId,
    columnId,
    oldValue: old,
    newValue: nv,
    depth: actor.depth ?? 0,
  });
  return item;
}

export async function renameItem(env: Env, ctx: Waiter, actor: Actor, itemId: string, name: string) {
  const item = await getItem(env, itemId);
  const t = now();
  await env.DB.prepare("UPDATE items SET name = ?, updated_at = ? WHERE id = ?").bind(name.slice(0, 500), t, itemId).run();
  logActivity(env, ctx, { boardId: item.board_id, itemId, userId: actor.userId, action: "renamed", oldValue: item.name, newValue: name });
  item.name = name;
  item.updated_at = t;
  broadcast(env, ctx, item.board_id, { t: "item.upsert", item });
  emit(env, ctx, { type: "item.updated", workspaceId: await boardWorkspace(env, item.board_id), boardId: item.board_id, itemId, userId: actor.userId, columnId: "name", depth: actor.depth ?? 0 });
  return item;
}

export async function moveItem(env: Env, ctx: Waiter, actor: Actor, itemId: string, groupId: string, position?: number, boardId?: string) {
  const item = await getItem(env, itemId);
  const targetBoard = boardId ?? item.board_id;
  const g = await first(env.DB, "SELECT 1 FROM groups_ WHERE id = ? AND board_id = ?", groupId, targetBoard);
  if (!g) badRequest("Group not on board");
  const pos = position ?? (await nextPosition(env.DB, "items", "group_id = ? AND parent_id IS NULL", groupId));
  const t = now();
  const fromGroup = item.group_id;
  const fromBoard = item.board_id;
  if (targetBoard !== fromBoard) {
    // Cross-board move: keep values whose column titles+types match.
    const [fromCols, toCols] = await Promise.all([boardColumns(env, fromBoard), boardColumns(env, targetBoard)]);
    const vals: Record<string, unknown> = {};
    for (const fc of fromCols) {
      const tc = toCols.find((c) => c.title === fc.title && c.type === fc.type);
      if (tc && item.vals[fc.id] !== undefined) vals[tc.id] = item.vals[fc.id];
    }
    item.vals = vals;
    await env.DB.batch([
      env.DB.prepare("UPDATE items SET board_id = ?, group_id = ?, position = ?, vals = ?, updated_at = ? WHERE id = ?").bind(targetBoard, groupId, pos, JSON.stringify(vals), t, itemId),
      env.DB.prepare("UPDATE items SET board_id = ?, group_id = ? WHERE parent_id = ?").bind(targetBoard, groupId, itemId),
      env.DB.prepare("UPDATE updates SET board_id = ? WHERE item_id = ?").bind(targetBoard, itemId),
      ...fromCols
        .filter((fc) => fc.type === "time_tracking")
        .map((fc) => ({ fc, tc: toCols.find((c) => c.title === fc.title && c.type === fc.type) }))
        .map(({ fc, tc }) => env.DB.prepare("UPDATE time_entries SET column_id = ? WHERE item_id = ? AND column_id = ?").bind(tc?.id ?? fc.id, itemId, fc.id)),
    ]);
    broadcast(env, ctx, fromBoard, { t: "item.delete", id: itemId });
  } else {
    await env.DB.batch([
      env.DB.prepare("UPDATE items SET group_id = ?, position = ?, updated_at = ? WHERE id = ?").bind(groupId, pos, t, itemId),
      env.DB.prepare("UPDATE items SET group_id = ? WHERE parent_id = ?").bind(groupId, itemId),
    ]);
  }
  Object.assign(item, { board_id: targetBoard, group_id: groupId, position: pos, updated_at: t });
  broadcast(env, ctx, targetBoard, { t: "item.upsert", item });
  if (fromGroup !== groupId || fromBoard !== targetBoard) {
    logActivity(env, ctx, { boardId: targetBoard, itemId, userId: actor.userId, action: fromBoard !== targetBoard ? "moved_board" : "moved_group", oldValue: fromGroup, newValue: groupId });
    emit(env, ctx, { type: "item.moved", workspaceId: await boardWorkspace(env, targetBoard), boardId: targetBoard, itemId, userId: actor.userId, groupId, fromGroupId: fromGroup, depth: actor.depth ?? 0 });
  }
  return item;
}

export async function archiveItem(env: Env, ctx: Waiter, actor: Actor, itemId: string, mode: "archive" | "delete" | "restore") {
  const item = await getItem(env, itemId).catch(async () => {
    if (mode !== "restore") throw new Error("missing");
    const r = await first(env.DB, "SELECT * FROM items WHERE id = ?", itemId);
    if (!r) notFound();
    return toItem(r);
  });
  const t = now();
  if (mode === "restore") {
    await env.DB.prepare("UPDATE items SET archived_at = NULL, deleted_at = NULL, updated_at = ? WHERE id = ? OR parent_id = ?").bind(t, itemId, itemId).run();
    item.archived_at = null;
    broadcast(env, ctx, item.board_id, { t: "item.upsert", item });
  } else {
    const col = mode === "archive" ? "archived_at" : "deleted_at";
    await env.DB.prepare(`UPDATE items SET ${col} = ? WHERE id = ? OR parent_id = ?`).bind(t, itemId, itemId).run();
    broadcast(env, ctx, item.board_id, { t: "item.delete", id: itemId });
    ctx.waitUntil(env.VECTORS?.deleteByIds([itemId]).catch(() => undefined) ?? Promise.resolve());
  }
  logActivity(env, ctx, { boardId: item.board_id, itemId, userId: actor.userId, action: mode === "restore" ? "restored" : mode === "archive" ? "archived" : "deleted", oldValue: item.name });
  if (mode === "delete") emit(env, ctx, { type: "item.deleted", workspaceId: await boardWorkspace(env, item.board_id), boardId: item.board_id, itemId, userId: actor.userId, depth: actor.depth ?? 0 });
  return item;
}

export async function duplicateItem(env: Env, ctx: Waiter, actor: Actor, itemId: string, withUpdates = false) {
  const src = await getItem(env, itemId);
  const copy = await createItem(env, ctx, actor, {
    boardId: src.board_id,
    groupId: src.group_id,
    parentId: src.parent_id,
    name: `${src.name} (copy)`,
    vals: src.vals,
    position: src.position + 0.5,
  });
  const subs = (await all(env.DB, "SELECT * FROM items WHERE parent_id = ? AND deleted_at IS NULL AND archived_at IS NULL ORDER BY position", itemId)).map(toItem);
  for (const s of subs) await createItem(env, ctx, actor, { boardId: src.board_id, parentId: copy.id, name: s.name, vals: s.vals });
  if (withUpdates) {
    await env.DB.prepare(
      `INSERT INTO updates (id, item_id, board_id, parent_id, user_id, body, pinned, created_at)
       SELECT 'up_' || lower(hex(randomblob(8))), ?, board_id, NULL, user_id, body, pinned, created_at FROM updates WHERE item_id = ? AND parent_id IS NULL`,
    )
      .bind(copy.id, itemId)
      .run();
  }
  return copy;
}

export async function loadBoardForEngine(env: Env, boardId: string): Promise<Board | null> {
  const r = await first(env.DB, "SELECT * FROM boards WHERE id = ?", boardId);
  return r ? ({ ...(r as unknown as Board), settings: {} } as Board) : null;
}
