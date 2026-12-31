// Background processing: Queue consumer, Cron triggers and the automation Workflow.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { AutomationParams, Env } from "./env";
import type { DomainEvent, Item } from "../shared/types";
import { all, first, now, parseJSON, run, toAutomation, toColumn, qs } from "./lib/db";
import { executeAction, finishRun, runAutomationsForEvent, runScheduledAutomations } from "./lib/automations";
import { embedMany, itemToText } from "./lib/ai";
import { notify } from "./lib/notify";
import { deliverPush } from "./lib/push";
import { calendarsTouched, queueSync, sweepCalendars, syncCalendars } from "./lib/calendar";
import { releaseHeld, sendDigests } from "./lib/digest";
import { newId, statusLabel } from "../shared/columns";
import type { Waiter } from "./lib/events";

// ---- Queue: domain events ---------------------------------------------------

export async function handleQueue(batch: MessageBatch<DomainEvent>, env: Env, ctx: ExecutionContext) {
  const toIndex = new Set<string>();
  const changed: DomainEvent[] = [];
  const synced = new Set<string>();
  for (const msg of batch.messages) {
    const e = msg.body;
    if (e.type === "board.index") {
      await indexBoard(env, e.boardId).catch((err) => console.warn("board indexing skipped", String(err)));
      msg.ack();
      continue;
    }
    if (e.type === "push.deliver") {
      await deliverPush(env, e.push!).then(() => msg.ack(), () => msg.retry({ delaySeconds: 60 }));
      continue;
    }
    if (e.type === "calendar.sync") {
      // several changes in one batch need one run
      if (!synced.has(e.userId!)) {
        synced.add(e.userId!);
        const more = await syncCalendars(env, e.userId!).catch((err) => console.error("calendar sync failed", String(err)));
        if (more) await queueSync(env, e.userId!, 20);
      }
      msg.ack();
      continue;
    }
    if (e.type === "webhook.deliver") {
      await sendWebhook(env, e).then(() => msg.ack(), () => msg.retry({ delaySeconds: 60 }));
      continue;
    }
    try {
      await runAutomationsForEvent(env, ctx, e);
      await assignmentNotifications(env, e);
      await deliverWebhooks(env, e);
      changed.push(e);
      if (e.itemId && e.type !== "item.deleted") toIndex.add(e.itemId);
      msg.ack();
    } catch (err) {
      console.error("event processing failed", e.type, err);
      msg.retry({ delaySeconds: 10 });
    }
  }
  await calendarsTouched(env, changed).then((people) => Promise.all(people.map((p) => queueSync(env, p, 3)))).catch((err) => console.warn("calendars wait for the next sweep", String(err)));
  if (toIndex.size) await indexItems(env, [...toIndex]).catch((err) => console.warn("vector indexing skipped", String(err)));
}

/** monday-style "X assigned you to Y" when someone is added to a People column. */
async function assignmentNotifications(env: Env, e: DomainEvent) {
  if (e.type !== "column.changed" || !e.itemId) return;
  const col = await first<{ type: string; title: string }>(env.DB, "SELECT type, title FROM columns WHERE id = ?", e.columnId);
  if (col?.type !== "people") return;
  const before = (e.oldValue as { ids?: string[] } | null)?.ids ?? [];
  const added = ((e.newValue as { ids?: string[] } | null)?.ids ?? []).filter((x) => !before.includes(x));
  if (!added.length) return;
  const [item, actor] = await Promise.all([
    first<{ name: string }>(env.DB, "SELECT name FROM items WHERE id = ?", e.itemId),
    e.userId ? first<{ name: string }>(env.DB, "SELECT name FROM users WHERE id = ?", e.userId) : Promise.resolve(null),
  ]);
  await notify(env, {
    userIds: added,
    actorId: e.userId ?? null,
    type: "assigned",
    workspaceId: e.workspaceId,
    boardId: e.boardId,
    itemId: e.itemId,
    text: `${actor?.name ?? "An automation"} assigned you to “${item?.name ?? "an item"}” (${col.title})`,
    email: true,
  });
}

/** Waits before each new try of a failed webhook delivery: 1 min, 5 min, 30 min, 2 h, 6 h. */
const WEBHOOK_RETRY_SECONDS = [60, 300, 1800, 7200, 21600];

