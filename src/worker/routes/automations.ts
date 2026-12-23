import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { all, badRequest, first, notFound, now, run, toAutomation, sentOnly } from "../lib/db";
import { requireBoard } from "../lib/perms";
import { newId } from "../../shared/columns";
import { startRun } from "../lib/automations";
import { randomToken } from "../lib/auth";

const r = new Hono<AppEnv>();

const AutoBody = z.object({
  name: z.string().min(1).max(300),
  enabled: z.boolean().default(true),
  trigger: z.object({ type: z.string() }).passthrough(),
  conditions: z.array(z.object({ columnId: z.string(), op: z.string(), value: z.unknown().optional() })).default([]),
  actions: z.array(z.object({ type: z.string() }).passthrough()).min(1).max(10),
});

r.get("/boards/:boardId/automations", async (c) => {
  await requireBoard(c.env, c.req.param("boardId"), c.get("user").id);
  return c.json((await all(c.env.DB, "SELECT * FROM automations WHERE board_id = ? ORDER BY created_at", c.req.param("boardId"))).map(toAutomation));
});

r.get("/boards/:boardId/automation-runs", async (c) => {
  await requireBoard(c.env, c.req.param("boardId"), c.get("user").id);
  return c.json(
    await all(
      c.env.DB,
      "SELECT r.*, a.name AS automation_name, i.name AS item_name FROM automation_runs r JOIN automations a ON a.id = r.automation_id LEFT JOIN items i ON i.id = r.item_id WHERE r.board_id = ? ORDER BY r.created_at DESC LIMIT 100",
      c.req.param("boardId"),
    ),
  );
});

r.post("/boards/:boardId/automations", async (c) => {
  const boardId = c.req.param("boardId");
  await requireBoard(c.env, boardId, c.get("user").id, "edit");
  const body = AutoBody.parse(await c.req.json());
  const id = newId("au_");
  await run(
    c.env.DB,
    "INSERT INTO automations (id, board_id, name, enabled, trigger, conditions, actions, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id, boardId, body.name, body.enabled ? 1 : 0, JSON.stringify(body.trigger), JSON.stringify(body.conditions), JSON.stringify(body.actions), c.get("user").id, now(),
  );
  return c.json(toAutomation((await first(c.env.DB, "SELECT * FROM automations WHERE id = ?", id))!));
});

r.patch("/automations/:id", async (c) => {
  const cur = await first(c.env.DB, "SELECT * FROM automations WHERE id = ?", c.req.param("id"));
  if (!cur) badRequest("No automation");
  await requireBoard(c.env, cur.board_id as string, c.get("user").id, "edit");
  const raw = (await c.req.json()) as Record<string, unknown>;
  const body = sentOnly(AutoBody.partial().parse(raw), raw);
  const a = toAutomation(cur);
  await run(
    c.env.DB,
    "UPDATE automations SET name = ?, enabled = ?, trigger = ?, conditions = ?, actions = ? WHERE id = ?",
    body.name ?? a.name,
    body.enabled === undefined ? a.enabled : body.enabled ? 1 : 0,
    JSON.stringify(body.trigger ?? a.trigger),
    JSON.stringify(body.conditions ?? a.conditions),
    JSON.stringify(body.actions ?? a.actions),
    a.id,
  );
  return c.json(toAutomation((await first(c.env.DB, "SELECT * FROM automations WHERE id = ?", a.id))!));
});

r.delete("/automations/:id", async (c) => {
  const cur = await first(c.env.DB, "SELECT board_id FROM automations WHERE id = ?", c.req.param("id"));
  if (!cur) badRequest("No automation");
  await requireBoard(c.env, cur.board_id as string, c.get("user").id, "edit");
  await run(c.env.DB, "DELETE FROM automations WHERE id = ?", c.req.param("id"));
  return c.json({ ok: true });
});

