// Unauthenticated endpoints: public forms (WorkForms) and read-only shared boards.
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { first, notFound, toBoard, toColumn, toView, all, badRequest } from "../lib/db";
import { verifyTurnstile } from "../lib/auth";
import { createItem } from "../lib/items";
import { emit, track } from "../lib/events";
import { dueDates, toIcs } from "../lib/calendar";
import { loadBundle } from "./boards";
import { HTTPException } from "hono/http-exception";
import type { FormSettings } from "../../shared/types";

const r = new Hono<AppEnv>();

async function loadForm(env: AppEnv["Bindings"], token: string) {
  const v = await first(env.DB, "SELECT * FROM views WHERE public_token = ? AND type = 'form'", token);
  if (!v) notFound("Form not found");
  const view = toView(v);
  const form = view.settings.form as FormSettings | undefined;
  if (!form || form.isPublic === false) notFound("This form is closed");
  const board = toBoard((await first(env.DB, "SELECT * FROM boards WHERE id = ?", view.board_id))!);
  if (board.archived_at) notFound("This form is closed");
  const columns = (await all(env.DB, "SELECT * FROM columns WHERE board_id = ?", board.id)).map(toColumn);
  return { view, form, board, columns };
}

r.get("/forms/:token", async (c) => {
  const { form, board, columns } = await loadForm(c.env, c.req.param("token"));
  const fields = form.fields
    .map((f) => {
      const col = columns.find((x) => x.id === f.columnId);
      if (!col) return null;
      // never leak more than the field needs
      return { ...f, label: f.label || col.title, type: col.type, settings: { labels: col.settings.labels, options: col.settings.options, max: col.settings.max, unit: col.settings.unit } };
    })
    .filter(Boolean);
  return c.json({ title: form.title || board.name, description: form.description ?? "", submitText: form.submitText ?? "Submit", fields, turnstileSiteKey: c.env.TURNSTILE_SITE_KEY || null, boardName: board.name });
});

r.post("/forms/:token", async (c) => {
  const ip = c.req.header("CF-Connecting-IP") ?? "local";
  const { success } = await c.env.AUTH_LIMITER.limit({ key: `form:${ip}` }).catch(() => ({ success: true }));
  if (!success) throw new HTTPException(429, { message: "Too many submissions — please wait a minute" });
  const { form, board, columns, view } = await loadForm(c.env, c.req.param("token"));
  const body = (await c.req.json()) as { name?: string; values?: Record<string, unknown>; turnstileToken?: string };
  if (!(await verifyTurnstile(c.env, body.turnstileToken, ip, "form"))) badRequest("Bot check failed");
  const vals: Record<string, unknown> = {};
  for (const f of form.fields) {
    const v = body.values?.[f.columnId];
    const empty = v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
    if (f.required && empty) badRequest(`“${f.label || columns.find((x) => x.id === f.columnId)?.title}” is required`);
    if (!empty && columns.some((x) => x.id === f.columnId && !["people", "files", "formula", "progress", "mirror", "board_relation", "dependency"].includes(x.type))) vals[f.columnId] = v;
  }
  const name = String(body.name ?? "").trim() || `Submission ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
  const item = await createItem(c.env, c.executionCtx, { userId: null }, { boardId: board.id, groupId: form.groupId, name, vals, top: true });
  emit(c.env, c.executionCtx, { type: "form.submitted", workspaceId: board.workspace_id, boardId: board.id, itemId: item.id, userId: null });
  track(c.env, "form.submitted", [board.workspace_id, view.id]);
  return c.json({ ok: true, message: form.successMessage ?? "Thanks! Your response has been recorded." });
});

r.get("/boards/:token", async (c) => {
  const b = await first(c.env.DB, "SELECT * FROM boards WHERE share_token = ? AND archived_at IS NULL", c.req.param("token"));
  if (!b) notFound("This link is no longer active");
  const board = toBoard(b);
  const bundle = await loadBundle(c.env, board, null);
  // strip private bits
  return c.json({
    ...bundle,
    board: { ...bundle.board, share_token: undefined, settings: {} },
    members: bundle.members.map((m) => ({ id: m.id, name: m.name, color: m.color, email: "", role: "viewer" })),
    views: bundle.views.filter((v) => v.type !== "form"),
  });
});

/** Someone's due dates, for a calendar app subscribed to their private address. */
r.get("/calendar/:file", async (c) => {
  const token = c.req.param("file").replace(/\.ics$/, "");
  const { success } = await c.env.API_LIMITER.limit({ key: `ics:${token}` }).catch(() => ({ success: true }));
  if (!success) throw new HTTPException(429, { message: "Too many requests" });
  const feed = await first<{ user_id: string }>(c.env.DB, "SELECT user_id FROM calendar_feeds WHERE token = ?", token);
  if (!feed) notFound("This calendar address is no longer active");
  return c.body(toIcs(c.env.APP_NAME, await dueDates(c.env, feed.user_id)), 200, { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'inline; filename="due-dates.ics"' });
});

export default r;