/** Outbound webhooks for a board event. */
async function deliverWebhooks(env: Env, e: DomainEvent) {
  const hooks = await all<{ id: string; events: string }>(env.DB, "SELECT id, events FROM webhooks WHERE board_id = ? AND enabled = 1", e.boardId);
  const wanted = hooks.filter((h) => { const ev = parseJSON<string[]>(h.events, ["*"]); return ev.includes("*") || ev.includes(e.type); });
  if (!wanted.length) return;
  const item = e.itemId ? await first(env.DB, "SELECT id, name, group_id, vals, updated_at FROM items WHERE id = ?", e.itemId) : null;
  const body = JSON.stringify({ event: e, item: item ? { ...item, vals: parseJSON(item.vals, {}) } : null });
  await Promise.all(wanted.map((h) => sendWebhook(env, { ...e, type: "webhook.deliver", webhook: { id: h.id, delivery: newId("dlv_"), event: e.type, body, attempt: 1 } })));
}

/** One delivery, signed with HMAC-SHA256. A failure is queued again until the retries run out. */
async function sendWebhook(env: Env, msg: DomainEvent) {
  const d = msg.webhook!;
  const h = await first<{ url: string; secret: string }>(env.DB, "SELECT url, secret FROM webhooks WHERE id = ? AND enabled = 1", d.id);
  if (!h) return; // removed or switched off since
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(h.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(d.body)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  let status = 599; // no answer
  try {
    const res = await fetch(h.url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: { "Content-Type": "application/json", "User-Agent": "ProjectOS-Webhooks/1", "X-ProjectOS-Event": d.event, "X-ProjectOS-Delivery": d.delivery, "X-ProjectOS-Signature": `sha256=${sig}` },
      body: d.body,
    });
    status = res.status;
    await res.body?.cancel();
  } catch (err) {
    console.warn("webhook delivery failed", d.id, String(err));
  }
  await run(env.DB, "UPDATE webhooks SET last_status = ?, last_delivery_at = ? WHERE id = ?", status, now(), d.id);
  const delaySeconds = WEBHOOK_RETRY_SECONDS[d.attempt - 1];
  if ((status < 200 || status >= 300) && delaySeconds) await env.EVENTS.send({ ...msg, webhook: { ...d, attempt: d.attempt + 1 } }, { delaySeconds }).catch((err) => console.error("webhook retry not queued", String(err)));
}

/** Upsert item embeddings into Vectorize for semantic search and the AI assistant. */
async function indexBoard(env: Env, boardId: string) {
  const ids = (await all<{ id: string }>(env.DB, "SELECT id FROM items WHERE board_id = ? AND deleted_at IS NULL ORDER BY created_at LIMIT 2000", boardId)).map((r) => r.id);
  for (let i = 0; i < ids.length; i += 50) await indexItems(env, ids.slice(i, i + 50));
}

export async function indexItems(env: Env, itemIds: string[]) {
  if (!env.VECTORS || !env.AI) return;
  if (itemIds.length > 50) {
    for (let i = 0; i < itemIds.length; i += 50) await indexItems(env, itemIds.slice(i, i + 50));
    return;
  }
  const rows = await all(env.DB, `SELECT i.*, b.workspace_id, g.name AS group_name FROM items i JOIN boards b ON b.id = i.board_id JOIN groups_ g ON g.id = i.group_id WHERE i.id IN (${qs(itemIds.length)}) AND i.deleted_at IS NULL`, ...itemIds);
  if (!rows.length) return;
  const boardIds = [...new Set(rows.map((r) => r.board_id as string))];
  const columns = (await all(env.DB, `SELECT * FROM columns WHERE board_id IN (${qs(boardIds.length)})`, ...boardIds)).map(toColumn);
  const users = Object.fromEntries((await all<{ id: string; name: string }>(env.DB, "SELECT id, name FROM users")).map((u) => [u.id, { name: u.name }]));
  const items = rows.map((r) => ({ ...(r as unknown as Item), vals: parseJSON(r.vals, {}) }));
  const texts = items.map((it, i) => itemToText(it, columns.filter((c) => c.board_id === it.board_id), { users }, rows[i].group_name as string));
  const vectors = await embedMany(env, texts);
  await env.VECTORS.upsert(
    items.map((it, i) => ({
      id: it.id,
      values: vectors[i],
      metadata: { workspace_id: rows[i].workspace_id as string, board_id: it.board_id, name: it.name.slice(0, 200), archived: it.archived_at ? 1 : 0 },
    })),
  );
}

// ---- Cron ---------------------------------------------------------------------

export async function handleScheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
  const t = controller.scheduledTime;
  if (controller.cron === "0 7 * * *") {
    await dueDateReminders(env, t);
    await run(env.DB, "DELETE FROM notifications WHERE created_at < ? AND read_at IS NOT NULL", t - 90 * 86400000);
    await run(env.DB, "DELETE FROM automation_runs WHERE created_at < ?", t - 30 * 86400000);
    await purgeDeleted(env, t - 30 * 86400000);
    return;
  }
  // every 15 minutes; automations are set by the hour, so they run on its first tick
  const results = await Promise.allSettled([releaseHeld(env, t), sendDigests(env, t), sweepCalendars(env, t), new Date(t).getUTCMinutes() < 15 ? runScheduledAutomations(env, ctx, t) : undefined]);
  for (const r of results) if (r.status === "rejected") console.error("scheduled run failed", String(r.reason));
}

