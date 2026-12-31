// Time tracking: timers, entries logged by hand, and the timesheet report.
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import type { TimeEntry } from "../../shared/types";
import { all, badRequest, first, forbidden, notFound, now, run, qs } from "../lib/db";
import { requireBoard, requireItem, requireWorkspace, visibleBoardIds, workspaceRole } from "../lib/perms";
import { setColumnValue } from "../lib/items";
import { newId } from "../../shared/columns";

const r = new Hono<AppEnv>();
type C = Context<AppEnv>;

const FIELDS = `t.id, t.item_id, t.column_id, t.user_id, t.started_at, t.seconds, t.note, i.name AS item_name, i.board_id, b.name AS board_name, u.name AS user_name
  FROM time_entries t JOIN items i ON i.id = t.item_id JOIN boards b ON b.id = i.board_id LEFT JOIN users u ON u.id = t.user_id`;
const MAX_ENTRIES = 10_000;
const MAX_SECONDS = 24 * 3600;

const timeColumns = async (c: C, boardId: string) => (await all<{ id: string }>(c.env.DB, "SELECT id FROM columns WHERE board_id = ? AND type = 'time_tracking' ORDER BY position", boardId)).map((x) => x.id);

/** Puts the sum of the entries, and the running timer if there is one, into the item's cell. */
async function syncCell(c: C, itemId: string, columnId: string) {
  const item = await first<{ board_id: string }>(c.env.DB, "SELECT board_id FROM items WHERE id = ?", itemId);
  if (!item || !(await timeColumns(c, item.board_id)).includes(columnId)) return null; // the column is gone; the entries stay in the report
  const [sum, open] = await Promise.all([
    first<{ n: number }>(c.env.DB, "SELECT COALESCE(SUM(seconds), 0) AS n FROM time_entries WHERE item_id = ? AND column_id = ?", itemId, columnId),
    first<{ started_at: number; user_id: string }>(c.env.DB, "SELECT started_at, user_id FROM time_entries WHERE item_id = ? AND column_id = ? AND seconds IS NULL", itemId, columnId),
  ]);
  const total = sum?.n ?? 0;
  const value = open ? { total, running: true, startedAt: open.started_at, by: open.user_id } : total ? { total } : null;
  return setColumnValue(c.env, c.executionCtx, { userId: c.get("user").id, time: true }, itemId, columnId, value);
}

const stop = (c: C, e: { id: string; started_at: number }) => run(c.env.DB, "UPDATE time_entries SET seconds = ? WHERE id = ? AND seconds IS NULL", Math.max(1, Math.round((now() - e.started_at) / 1000)), e.id);

/** Starts or stops the timer. One person has one timer running at a time, so starting one stops their other. */
r.post("/items/:id/timer/:columnId", async (c) => {
  const itemId = c.req.param("id"), columnId = c.req.param("columnId"), uid = c.get("user").id;
  const board = await requireItem(c.env, itemId, uid, "edit");
  if (!(await timeColumns(c, board.id)).includes(columnId)) badRequest("Not a time tracking column");
  const open = await first<{ id: string; started_at: number }>(c.env.DB, "SELECT id, started_at FROM time_entries WHERE item_id = ? AND column_id = ? AND seconds IS NULL", itemId, columnId);
  let stopped: string | undefined;
  if (open) await stop(c, open);
  else {
    const others = await all<{ id: string; item_id: string; column_id: string; started_at: number; name: string }>(c.env.DB, "SELECT t.*, i.name FROM time_entries t JOIN items i ON i.id = t.item_id WHERE t.user_id = ? AND t.seconds IS NULL", uid);
    for (const o of others) {
      await stop(c, o);
      await syncCell(c, o.item_id, o.column_id);
      stopped = o.name;
    }
    await run(c.env.DB, "INSERT INTO time_entries (id, item_id, column_id, user_id, started_at, created_at) VALUES (?, ?, ?, ?, ?, ?)", newId("te_"), itemId, columnId, uid, now(), now());
  }
  return c.json({ item: await syncCell(c, itemId, columnId), ...(stopped ? { stopped } : {}) });
});

r.get("/items/:id/time", async (c) => {
  await requireItem(c.env, c.req.param("id"), c.get("user").id);
  return c.json(await all<TimeEntry>(c.env.DB, `SELECT ${FIELDS} WHERE t.item_id = ? ORDER BY t.started_at DESC LIMIT 500`, c.req.param("id")));
});

const EntryBody = z.object({
  startedAt: z.number().int().min(0),
  seconds: z.number().int().min(60, "Log at least a minute").max(MAX_SECONDS, "Log at most 24 hours at a time"),
  note: z.string().max(500).nullable().optional(),
});

