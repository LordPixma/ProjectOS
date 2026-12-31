import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { all, badRequest, first, now, run, toDashboard, nextPosition, qs } from "../lib/db";
import { joinWorkspace, requireBoard, requireWorkspace, visibleBoardIds, workspaceRole, type BoardGrant } from "../lib/perms";
import { dropLive } from "../realtime";
import { newId } from "../../shared/columns";
import { randomToken } from "../lib/auth";
import { sendEmail, notify } from "../lib/notify";

const r = new Hono<AppEnv>();

r.get("/", async (c) => {
  const rows = await all(
    c.env.DB,
    "SELECT w.*, wm.role FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id WHERE wm.user_id = ? ORDER BY w.created_at",
    c.get("user").id,
  );
  return c.json(rows);
});

r.post("/", async (c) => {
  const body = z.object({ name: z.string().min(1).max(100), description: z.string().max(500).optional(), color: z.string().optional(), icon: z.string().optional() }).parse(await c.req.json());
  const id = newId("ws_");
  const t = now();
  const uid = c.get("user").id;
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO workspaces (id, name, description, color, icon, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(id, body.name, body.description ?? null, body.color ?? "#6161ff", body.icon ?? null, uid, t),
    c.env.DB.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").bind(id, uid, t),
  ]);
  return c.json({ id });
});

r.patch("/:id", async (c) => {
  const id = c.req.param("id");
  await requireWorkspace(c.env, id, c.get("user").id, "admin");
  const body = z.object({ name: z.string().min(1).max(100).optional(), description: z.string().max(500).nullable().optional(), color: z.string().optional(), icon: z.string().nullable().optional() }).parse(await c.req.json());
  for (const [k, v] of Object.entries(body)) if (v !== undefined) await run(c.env.DB, `UPDATE workspaces SET ${k} = ? WHERE id = ?`, v, id);
  return c.json({ ok: true });
});

r.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const role = await requireWorkspace(c.env, id, c.get("user").id, "admin");
  if (role !== "owner") badRequest("Only the owner can delete a workspace");
  await run(c.env.DB, "DELETE FROM workspaces WHERE id = ?", id);
  return c.json({ ok: true });
});

/** Sidebar tree: folders, boards, docs, dashboards the user can see. */
r.get("/:id/tree", async (c) => {
  const id = c.req.param("id");
  const uid = c.get("user").id;
  const role = await requireWorkspace(c.env, id, uid, "guest");
  const boardIds = await visibleBoardIds(c.env, uid, id);
  const [folders, boards, docs, dashboards, favorites] = await Promise.all([
    all(c.env.DB, "SELECT * FROM folders WHERE workspace_id = ? ORDER BY position", id),
    boardIds.length
      ? all(c.env.DB, `SELECT id, workspace_id, folder_id, name, kind, icon, position, is_template, updated_at FROM boards WHERE id IN (${qs(boardIds.length)}) ORDER BY position`, ...boardIds)
      : Promise.resolve([]),
    all(c.env.DB, "SELECT id, workspace_id, folder_id, title, icon, position, updated_at FROM docs WHERE workspace_id = ? AND item_id IS NULL ORDER BY position", id),
    all(c.env.DB, "SELECT * FROM dashboards WHERE workspace_id = ? ORDER BY position", id),
    all(c.env.DB, "SELECT target_type, target_id FROM favorites WHERE user_id = ?", uid),
  ]);
  if (role === "guest") {
    const used = new Set(boards.map((b) => b.folder_id));
    return c.json({ role, folders: folders.filter((f) => used.has(f.id)).map((f) => ({ ...f, parent_id: null })), boards, docs: [], dashboards: [], favorites });
  }
  return c.json({ role, folders, boards, docs, dashboards: dashboards.map(toDashboard), favorites });
});