/** Run an automation now (optionally against an item) — great for testing recipes. */
r.post("/automations/:id/run", async (c) => {
  const cur = await first(c.env.DB, "SELECT * FROM automations WHERE id = ?", c.req.param("id"));
  if (!cur) badRequest("No automation");
  await requireBoard(c.env, cur.board_id as string, c.get("user").id, "edit");
  const { itemId } = z.object({ itemId: z.string().nullable().optional() }).parse(await c.req.json().catch(() => ({})));
  const runId = await startRun(c.env, c.executionCtx, toAutomation(cur), itemId ?? null);
  return c.json({ runId });
});

// ---- Outbound webhooks (integrations) ----
export const WEBHOOK_EVENTS = ["item.created", "item.updated", "column.changed", "item.moved", "item.deleted", "update.created", "form.submitted"] as const;
const WebhookEvents = z.array(z.enum(["*", ...WEBHOOK_EVENTS])).min(1).max(10);

r.get("/boards/:boardId/webhooks", async (c) => {
  await requireBoard(c.env, c.req.param("boardId"), c.get("user").id, "owner");
  return c.json(await all(c.env.DB, "SELECT id, url, events, enabled, created_at, last_status, last_delivery_at FROM webhooks WHERE board_id = ?", c.req.param("boardId")));
});

r.post("/boards/:boardId/webhooks", async (c) => {
  const boardId = c.req.param("boardId");
  await requireBoard(c.env, boardId, c.get("user").id, "owner");
  const body = z.object({ url: z.string().url().startsWith("https://"), events: WebhookEvents.default(["*"]) }).parse(await c.req.json());
  const id = newId("wh_");
  const secret = randomToken(24);
  await run(c.env.DB, "INSERT INTO webhooks (id, board_id, url, events, secret, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id, boardId, body.url, JSON.stringify(body.events), secret, c.get("user").id, now());
  return c.json({ id, secret });
});

async function requireWebhook(c: Context<AppEnv>) {
  const w = await first<{ id: string; board_id: string; url: string; events: string; enabled: number }>(c.env.DB, "SELECT id, board_id, url, events, enabled FROM webhooks WHERE id = ?", c.req.param("id"));
  if (!w) notFound("Webhook not found");
  const board = await requireBoard(c.env, w.board_id, c.get("user").id, "owner");
  return { w, board };
}

r.patch("/webhooks/:id", async (c) => {
  const { w } = await requireWebhook(c);
  const body = z.object({ url: z.string().url().startsWith("https://").optional(), events: WebhookEvents.optional(), enabled: z.boolean().optional() }).parse(await c.req.json());
  await run(c.env.DB, "UPDATE webhooks SET url = ?, events = ?, enabled = ? WHERE id = ?", body.url ?? w.url, body.events ? JSON.stringify(body.events) : w.events, body.enabled === undefined ? w.enabled : body.enabled ? 1 : 0, w.id);
  return c.json(await first(c.env.DB, "SELECT id, board_id, url, events, enabled, created_at, last_status, last_delivery_at FROM webhooks WHERE id = ?", w.id));
});

/** Sends a sample "ping" so the receiving end can be checked. */
r.post("/webhooks/:id/test", async (c) => {
  const { w, board } = await requireWebhook(c);
  const t = now();
  const body = JSON.stringify({ event: { type: "ping", workspaceId: board.workspace_id, boardId: board.id, userId: c.get("user").id, at: t }, item: null });
  await c.env.EVENTS.send({ type: "webhook.deliver", workspaceId: board.workspace_id, boardId: board.id, at: t, webhook: { id: w.id, delivery: newId("dlv_"), event: "ping", body, attempt: 1 } });
  return c.json({ ok: true });
});

r.delete("/webhooks/:id", async (c) => {
  const w = await first<{ board_id: string }>(c.env.DB, "SELECT board_id FROM webhooks WHERE id = ?", c.req.param("id"));
  if (!w) notFound("Webhook not found");
  await requireBoard(c.env, w.board_id, c.get("user").id, "owner");
  await run(c.env.DB, "DELETE FROM webhooks WHERE id = ?", c.req.param("id"));
  return c.json({ ok: true });
});

export default r;