r.post("/items/:id/time", async (c) => {
  const itemId = c.req.param("id"), uid = c.get("user").id;
  const board = await requireItem(c.env, itemId, uid, "edit");
  const body = EntryBody.extend({ columnId: z.string().optional(), userId: z.string().optional() }).parse(await c.req.json());
  const cols = await timeColumns(c, board.id);
  if (!cols.length) badRequest("Add a Time tracking column to this board first");
  const columnId = body.columnId ?? cols[0];
  if (!cols.includes(columnId)) badRequest("Not a time tracking column");
  const userId = body.userId ?? uid;
  if (userId !== uid) {
    if (board.my_role !== "owner") forbidden("Only board owners can log time for someone else");
    if (!(await workspaceRole(c.env, board.workspace_id, userId))) badRequest("They aren't in this workspace");
  }
  const id = newId("te_");
  await run(c.env.DB, "INSERT INTO time_entries (id, item_id, column_id, user_id, started_at, seconds, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, itemId, columnId, userId, body.startedAt, body.seconds, body.note?.trim() || null, now());
  await syncCell(c, itemId, columnId);
  return c.json(await first(c.env.DB, `SELECT ${FIELDS} WHERE t.id = ?`, id));
});

/** Your own entries, or anyone's if you own the board. */
async function ownEntry(c: C) {
  const e = await first<TimeEntry>(c.env.DB, `SELECT ${FIELDS} WHERE t.id = ? AND i.deleted_at IS NULL`, c.req.param("id"));
  if (!e) notFound("Time entry not found");
  const board = await requireBoard(c.env, e.board_id, c.get("user").id, "edit");
  if (e.user_id !== c.get("user").id && board.my_role !== "owner") forbidden("You can only change your own time");
  return e;
}

r.patch("/time/:id", async (c) => {
  const e = await ownEntry(c);
  const body = EntryBody.partial().parse(await c.req.json());
  if (e.seconds === null && (body.seconds !== undefined || body.startedAt !== undefined)) badRequest("Stop the timer first");
  await run(c.env.DB, "UPDATE time_entries SET started_at = ?, seconds = ?, note = ? WHERE id = ?", body.startedAt ?? e.started_at, body.seconds ?? e.seconds, body.note === undefined ? e.note : body.note?.trim() || null, e.id);
  if (body.seconds !== undefined) await syncCell(c, e.item_id, e.column_id);
  return c.json(await first(c.env.DB, `SELECT ${FIELDS} WHERE t.id = ?`, e.id));
});

r.delete("/time/:id", async (c) => {
  const e = await ownEntry(c);
  await run(c.env.DB, "DELETE FROM time_entries WHERE id = ?", e.id);
  await syncCell(c, e.item_id, e.column_id);
  return c.json({ ok: true });
});

/** Every entry that started in a period, on the boards you can see. The page adds them up by day in your time zone. */
r.get("/time", async (c) => {
  const q = z
    .object({ workspace: z.string(), from: z.coerce.number().int(), to: z.coerce.number().int(), user: z.string().optional(), board: z.string().optional() })
    .parse(c.req.query());
  const uid = c.get("user").id;
  await requireWorkspace(c.env, q.workspace, uid);
  const boards = (await visibleBoardIds(c.env, uid, q.workspace)).filter((b) => !q.board || b === q.board);
  const entries: TimeEntry[] = [];
  for (let i = 0; i < boards.length && entries.length <= MAX_ENTRIES; i += 90) {
    const chunk = boards.slice(i, i + 90);
    entries.push(
      ...(await all<TimeEntry>(
        c.env.DB,
        `SELECT ${FIELDS} WHERE t.started_at >= ? AND t.started_at < ? AND i.board_id IN (${qs(chunk.length)}) AND i.deleted_at IS NULL ${q.user ? "AND t.user_id = ?" : ""} ORDER BY t.started_at DESC LIMIT ${MAX_ENTRIES + 1}`,
        q.from,
        q.to,
        ...chunk,
        ...(q.user ? [q.user] : []),
      )),
    );
  }
  entries.sort((a, b) => b.started_at - a.started_at);
  const tracked = await all<{ board_id: string }>(c.env.DB, "SELECT DISTINCT c.board_id FROM columns c JOIN boards b ON b.id = c.board_id WHERE c.type = 'time_tracking' AND b.workspace_id = ? AND b.archived_at IS NULL", q.workspace);
  return c.json({ entries: entries.slice(0, MAX_ENTRIES), truncated: entries.length > MAX_ENTRIES, trackedBoards: tracked.map((x) => x.board_id).filter((b) => boards.includes(b)) });
});

export default r;