// ---- Members ----
r.get("/:id/members", async (c) => {
  const id = c.req.param("id");
  const uid = c.get("user").id;
  const role = await requireWorkspace(c.env, id, uid, "guest");
  if (role === "guest") {
    // only the people on boards they can open, without email addresses
    const members = await all<{ id: string; email: string }>(
      c.env.DB,
      `SELECT DISTINCT u.id, u.email, u.name, u.color, u.title, u.avatar_key, wm.role FROM workspace_members wm JOIN users u ON u.id = wm.user_id
         JOIN boards b ON b.workspace_id = wm.workspace_id JOIN board_members mine ON mine.board_id = b.id AND mine.user_id = ?2
         LEFT JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = u.id
        WHERE wm.workspace_id = ?1 AND b.archived_at IS NULL AND (bm.user_id IS NOT NULL OR b.owner_id = u.id OR u.id = ?2) ORDER BY u.name`,
      id,
      uid,
    );
    return c.json({ members: members.map((m) => (m.id === uid ? m : { ...m, email: "" })), teams: [], invites: [], guestBoards: [] });
  }
  const admin = role === "owner" || role === "admin";
  const [members, teams, invites, guestBoards] = await Promise.all([
    all(c.env.DB, "SELECT u.id, u.email, u.name, u.color, u.title, u.avatar_key, u.last_seen_at, wm.role FROM workspace_members wm JOIN users u ON u.id = wm.user_id WHERE wm.workspace_id = ? ORDER BY u.name", id),
    all<{ id: string; name: string; color: string; workspace_id: string }>(c.env.DB, "SELECT * FROM teams WHERE workspace_id = ? ORDER BY name", id),
    // links let whoever holds them in, so only admins get them
    !admin ? [] : all(c.env.DB, "SELECT token, email, role, boards, created_at, expires_at FROM invites WHERE workspace_id = ? AND accepted_by IS NULL AND expires_at > ? ORDER BY created_at DESC", id, now()),
    !admin
      ? []
      : all(
          c.env.DB,
          `SELECT bm.user_id, bm.board_id, bm.role, b.name FROM board_members bm JOIN boards b ON b.id = bm.board_id
             JOIN workspace_members wm ON wm.workspace_id = b.workspace_id AND wm.user_id = bm.user_id
            WHERE b.workspace_id = ? AND wm.role = 'guest' AND b.archived_at IS NULL ORDER BY b.name`,
          id,
        ),
  ]);
  const tm = teams.length ? await all<{ team_id: string; user_id: string }>(c.env.DB, `SELECT * FROM team_members WHERE team_id IN (${qs(teams.length)})`, ...teams.map((t) => t.id)) : [];
  return c.json({ members, teams: teams.map((t) => ({ ...t, member_ids: tm.filter((x) => x.team_id === t.id).map((x) => x.user_id) })), invites, guestBoards });
});

/** Ends their live connections to the workspace's boards and docs. */
async function dropFromWorkspace(env: Env, wsId: string, userId: string) {
  const rooms = await all<{ room: string }>(env.DB, "SELECT 'board:' || id AS room FROM boards WHERE workspace_id = ?1 AND archived_at IS NULL UNION ALL SELECT 'doc:' || id FROM docs WHERE workspace_id = ?1", wsId);
  for (let i = 0; i < rooms.length; i += 40) await dropLive(env, rooms.slice(i, i + 40).map((r) => r.room), userId);
}

const INVITE_EMAILS_PER_DAY = 25;

