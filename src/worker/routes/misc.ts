// Inbox (notifications), My Work, global search and people directory.
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { all, now, run, toColumn, toItem, qs, parseJSON } from "../lib/db";
import { visibleBoardIds } from "../lib/perms";
import { embed } from "../lib/ai";
import { progressColumn, rollup } from "../lib/portfolio";
import { requireWorkspace } from "../lib/perms";

const r = new Hono<AppEnv>();

// ---- Notifications ----
r.get("/notifications", async (c) => {
  const uid = c.get("user").id;
  const unreadOnly = c.req.query("unread") === "1";
  const rows = await all(
    c.env.DB,
    `SELECT n.*, b.name AS board_name, i.name AS item_name FROM notifications n
       LEFT JOIN boards b ON b.id = n.board_id LEFT JOIN items i ON i.id = n.item_id
      WHERE n.user_id = ? ${unreadOnly ? "AND n.read_at IS NULL" : ""} ORDER BY n.created_at DESC LIMIT 200`,
    uid,
  );
  const unread = await all<{ n: number }>(c.env.DB, "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL", uid);
  return c.json({ notifications: rows, unread: unread[0]?.n ?? 0 });
});

r.post("/notifications/read", async (c) => {
  const body = z.object({ ids: z.array(z.string()).optional(), all: z.boolean().optional(), unread: z.boolean().optional() }).parse(await c.req.json());
  const uid = c.get("user").id;
  const val = body.unread ? null : now();
  if (body.all) await run(c.env.DB, "UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL", val, uid);
  else if (body.ids?.length) await c.env.DB.prepare(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND id IN (${qs(body.ids.length)})`).bind(val, uid, ...body.ids).run();
  return c.json({ ok: true });
});

r.delete("/notifications/:id", async (c) => {
  await run(c.env.DB, "DELETE FROM notifications WHERE id = ? AND user_id = ?", c.req.param("id"), c.get("user").id);
  return c.json({ ok: true });
});

// ---- My Work: everything assigned to me across all boards ----
// ---- Portfolio roll-up for the workspace dashboard ----
r.get("/portfolio", async (c) => {
  const uid = c.get("user").id;
  const wsId = c.req.query("workspace");
  if (!wsId) return c.json({ error: "workspace is required" }, 400);
  await requireWorkspace(c.env, wsId, uid, "guest"); // only counts boards they can see
  const ids = await visibleBoardIds(c.env, uid, wsId);
  const boards = ids.length
    ? await all<{ id: string; name: string; icon: string | null; folder: string | null; item_noun: string; updated_at: number }>(
        c.env.DB,
        `SELECT b.id, b.name, b.icon, f.name AS folder, b.item_noun, b.updated_at FROM boards b LEFT JOIN folders f ON f.id = b.folder_id
          WHERE b.id IN (${qs(ids.length)}) AND b.is_template = 0 ORDER BY b.updated_at DESC LIMIT 60`,
        ...ids,
      )
    : [];
  const boardIds = boards.map((b) => b.id);
  const columns: ReturnType<typeof toColumn>[] = [];
  const items: ReturnType<typeof toItem>[] = [];
  const doneAt = new Map<string, number>();
  const since = now() - 8 * 7 * 86400000;
  for (let i = 0; i < boardIds.length && items.length < 6000; i += 40) {
    const chunk = boardIds.slice(i, i + 40);
    const cols = (await all(c.env.DB, `SELECT * FROM columns WHERE board_id IN (${qs(chunk.length)})`, ...chunk)).map(toColumn);
    columns.push(...cols);
    items.push(
      ...(await all(c.env.DB, `SELECT * FROM items WHERE board_id IN (${qs(chunk.length)}) AND deleted_at IS NULL AND archived_at IS NULL LIMIT 3000`, ...chunk)).map(toItem),
    );
    // when items moved to a "done" label, for the burn-up chart
    const prog = chunk.map((b) => progressColumn(cols.filter((x) => x.board_id === b))).filter((x) => !!x);
    if (!prog.length) continue;
    const doneLabels = new Map(prog.map((p) => [p.id, new Set((p.settings.labels ?? []).filter((l) => l.done).map((l) => l.id))]));
    const changes = await all<{ item_id: string; column_id: string; new_value: string | null; created_at: number }>(
      c.env.DB,
      `SELECT item_id, column_id, new_value, created_at FROM activity
        WHERE board_id IN (${qs(chunk.length)}) AND action = 'column_changed' AND column_id IN (${qs(prog.length)}) AND created_at > ? ORDER BY created_at`,
      ...chunk,
      ...prog.map((p) => p.id),
      since,
    );
    for (const ch of changes) {
      const label = parseJSON<{ label?: string } | null>(ch.new_value, null)?.label;
      if (label && doneLabels.get(ch.column_id)?.has(label)) doneAt.set(ch.item_id, ch.created_at);
    }
  }
  return c.json(rollup(boards, columns, items, doneAt));
});

r.get("/my-work", async (c) => {
  const uid = c.get("user").id;
  const boardIds = await visibleBoardIds(c.env, uid);
  if (!boardIds.length) return c.json({ items: [], columns: [], boards: [] });
  const items: ReturnType<typeof toItem>[] = [];
  const columns: ReturnType<typeof toColumn>[] = [];
  const boards: { id: string; name: string; workspace_id: string }[] = [];
  for (let i = 0; i < boardIds.length; i += 80) {
    const chunk = boardIds.slice(i, i + 80);
    const cols = (await all(c.env.DB, `SELECT * FROM columns WHERE board_id IN (${qs(chunk.length)})`, ...chunk)).map(toColumn);
    columns.push(...cols);
    const peopleCols = cols.filter((x) => x.type === "people");
    if (!peopleCols.length) continue;
    // json_each over the people column's ids array, matching me
    const rows = await all(
      c.env.DB,
      `SELECT DISTINCT i.*, b.name AS board_name, g.name AS group_name FROM items i
         JOIN boards b ON b.id = i.board_id JOIN groups_ g ON g.id = i.group_id
         JOIN columns col ON col.board_id = i.board_id AND col.type = 'people'
         JOIN json_each(json_extract(i.vals, '$."' || col.id || '".ids')) j
        WHERE i.board_id IN (${qs(chunk.length)}) AND i.deleted_at IS NULL AND i.archived_at IS NULL AND j.value = ?
        LIMIT 1000`,
      ...chunk,
      uid,
    );
    items.push(...rows.map(toItem));
    boards.push(...(await all<{ id: string; name: string; workspace_id: string }>(c.env.DB, `SELECT id, name, workspace_id FROM boards WHERE id IN (${qs(chunk.length)})`, ...chunk)));
  }
  const usedBoards = new Set(items.map((i) => i.board_id));
  return c.json({ items, columns: columns.filter((c) => usedBoards.has(c.board_id)), boards: boards.filter((b) => usedBoards.has(b.id)) });
});

// ---- Search ----
r.get("/search", async (c) => {
  const uid = c.get("user").id;
  const q = (c.req.query("q") ?? "").trim();
  const mode = c.req.query("mode") ?? "keyword";
  const wsId = c.req.query("workspace");
  if (q.length < 1) return c.json({ items: [], boards: [], docs: [] });
  const boardIds = await visibleBoardIds(c.env, uid, wsId || undefined);
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const boards = boardIds.length
    ? await all(c.env.DB, `SELECT id, name, icon, workspace_id FROM boards WHERE id IN (${qs(Math.min(boardIds.length, 90))}) AND name LIKE ? LIMIT 10`, ...boardIds.slice(0, 90), like)
    : [];
  const wsIds = (await all<{ workspace_id: string }>(c.env.DB, "SELECT workspace_id FROM workspace_members WHERE user_id = ? AND role != 'guest'", uid)).map((w) => w.workspace_id).filter((w) => !wsId || w === wsId);
  const docs = wsIds.length
    ? await all(c.env.DB, `SELECT id, title, icon, workspace_id, substr(content, 1, 200) AS snippet FROM docs WHERE workspace_id IN (${qs(wsIds.length)}) AND (title LIKE ? OR content LIKE ?) LIMIT 10`, ...wsIds, like, like)
    : [];

  let items: Record<string, unknown>[] = [];
  let semantic = false;
  let semanticNote: string | undefined;
  if (mode === "semantic" && c.env.VECTORS && c.env.AI) {
    try {
      const vec = await embed(c.env, q);
      const res = await c.env.VECTORS.query(vec, { topK: 30, returnMetadata: "none", ...(wsId ? { filter: { workspace_id: wsId } } : {}) });
      const allowed = new Set(boardIds);
      const ids = res.matches.map((m) => m.id);
      if (!ids.length) semanticNote = "no indexed items yet";
      if (ids.length) {
        const rows = await all(c.env.DB, `SELECT i.id, i.name, i.board_id, i.group_id, i.vals, b.name AS board_name FROM items i JOIN boards b ON b.id = i.board_id WHERE i.id IN (${qs(ids.length)}) AND i.deleted_at IS NULL`, ...ids);
        const score = new Map(res.matches.map((m) => [m.id, m.score]));
        items = rows.filter((r) => allowed.has(r.board_id as string)).map((r) => ({ ...r, vals: parseJSON(r.vals, {}), score: score.get(r.id as string) })).sort((a, b) => (b.score as number) - (a.score as number));
        semantic = true;
      }
    } catch (e) {
      semanticNote = `semantic search unavailable: ${String(e).slice(0, 200)}`;
      console.warn(semanticNote);
    }
  }
  if (!semantic) {
    for (let i = 0; i < boardIds.length && items.length < 50; i += 90) {
      const chunk = boardIds.slice(i, i + 90);
      items.push(
        ...(await all(
          c.env.DB,
          `SELECT i.id, i.name, i.board_id, i.group_id, b.name AS board_name FROM items i JOIN boards b ON b.id = i.board_id
            WHERE i.board_id IN (${qs(chunk.length)}) AND i.deleted_at IS NULL AND i.archived_at IS NULL AND (i.name LIKE ? OR i.vals LIKE ?)
            ORDER BY i.updated_at DESC LIMIT 50`,
          ...chunk,
          like,
          like,
        )),
      );
    }
    // updates text too
    if (boardIds.length) {
      const ups = await all(
        c.env.DB,
        `SELECT DISTINCT i.id, i.name, i.board_id, i.group_id, b.name AS board_name, substr(u.body, 1, 160) AS snippet FROM updates u JOIN items i ON i.id = u.item_id JOIN boards b ON b.id = i.board_id
          WHERE u.board_id IN (${qs(Math.min(boardIds.length, 90))}) AND u.body LIKE ? AND i.deleted_at IS NULL LIMIT 20`,
        ...boardIds.slice(0, 90),
        like,
      );
      const seen = new Set(items.map((i) => i.id));
      for (const u of ups) if (!seen.has(u.id)) items.push(u);
    }
  }
  return c.json({ items: items.slice(0, 50), boards, docs, semantic, ...(semanticNote ? { semanticNote } : {}) });
});

// ---- Recently updated items (home feed) ----
r.get("/recent", async (c) => {
  const uid = c.get("user").id;
  const boardIds = await visibleBoardIds(c.env, uid);
  if (!boardIds.length) return c.json({ activity: [], boards: [] });
  const ids = boardIds.slice(0, 90);
  const [activity, boards] = await Promise.all([
    all(
      c.env.DB,
      `SELECT a.*, i.name AS item_name, b.name AS board_name, u.name AS user_name, u.color AS user_color FROM activity a
         LEFT JOIN items i ON i.id = a.item_id JOIN boards b ON b.id = a.board_id LEFT JOIN users u ON u.id = a.user_id
        WHERE a.board_id IN (${qs(ids.length)}) ORDER BY a.created_at DESC LIMIT 40`,
      ...ids,
    ),
    all(c.env.DB, `SELECT id, name, icon, workspace_id, updated_at FROM boards WHERE id IN (${qs(ids.length)}) ORDER BY updated_at DESC LIMIT 12`, ...ids),
  ]);
  return c.json({ activity, boards });
});

export default r;