/** Daily: permanently remove items deleted more than 30 days ago (the Trash window), with their R2 files. */
async function purgeDeleted(env: Env, before: number) {
  const ids = (await all<{ id: string }>(env.DB, "SELECT id FROM items WHERE deleted_at IS NOT NULL AND deleted_at < ? LIMIT 500", before)).map((r) => r.id);
  if (!ids.length) return;
  const files = await all<{ id: string; r2_key: string }>(env.DB, `SELECT id, r2_key FROM files WHERE item_id IN (${qs(ids.length)})`, ...ids);
  if (files.length) await env.FILES.delete(files.map((f) => f.r2_key)).catch(() => undefined);
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM files WHERE item_id IN (${qs(ids.length)})`).bind(...ids),
    env.DB.prepare(`DELETE FROM updates WHERE item_id IN (${qs(ids.length)})`).bind(...ids),
    env.DB.prepare(`DELETE FROM items WHERE id IN (${qs(ids.length)})`).bind(...ids),
  ]);
  await env.VECTORS?.deleteByIds(ids).catch(() => undefined);
}

/** Daily: tell assignees about items due today that aren't done. */
async function dueDateReminders(env: Env, t: number) {
  const today = new Date(t).toISOString().slice(0, 10);
  const dateCols = (await all(env.DB, "SELECT c.* FROM columns c JOIN boards b ON b.id = c.board_id WHERE c.type = 'date' AND b.archived_at IS NULL")).map(toColumn);
  for (const col of dateCols) {
    const items = await all<{ id: string; name: string; board_id: string; vals: string }>(
      env.DB,
      `SELECT id, name, board_id, vals FROM items WHERE board_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND json_extract(vals, ?) = ?`,
      col.board_id,
      `$."${col.id}".date`,
      today,
    );
    if (!items.length) continue;
    const boardCols = (await all(env.DB, "SELECT * FROM columns WHERE board_id = ?", col.board_id)).map(toColumn);
    const ws = await first<{ workspace_id: string }>(env.DB, "SELECT workspace_id FROM boards WHERE id = ?", col.board_id);
    for (const it of items) {
      const vals = parseJSON<Record<string, unknown>>(it.vals, {});
      if (boardCols.some((c) => c.type === "status" && statusLabel(c, vals[c.id])?.done)) continue;
      const assignees = boardCols.filter((c) => c.type === "people").flatMap((c) => (vals[c.id] as { ids?: string[] } | undefined)?.ids ?? []);
      if (assignees.length)
        await notify(env, { userIds: assignees, type: "due", workspaceId: ws?.workspace_id, boardId: it.board_id, itemId: it.id, text: `⏰ “${it.name}” is due today (${col.title})`, email: true });
    }
  }
}

// ---- Workflow: durable automation runs ---------------------------------------

export class AutomationWorkflow extends WorkflowEntrypoint<Env, AutomationParams> {
  async run(event: Readonly<WorkflowEvent<AutomationParams>>, step: WorkflowStep) {
    const { automationId, itemId, runId } = event.payload;
    const ev = event.payload.event as DomainEvent | undefined;
    const raw = await step.do("load automation", async () => {
      await run(this.env.DB, "UPDATE automation_runs SET status = 'running' WHERE id = ?", runId);
      const row = await first<Record<string, string | number | null>>(this.env.DB, "SELECT * FROM automations WHERE id = ?", automationId);
      return row ? JSON.stringify(row) : null;
    });
    if (!raw) return { skipped: true };
    const a = toAutomation(JSON.parse(raw));
    const waiter: Waiter = { waitUntil: (p) => this.ctx.waitUntil(p) };
    try {
      for (let i = 0; i < a.actions.length; i++) {
        const action = a.actions[i];
        if (action.type === "wait") {
          const minutes = Math.max(1, Math.min(60 * 24 * 365, action.minutes ?? 60));
          await step.sleep(`wait ${i}`, `${minutes} minutes`);
          continue;
        }
        const stop = await step.do(`action ${i}: ${action.type}`, { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" }, timeout: "2 minutes" }, async () => {
          return executeAction(this.env, waiter, a, action, itemId ?? null, ev);
        });
        if (stop) break;
      }
      await step.do("finish", async () => finishRun(this.env, runId, a, itemId ?? null, "success"));
    } catch (err) {
      await step.do("record failure", async () => finishRun(this.env, runId, a, itemId ?? null, "failed", String(err)));
      throw err;
    }
    return { ok: true };
  }
}