r.post("/:id/invites", async (c) => {
  const id = c.req.param("id");
  const uid = c.get("user").id;
  const body = z
    .object({
      email: z.string().email().optional(),
      role: z.enum(["admin", "member", "viewer", "guest"]).default("member"),
      boardIds: z.array(z.string()).max(50).default([]), // guests only: the boards they may open
      access: z.enum(["viewer", "editor"]).default("viewer"),
    })
    .parse(await c.req.json());
  let boards: BoardGrant[] = [];
  if (body.role === "guest") {
    // Board owners may bring guests to their own boards without being an admin.
    if (!body.boardIds.length) badRequest("Choose at least one board for the guest");
    for (const b of new Set(body.boardIds)) {
      const board = await requireBoard(c.env, b, uid, "owner");
      if (board.workspace_id !== id) badRequest("That board is in another workspace");
      boards.push({ id: b, role: body.access });
    }
  } else await requireWorkspace(c.env, id, uid, "admin");
  const token = randomToken(18);
  await run(c.env.DB, "INSERT INTO invites (token, workspace_id, email, role, boards, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", token, id, body.email ?? null, body.role, boards.length ? JSON.stringify(boards) : null, uid, now(), now() + 14 * 86400000);
  const origin = c.env.APP_URL || new URL(c.req.url).origin;
  const link = `${origin}/invite/${token}`;
  let emailed = false;
  if (body.email) {
    // existing user? add directly + notify
    const existing = await first<{ id: string }>(c.env.DB, "SELECT id FROM users WHERE email = ? COLLATE NOCASE", body.email);
    if (existing) {
      const already = await workspaceRole(c.env, id, existing.id);
      if (already && (already !== "guest" || body.role !== "guest")) {
        await run(c.env.DB, "DELETE FROM invites WHERE token = ?", token);
        badRequest(already === "guest" ? "They're already a guest here. Change their role in the list below." : "They're already in this workspace");
      }
      await joinWorkspace(c.env, id, existing.id, body.role, boards);
      await run(c.env.DB, "UPDATE invites SET accepted_by = ? WHERE token = ?", existing.id, token);
      const ws = await first<{ name: string }>(c.env.DB, "SELECT name FROM workspaces WHERE id = ?", id);
      await notify(c.env, { userIds: [existing.id], actorId: uid, type: "invite", workspaceId: id, boardId: boards[0]?.id, text: boards.length ? `${c.get("user").name} shared ${boards.length === 1 ? "a board" : `${boards.length} boards`} with you in “${ws?.name}”` : `${c.get("user").name} added you to the workspace “${ws?.name}”`, email: true });
      return c.json({ added: true, link });
    }
    // Signup is open, so cap invite emails per user to keep the sending domain's reputation safe.
    const day = new Date().toISOString().slice(0, 10);
    const capKey = `invite-mail:${uid}:${day}`;
    const sent = Number((await c.env.KV.get(capKey)) ?? 0);
    if (sent >= INVITE_EMAILS_PER_DAY) return c.json({ token, link, emailed: false, emailLimited: true });
    await c.env.KV.put(capKey, String(sent + 1), { expirationTtl: 2 * 86400 });
    emailed = await sendEmail(c.env, body.email, `${c.get("user").name} invited you to ${c.env.APP_NAME}`, boards.length ? `${c.get("user").name} invited you to follow ${boards.length === 1 ? "a project" : `${boards.length} projects`} in ${c.env.APP_NAME}. You'll only see what's been shared with you.` : `${c.get("user").name} invited you to collaborate in ${c.env.APP_NAME}.`, `/invite/${token}`, { settingsFooter: false });
  }
  return c.json({ token, link, emailed });
});

r.delete("/:id/invites/:token", async (c) => {
  await requireWorkspace(c.env, c.req.param("id"), c.get("user").id, "admin");
  await run(c.env.DB, "DELETE FROM invites WHERE token = ? AND workspace_id = ?", c.req.param("token"), c.req.param("id"));
  return c.json({ ok: true });
});

r.patch("/:id/members/:userId", async (c) => {
  const id = c.req.param("id");
  await requireWorkspace(c.env, id, c.get("user").id, "admin");
  const { role } = z.object({ role: z.enum(["admin", "member", "viewer", "guest"]) }).parse(await c.req.json());
  const target = await first<{ role: string }>(c.env.DB, "SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?", id, c.req.param("userId"));
  if (target?.role === "owner") badRequest("Can't change the owner's role");
  await run(c.env.DB, "UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?", role, id, c.req.param("userId"));
  if (role === "guest") c.executionCtx.waitUntil(dropFromWorkspace(c.env, id, c.req.param("userId")));
  return c.json({ ok: true });
});

