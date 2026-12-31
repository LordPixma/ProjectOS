// Dashboards & widgets, Docs (realtime), Goals/OKRs.
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { all, badRequest, Conflict, first, now, run, toDashboard, toWidget, toGoal, toColumn, toItem, nextPosition, qs, notFound, sentOnly } from "../lib/db";
import { requireWorkspace, visibleBoardIds, requireBoard, workspaceRole } from "../lib/perms";
import type { Goal } from "../../shared/types";
import { newId, statusLabel } from "../../shared/columns";
import { publish } from "../realtime";

const r = new Hono<AppEnv>();

// ---- Dashboards ----
r.post("/dashboards", async (c) => {
  const body = z.object({ workspaceId: z.string(), name: z.string().min(1).max(200), boardIds: z.array(z.string()).default([]) }).parse(await c.req.json());
  await requireWorkspace(c.env, body.workspaceId, c.get("user").id, "edit");
  const id = newId("d_");
  await run(c.env.DB, "INSERT INTO dashboards (id, workspace_id, name, board_ids, created_by, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id, body.workspaceId, body.name, JSON.stringify(body.boardIds), c.get("user").id, await nextPosition(c.env.DB, "dashboards", "workspace_id = ?", body.workspaceId), now());
  return c.json({ id });
});

async function loadDash(c: { env: AppEnv["Bindings"]; get(k: "user"): { id: string } }, id: string) {
  const d = await first(c.env.DB, "SELECT * FROM dashboards WHERE id = ?", id);
  if (!d) notFound("Dashboard not found");
  const dash = toDashboard(d);
  const role = await requireWorkspace(c.env, dash.workspace_id, c.get("user").id);
  return { dash, role };
}

/** Dashboard + widgets + the data of every connected board the user can see. */
r.get("/dashboards/:id", async (c) => {
  const { dash } = await loadDash(c, c.req.param("id"));
  const visible = new Set(await visibleBoardIds(c.env, c.get("user").id, dash.workspace_id));
  const boardIds = dash.board_ids.filter((b) => visible.has(b));
  const widgets = (await all(c.env.DB, "SELECT * FROM widgets WHERE dashboard_id = ? ORDER BY y, x", dash.id)).map(toWidget);
  let boards: unknown[] = [], columns: unknown[] = [], groups: unknown[] = [], items: unknown[] = [];
  if (boardIds.length) {
    [boards, columns, groups, items] = await Promise.all([
      all(c.env.DB, `SELECT id, name, icon, workspace_id FROM boards WHERE id IN (${qs(boardIds.length)})`, ...boardIds),
      all(c.env.DB, `SELECT * FROM columns WHERE board_id IN (${qs(boardIds.length)}) ORDER BY position`, ...boardIds).then((x) => x.map(toColumn)),
      all(c.env.DB, `SELECT * FROM groups_ WHERE board_id IN (${qs(boardIds.length)}) AND archived_at IS NULL ORDER BY position`, ...boardIds),
      all(c.env.DB, `SELECT * FROM items WHERE board_id IN (${qs(boardIds.length)}) AND deleted_at IS NULL AND archived_at IS NULL AND parent_id IS NULL`, ...boardIds).then((x) => x.map(toItem)),
    ]);
  }
  const members = await all(c.env.DB, "SELECT u.id, u.name, u.color, u.email, wm.role FROM workspace_members wm JOIN users u ON u.id = wm.user_id WHERE wm.workspace_id = ?", dash.workspace_id);
  const goals = (await all(c.env.DB, "SELECT * FROM goals WHERE workspace_id = ?", dash.workspace_id)).map(toGoal);
  return c.json({ dashboard: dash, widgets, boards, columns, groups, items, members, goals });
});

r.patch("/dashboards/:id", async (c) => {
  const { dash } = await loadDash(c, c.req.param("id"));
  await requireWorkspace(c.env, dash.workspace_id, c.get("user").id, "edit");
  const body = z.object({ name: z.string().min(1).max(200).optional(), boardIds: z.array(z.string()).optional() }).parse(await c.req.json());
  if (body.name) await run(c.env.DB, "UPDATE dashboards SET name = ? WHERE id = ?", body.name, dash.id);
  if (body.boardIds) await run(c.env.DB, "UPDATE dashboards SET board_ids = ? WHERE id = ?", JSON.stringify(body.boardIds), dash.id);
  return c.json({ ok: true });
});

r.delete("/dashboards/:id", async (c) => {
  const { dash } = await loadDash(c, c.req.param("id"));
  await requireWorkspace(c.env, dash.workspace_id, c.get("user").id, "edit");
  await run(c.env.DB, "DELETE FROM dashboards WHERE id = ?", dash.id);
  return c.json({ ok: true });
});

const WidgetBody = z.object({
  type: z.enum(["number", "chart", "battery", "workload", "list", "text", "goal", "countdown"]),
  title: z.string().max(200),
  settings: z.record(z.string(), z.unknown()).default({}),
  x: z.number().int().min(0).max(11).default(0),
  y: z.number().int().min(0).default(0),
  w: z.number().int().min(1).max(12).default(4),
  h: z.number().int().min(1).max(12).default(3),
});

r.post("/dashboards/:id/widgets", async (c) => {
  const { dash } = await loadDash(c, c.req.param("id"));
  await requireWorkspace(c.env, dash.workspace_id, c.get("user").id, "edit");
  const body = WidgetBody.parse(await c.req.json());
  const maxY = await first<{ y: number | null }>(c.env.DB, "SELECT MAX(y + h) AS y FROM widgets WHERE dashboard_id = ?", dash.id);
  const id = newId("w_");
  const w = { id, dashboard_id: dash.id, ...body, y: body.y || (maxY?.y ?? 0) };
  await run(c.env.DB, "INSERT INTO widgets (id, dashboard_id, type, title, settings, x, y, w, h) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", id, dash.id, w.type, w.title, JSON.stringify(w.settings), w.x, w.y, w.w, w.h);
  return c.json(w);
});

r.patch("/widgets/:id", async (c) => {
  const cur = await first(c.env.DB, "SELECT w.*, d.workspace_id FROM widgets w JOIN dashboards d ON d.id = w.dashboard_id WHERE w.id = ?", c.req.param("id"));
  if (!cur) notFound("Widget not found");
  await requireWorkspace(c.env, cur.workspace_id as string, c.get("user").id, "edit");
  const raw = (await c.req.json()) as Record<string, unknown>;
  const body = sentOnly(WidgetBody.partial().parse(raw), raw);
  const w = { ...toWidget(cur), ...body, settings: { ...toWidget(cur).settings, ...(body.settings ?? {}) } };
  await run(c.env.DB, "UPDATE widgets SET title = ?, settings = ?, x = ?, y = ?, w = ?, h = ? WHERE id = ?", w.title, JSON.stringify(w.settings), w.x, w.y, w.w, w.h, w.id);
  return c.json(w);
});

r.delete("/widgets/:id", async (c) => {
  const cur = await first(c.env.DB, "SELECT d.workspace_id FROM widgets w JOIN dashboards d ON d.id = w.dashboard_id WHERE w.id = ?", c.req.param("id"));
  if (!cur) notFound("Widget not found");
  await requireWorkspace(c.env, cur.workspace_id as string, c.get("user").id, "edit");
  await run(c.env.DB, "DELETE FROM widgets WHERE id = ?", c.req.param("id"));
  return c.json({ ok: true });
});

// ---- Docs ----
r.post("/docs", async (c) => {
  const body = z.object({ workspaceId: z.string(), title: z.string().max(300).default("Untitled doc"), folderId: z.string().nullable().optional(), itemId: z.string().nullable().optional(), content: z.string().max(1_000_000).default(""), icon: z.string().optional() }).parse(await c.req.json());
  await requireWorkspace(c.env, body.workspaceId, c.get("user").id, "edit");
  const id = newId("doc_");
  const t = now();
  await run(c.env.DB, "INSERT INTO docs (id, workspace_id, folder_id, item_id, title, icon, content, created_by, updated_by, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", id, body.workspaceId, body.folderId ?? null, body.itemId ?? null, body.title, body.icon ?? "📄", body.content, c.get("user").id, c.get("user").id, await nextPosition(c.env.DB, "docs", "workspace_id = ?", body.workspaceId), t, t);
  return c.json({ id });
});

async function loadDoc(c: { env: AppEnv["Bindings"]; get(k: "user"): { id: string } }, id: string, need: "view" | "edit" = "view") {
  const d = await first<Record<string, unknown> & { workspace_id: string }>(c.env.DB, "SELECT * FROM docs WHERE id = ?", id);
  if (!d) notFound("Doc not found");
  await requireWorkspace(c.env, d.workspace_id, c.get("user").id, need);
  return d;
}

r.get("/docs/:id", async (c) => {
  const d = await loadDoc(c, c.req.param("id"));
  const editor = d.updated_by ? await first(c.env.DB, "SELECT id, name, color FROM users WHERE id = ?", d.updated_by) : null;
  return c.json({ ...d, editor });
});

r.patch("/docs/:id", async (c) => {
  const d = await loadDoc(c, c.req.param("id"), "edit");
  const body = z.object({ title: z.string().max(300).optional(), content: z.string().max(1_000_000).optional(), icon: z.string().max(16).optional(), folderId: z.string().nullable().optional(), baseUpdatedAt: z.number().optional() }).parse(await c.req.json());
  const t = now();
  const title = body.title ?? (d.title as string);
  const content = body.content ?? (d.content as string);
  // edited offline, against a version that has changed since
  if (body.baseUpdatedAt !== undefined && (d.updated_at as number) > body.baseUpdatedAt && (title !== d.title || content !== d.content)) throw new Conflict("Someone else edited this doc", { title: d.title, content: d.content, updated_at: d.updated_at });
  await run(c.env.DB, "UPDATE docs SET title = ?, content = ?, icon = COALESCE(?, icon), folder_id = ?, updated_by = ?, updated_at = ? WHERE id = ?", title, content, body.icon ?? null, body.folderId === undefined ? d.folder_id : body.folderId, c.get("user").id, t, d.id);
  c.executionCtx.waitUntil(publish(c.env, `doc:${d.id}`, { t: "doc.update", id: d.id as string, title, content, by: c.get("user").id, updated_at: t }));
  return c.json({ ok: true, updated_at: t });
});

r.delete("/docs/:id", async (c) => {
  const d = await loadDoc(c, c.req.param("id"), "edit");
  await run(c.env.DB, "DELETE FROM docs WHERE id = ?", d.id);
  return c.json({ ok: true });
});

// ---- Goals / OKRs ----
/** A workspace's goals with their progress: measured, or the average of the goals below. */
async function goalsWithProgress(env: AppEnv["Bindings"], wsId: string) {
  const goals = (await all(env.DB, "SELECT * FROM goals WHERE workspace_id = ? ORDER BY created_at", wsId)).map(toGoal);
  for (const g of goals) {
    if (g.target.kind === "items" && g.target.boardId) {
      const cols = (await all(env.DB, "SELECT * FROM columns WHERE board_id = ?", g.target.boardId)).map(toColumn);
      const col = cols.find((x) => x.id === g.target.statusColumnId) ?? cols.find((x) => x.type === "status");
      const items = (await all(env.DB, "SELECT * FROM items WHERE board_id = ? AND parent_id IS NULL AND deleted_at IS NULL AND archived_at IS NULL", g.target.boardId)).map(toItem);
      g.progress = items.length && col ? (items.filter((i) => statusLabel(col, i.vals[col.id])?.done).length / items.length) * 100 : 0;
    } else if (g.target.kind === "boolean") g.progress = g.target.current ? 100 : 0;
    else {
      const start = g.target.start ?? 0, target = g.target.target ?? 100, cur = g.target.current ?? start;
      g.progress = target === start ? 0 : Math.max(0, Math.min(100, ((cur - start) / (target - start)) * 100));
    }
  }
  // lowest level first, so averages build on finished averages
  const seen = new Set<string>();
  const rollUp = (g: Goal): number => {
    if (seen.has(g.id)) return g.progress ?? 0;
    seen.add(g.id);
    const kids = goals.filter((k) => k.parent_id === g.id);
    if (kids.length) g.progress = kids.reduce((s, k) => s + rollUp(k), 0) / kids.length;
    return g.progress ?? 0;
  };
  goals.forEach(rollUp);
  return goals;
}

/** The parent must be in the same workspace and not below the goal itself; the owner must be a member. */
async function checkGoalLinks(env: AppEnv["Bindings"], userId: string, wsId: string, body: { parentId?: string | null; ownerId?: string | null; target?: Record<string, unknown> }, goalId?: string) {
  if (body.target?.boardId) await requireBoard(env, String(body.target.boardId), userId);
  if (body.ownerId && !(await workspaceRole(env, wsId, body.ownerId))) badRequest("The owner isn't in this workspace");
  let depth = 0;
  for (let id = body.parentId; id; ) {
    const p = await first<{ parent_id: string | null }>(env.DB, "SELECT parent_id FROM goals WHERE id = ? AND workspace_id = ?", id, wsId);
    if (!p) badRequest("The parent goal isn't in this workspace");
    if (id === goalId || ++depth > 50) badRequest("A goal can't sit under itself");
    id = p.parent_id;
  }
}

r.get("/workspaces/:id/goals", async (c) => {
  await requireWorkspace(c.env, c.req.param("id"), c.get("user").id);
  return c.json(await goalsWithProgress(c.env, c.req.param("id")));
});

r.get("/goals/:id", async (c) => {
  const g = await first<{ workspace_id: string }>(c.env.DB, "SELECT workspace_id FROM goals WHERE id = ?", c.req.param("id"));
  if (!g) notFound("Goal not found");
  await requireWorkspace(c.env, g.workspace_id, c.get("user").id);
  return c.json((await goalsWithProgress(c.env, g.workspace_id)).find((x) => x.id === c.req.param("id")));
});

const GoalBody = z.object({
  title: z.string().min(1).max(300),
  description: z.string().max(5000).nullable().optional(),
  parentId: z.string().nullable().optional(),
  ownerId: z.string().nullable().optional(),
  dueDate: z.string().nullable().optional(),
  target: z.record(z.string(), z.unknown()).default({ kind: "percent", start: 0, target: 100, current: 0 }),
  status: z.enum(["on_track", "at_risk", "off_track", "done"]).default("on_track"),
});

r.post("/workspaces/:id/goals", async (c) => {
  const wsId = c.req.param("id");
  await requireWorkspace(c.env, wsId, c.get("user").id, "edit");
  const body = GoalBody.parse(await c.req.json());
  await checkGoalLinks(c.env, c.get("user").id, wsId, body);
  const id = newId("goal_");
  const t = now();
  await run(c.env.DB, "INSERT INTO goals (id, workspace_id, parent_id, title, description, owner_id, due_date, target, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", id, wsId, body.parentId ?? null, body.title, body.description ?? null, body.ownerId ?? null, body.dueDate ?? null, JSON.stringify(body.target), body.status, t, t);
  return c.json({ id });
});

r.patch("/goals/:id", async (c) => {
  const g = await first(c.env.DB, "SELECT * FROM goals WHERE id = ?", c.req.param("id"));
  if (!g) notFound("Goal not found");
  await requireWorkspace(c.env, g.workspace_id as string, c.get("user").id, "edit");
  const raw = (await c.req.json()) as Record<string, unknown>;
  const body = sentOnly(GoalBody.partial().parse(raw), raw);
  const cur = toGoal(g);
  await checkGoalLinks(c.env, c.get("user").id, cur.workspace_id, { ...body, ownerId: body.ownerId === cur.owner_id ? null : body.ownerId }, cur.id);
  await run(
    c.env.DB,
    "UPDATE goals SET title = ?, description = ?, parent_id = ?, owner_id = ?, due_date = ?, target = ?, status = ?, updated_at = ? WHERE id = ?",
    body.title ?? cur.title,
    body.description === undefined ? cur.description ?? null : body.description,
    body.parentId === undefined ? cur.parent_id : body.parentId,
    body.ownerId === undefined ? cur.owner_id : body.ownerId,
    body.dueDate === undefined ? cur.due_date : body.dueDate,
    JSON.stringify(body.target ? { ...cur.target, ...body.target } : cur.target),
    body.status ?? cur.status,
    now(),
    cur.id,
  );
  return c.json({ ok: true });
});

r.delete("/goals/:id", async (c) => {
  const g = await first(c.env.DB, "SELECT workspace_id FROM goals WHERE id = ?", c.req.param("id"));
  if (!g) notFound("Goal not found");
  await requireWorkspace(c.env, g.workspace_id as string, c.get("user").id, "edit");
  await run(c.env.DB, "DELETE FROM goals WHERE id = ?", c.req.param("id"));
  return c.json({ ok: true });
});

export default r;