r.delete("/:id/members/:userId", async (c) => {
  const id = c.req.param("id");
  const me = c.get("user").id;
  const target = c.req.param("userId");
  if (target !== me) await requireWorkspace(c.env, id, me, "admin");
  const t = await first<{ role: string }>(c.env.DB, "SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?", id, target);
  if (t?.role === "owner") badRequest("The owner can't leave the workspace");
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?").bind(id, target),
    c.env.DB.prepare("DELETE FROM board_members WHERE user_id = ? AND board_id IN (SELECT id FROM boards WHERE workspace_id = ?)").bind(target, id),
    c.env.DB.prepare("DELETE FROM team_members WHERE user_id = ? AND team_id IN (SELECT id FROM teams WHERE workspace_id = ?)").bind(target, id),
  ]);
  c.executionCtx.waitUntil(dropFromWorkspace(c.env, id, target));
  return c.json({ ok: true });
});

// ---- Teams ----
r.post("/:id/teams", async (c) => {
  const id = c.req.param("id");
  await requireWorkspace(c.env, id, c.get("user").id, "admin");
  const body = z.object({ name: z.string().min(1).max(80), color: z.string().optional(), memberIds: z.array(z.string()).default([]) }).parse(await c.req.json());
  const tid = newId("t_");
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO teams (id, workspace_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)").bind(tid, id, body.name, body.color ?? "#a25ddc", now()),
    ...body.memberIds.map((u) => c.env.DB.prepare("INSERT OR IGNORE INTO team_members (team_id, user_id) VALUES (?, ?)").bind(tid, u)),
  ]);
  return c.json({ id: tid });
});

r.put("/:id/teams/:teamId", async (c) => {
  const id = c.req.param("id");
  const tid = c.req.param("teamId");
  await requireWorkspace(c.env, id, c.get("user").id, "admin");
  const body = z.object({ name: z.string().min(1).max(80), color: z.string().optional(), memberIds: z.array(z.string()) }).parse(await c.req.json());
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE teams SET name = ?, color = COALESCE(?, color) WHERE id = ? AND workspace_id = ?").bind(body.name, body.color ?? null, tid, id),
    c.env.DB.prepare("DELETE FROM team_members WHERE team_id = ?").bind(tid),
    ...body.memberIds.map((u) => c.env.DB.prepare("INSERT OR IGNORE INTO team_members (team_id, user_id) VALUES (?, ?)").bind(tid, u)),
  ]);
  return c.json({ ok: true });
});

r.delete("/:id/teams/:teamId", async (c) => {
  await requireWorkspace(c.env, c.req.param("id"), c.get("user").id, "admin");
  await run(c.env.DB, "DELETE FROM teams WHERE id = ? AND workspace_id = ?", c.req.param("teamId"), c.req.param("id"));
  return c.json({ ok: true });
});

// ---- Folders ----
r.post("/:id/folders", async (c) => {
  const id = c.req.param("id");
  await requireWorkspace(c.env, id, c.get("user").id, "edit");
  const body = z.object({ name: z.string().min(1).max(100), parentId: z.string().nullable().optional(), color: z.string().optional() }).parse(await c.req.json());
  const fid = newId("f_");
  await run(c.env.DB, "INSERT INTO folders (id, workspace_id, parent_id, name, color, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", fid, id, body.parentId ?? null, body.name, body.color ?? null, await nextPosition(c.env.DB, "folders", "workspace_id = ?", id), now());
  return c.json({ id: fid });
});

r.patch("/:id/folders/:fid", async (c) => {
  await requireWorkspace(c.env, c.req.param("id"), c.get("user").id, "edit");
  const body = z.object({ name: z.string().min(1).max(100).optional(), color: z.string().nullable().optional(), position: z.number().optional() }).parse(await c.req.json());
  for (const [k, v] of Object.entries(body)) if (v !== undefined) await run(c.env.DB, `UPDATE folders SET ${k} = ? WHERE id = ? AND workspace_id = ?`, v, c.req.param("fid"), c.req.param("id"));
  return c.json({ ok: true });
});

r.delete("/:id/folders/:fid", async (c) => {
  await requireWorkspace(c.env, c.req.param("id"), c.get("user").id, "edit");
  await run(c.env.DB, "DELETE FROM folders WHERE id = ? AND workspace_id = ?", c.req.param("fid"), c.req.param("id"));
  return c.json({ ok: true });
});

// ---- Favorites ----
r.post("/favorites", async (c) => {
  const body = z.object({ type: z.enum(["board", "doc", "dashboard"]), id: z.string(), on: z.boolean() }).parse(await c.req.json());
  if (body.on) await run(c.env.DB, "INSERT OR IGNORE INTO favorites (user_id, target_type, target_id, created_at) VALUES (?, ?, ?, ?)", c.get("user").id, body.type, body.id, now());
  else await run(c.env.DB, "DELETE FROM favorites WHERE user_id = ? AND target_type = ? AND target_id = ?", c.get("user").id, body.type, body.id);
  return c.json({ ok: true });
});

// ---- Admin overview ----
r.get("/:id/stats", async (c) => {
  const id = c.req.param("id");
  await requireWorkspace(c.env, id, c.get("user").id, "admin");
  const s = await first(
    c.env.DB,
    `SELECT
      (SELECT COUNT(*) FROM workspace_members WHERE workspace_id = ?1) AS members,
      (SELECT COUNT(*) FROM boards WHERE workspace_id = ?1 AND archived_at IS NULL) AS boards,
      (SELECT COUNT(*) FROM items i JOIN boards b ON b.id = i.board_id WHERE b.workspace_id = ?1 AND i.deleted_at IS NULL AND i.archived_at IS NULL) AS items,
      (SELECT COUNT(*) FROM updates u JOIN boards b ON b.id = u.board_id WHERE b.workspace_id = ?1) AS updates,
      (SELECT COUNT(*) FROM automations a JOIN boards b ON b.id = a.board_id WHERE b.workspace_id = ?1 AND a.enabled = 1) AS automations,
      (SELECT COALESCE(SUM(size),0) FROM files WHERE workspace_id = ?1) AS storage_bytes,
      (SELECT COUNT(*) FROM docs WHERE workspace_id = ?1) AS docs`,
    id,
  );
  const activity = await all(
    c.env.DB,
    `SELECT date(a.created_at/1000, 'unixepoch') AS day, COUNT(*) AS n FROM activity a JOIN boards b ON b.id = a.board_id
      WHERE b.workspace_id = ? AND a.created_at > ? GROUP BY day ORDER BY day`,
    id,
    now() - 30 * 86400000,
  );
  return c.json({ ...s, activity });
});

// ---- Trash: archived boards + archived / deleted items (30 days) ----
r.get("/:id/trash", async (c) => {
  const id = c.req.param("id");
  const uid = c.get("user").id;
  await requireWorkspace(c.env, id, uid, "edit");
  const boards = await all(
    c.env.DB,
    `SELECT b.id, b.name, b.icon, b.kind, b.archived_at FROM boards b
      WHERE b.workspace_id = ?1 AND b.archived_at IS NOT NULL
        AND (b.kind = 'public' OR b.owner_id = ?2 OR EXISTS (SELECT 1 FROM board_members bm WHERE bm.board_id = b.id AND bm.user_id = ?2))
      ORDER BY b.archived_at DESC LIMIT 200`,
    id,
    uid,
  );
  const ids = await visibleBoardIds(c.env, uid, id);
  const items = ids.length
    ? await all(
        c.env.DB,
        `SELECT i.id, i.name, i.board_id, i.archived_at, i.deleted_at, b.name AS board_name FROM items i JOIN boards b ON b.id = i.board_id
          WHERE i.board_id IN (${qs(Math.min(ids.length, 90))}) AND i.parent_id IS NULL AND (i.archived_at IS NOT NULL OR i.deleted_at > ?)
          ORDER BY COALESCE(i.deleted_at, i.archived_at) DESC LIMIT 300`,
        ...ids.slice(0, 90),
        now() - 30 * 86400000,
      )
    : [];
  return c.json({ boards, items });
});

export default r;
