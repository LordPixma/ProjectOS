// Automation engine: trigger matching, condition checks and action execution.
// Simple runs execute inline in the Queue consumer; runs containing waits, AI, email or webhooks
// are handed to a Cloudflare Workflow so every step is durable and retried.
import type { Env } from "../env";
import type { Automation, AutomationAction, Column, DomainEvent, Item } from "../../shared/types";
import { matchRule, newId } from "../../shared/columns";
import { all, first, now, run, toAutomation, parseJSON, qs } from "./db";
import { archiveItem, boardColumns, createItem, duplicateItem, getItem, moveItem, setColumnValue, type Actor } from "./items";
import { notify, sendEmail } from "./notify";
import { fillTemplate } from "./ai";
import { publish } from "../realtime";
import type { Waiter } from "./events";

export const MAX_DEPTH = 3;
const DURABLE_ACTIONS = new Set(["wait", "ai_fill", "send_email", "webhook"]);

const label = (v: unknown) => (v as { label?: string } | null)?.label;
const ids = (v: unknown) => (v as { ids?: string[] } | null)?.ids ?? [];

export function triggerMatches(a: Automation, e: DomainEvent): boolean {
  const t = a.trigger;
  switch (t.type) {
    case "item_created":
      return e.type === "item.created" && !e.parentId && (!t.groupId || t.groupId === e.groupId);
    case "subitem_created":
      return e.type === "item.created" && !!e.parentId;
    case "form_submitted":
      return e.type === "form.submitted";
    case "update_created":
      return e.type === "update.created";
    case "item_moved_to_group":
      return e.type === "item.moved" && (!t.groupId || t.groupId === e.groupId);
    case "column_changed":
      return e.type === "column.changed" && (!t.columnId || t.columnId === e.columnId);
    case "status_changed":
      return (
        e.type === "column.changed" &&
        t.columnId === e.columnId &&
        (t.value === undefined || t.value === null || t.value === "" || label(e.newValue) === t.value) &&
        (!t.fromValue || label(e.oldValue) === t.fromValue)
      );
    case "person_assigned": {
      if (e.type !== "column.changed" || (t.columnId && t.columnId !== e.columnId)) return false;
      const added = ids(e.newValue).filter((x) => !ids(e.oldValue).includes(x));
      return added.length > 0 && (!t.value || added.includes(String(t.value)));
    }
    default:
      return false;
  }
}

export function conditionsPass(a: Automation, item: Item | null, columns: Column[]) {
  if (!a.conditions?.length || !item) return true;
  return a.conditions.every((c) => matchRule({ columnId: c.columnId, op: c.op, value: c.value }, item, columns));
}

/** Entry point from the queue consumer. */
export async function runAutomationsForEvent(env: Env, ctx: Waiter, e: DomainEvent) {
  if ((e.depth ?? 0) >= MAX_DEPTH) return;
  const autos = (await all(env.DB, "SELECT * FROM automations WHERE board_id = ? AND enabled = 1", e.boardId)).map(toAutomation).filter((a) => triggerMatches(a, e));
  if (!autos.length) return;
  const columns = await boardColumns(env, e.boardId);
  const item = e.itemId ? await getItem(env, e.itemId).catch(() => null) : null;
  for (const a of autos) {
    if (!conditionsPass(a, item, columns)) continue;
    await startRun(env, ctx, a, item?.id ?? null, e);
  }
}

export async function startRun(env: Env, ctx: Waiter, a: Automation, itemId: string | null, e?: DomainEvent) {
  const runId = newId("run_");
  await run(env.DB, "INSERT INTO automation_runs (id, automation_id, board_id, item_id, status, created_at) VALUES (?, ?, ?, ?, 'queued', ?)", runId, a.id, a.board_id, itemId, now());
  await run(env.DB, "UPDATE automations SET run_count = run_count + 1, last_run_at = ? WHERE id = ?", now(), a.id);
  const durable = a.actions.some((x) => DURABLE_ACTIONS.has(x.type));
  if (durable && env.AUTOMATION_WORKFLOW) {
    try {
      await env.AUTOMATION_WORKFLOW.create({ id: runId, params: { automationId: a.id, boardId: a.board_id, itemId, event: e, runId } });
      return runId;
    } catch (err) {
      console.warn("workflow unavailable, running inline", err);
    }
  }
  await executeRun(env, ctx, a, itemId, e, runId);
  return runId;
}

export async function finishRun(env: Env, runId: string, a: Automation, itemId: string | null, status: "success" | "failed" | "skipped", detail?: string) {
  await run(env.DB, "UPDATE automation_runs SET status = ?, detail = ?, finished_at = ? WHERE id = ?", status, detail?.slice(0, 2000) ?? null, now(), runId);
  await publish(env, `board:${a.board_id}`, { t: "automation.run", automation_id: a.id, status, item_id: itemId });
}

async function executeRun(env: Env, ctx: Waiter, a: Automation, itemId: string | null, e: DomainEvent | undefined, runId: string) {
  await run(env.DB, "UPDATE automation_runs SET status = 'running' WHERE id = ?", runId);
  try {
    for (const action of a.actions) {
      if (action.type === "wait") continue;
      const stop = await executeAction(env, ctx, a, action, itemId, e);
      if (stop) break;
    }
    await finishRun(env, runId, a, itemId, "success");
  } catch (err) {
    await finishRun(env, runId, a, itemId, "failed", String(err));
  }
}

/** Execute one action. Returns true to stop the chain (item deleted, etc.). */
export async function executeAction(env: Env, ctx: Waiter, a: Automation, action: AutomationAction, itemId: string | null, e?: DomainEvent): Promise<boolean> {
  const actor: Actor = { userId: null, depth: (e?.depth ?? 0) + 1 };
  const item = itemId ? await getItem(env, itemId).catch(() => null) : null;
  if (itemId && !item) return true;
  const columns = await boardColumns(env, a.board_id);
  const users = Object.fromEntries((await all<{ id: string; name: string }>(env.DB, "SELECT u.id, u.name FROM users u JOIN workspace_members wm ON wm.user_id = u.id JOIN boards b ON b.workspace_id = wm.workspace_id WHERE b.id = ?", a.board_id)).map((u) => [u.id, { name: u.name }]));
  const board = await first<{ name: string; workspace_id: string }>(env.DB, "SELECT name, workspace_id FROM boards WHERE id = ?", a.board_id);
  const tpl = (s: string | undefined, fallback = "") => (item ? fillTemplate(s ?? fallback, item, columns, { users }, { "board.name": board?.name ?? "" }) : (s ?? fallback).replace("{board.name}", board?.name ?? ""));
  const people = async () => {
    const out = new Set<string>(action.userIds ?? []);
    if (action.peopleColumnId && item) for (const u of ids(item.vals[action.peopleColumnId])) out.add(u);
    if (out.has("__creator__") && item?.created_by) out.add(item.created_by);
    out.delete("__creator__");
    return [...out];
  };
  const needItem = () => {
    if (!item) throw new Error(`Action ${action.type} needs an item`);
    return item;
  };

  switch (action.type) {
    case "set_status":
      await setColumnValue(env, ctx, actor, needItem().id, action.columnId!, action.value ? { label: action.value } : null);
      break;
    case "set_column":
      await setColumnValue(env, ctx, actor, needItem().id, action.columnId!, action.value);
      break;
    case "clear_column":
      await setColumnValue(env, ctx, actor, needItem().id, action.columnId!, null);
      break;
    case "set_date_today":
      await setColumnValue(env, ctx, actor, needItem().id, action.columnId!, { date: new Date().toISOString().slice(0, 10) });
      break;
    case "assign_person": {
      const it = needItem();
      const cur = ids(it.vals[action.columnId!]);
      const add = (action.userIds ?? []).map((u) => (u === "__creator__" ? it.created_by ?? "" : u)).filter(Boolean);
      await setColumnValue(env, ctx, actor, it.id, action.columnId!, [...new Set([...cur, ...add])]);
      break;
    }
    case "move_to_group":
      await moveItem(env, ctx, actor, needItem().id, action.groupId!);
      break;
    case "move_to_board":
      await moveItem(env, ctx, actor, needItem().id, action.groupId!, undefined, action.boardId);
      return true;
    case "create_item":
      await createItem(env, ctx, actor, { boardId: action.boardId ?? a.board_id, groupId: action.groupId, name: tpl(action.name, "New item") });
      break;
    case "create_subitem":
      await createItem(env, ctx, actor, { boardId: a.board_id, parentId: needItem().id, name: tpl(action.name, "Subitem") });
      break;
    case "duplicate_item":
      await duplicateItem(env, ctx, actor, needItem().id);
      break;
    case "archive_item":
      await archiveItem(env, ctx, actor, needItem().id, "archive");
      return true;
    case "delete_item":
      await archiveItem(env, ctx, actor, needItem().id, "delete");
      return true;
    case "notify":
      await notify(env, { userIds: await people(), actorId: null, type: "automation", workspaceId: board?.workspace_id, boardId: a.board_id, itemId, text: tpl(action.text, `Automation “${a.name}” ran on {item.name}`) });
      break;
    case "create_update": {
      const it = needItem();
      const author = a.created_by ?? (await first<{ owner_id: string }>(env.DB, "SELECT owner_id FROM boards WHERE id = ?", a.board_id))?.owner_id;
      if (!author) break;
      const id = newId("up_");
      await run(env.DB, "INSERT INTO updates (id, item_id, board_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)", id, it.id, a.board_id, author, `🤖 ${tpl(action.text, "")}`, now());
      const { loadUpdate } = await import("./db");
      const up = await loadUpdate(env.DB, id);
      if (up) await publish(env, `board:${a.board_id}`, { t: "update.upsert", update: up });
      break;
    }
    case "send_email": {
      const uids = await people();
      if (!uids.length) break;
      const emails = (await all<{ email: string }>(env.DB, `SELECT email FROM users WHERE id IN (${qs(uids.length)})`, ...uids)).map((u) => u.email);
      await sendEmail(env, emails, `${board?.name ?? "ProjectOS"}: ${item?.name ?? a.name}`, tpl(action.text, "Automation “{board.name}” ran on {item.name}"), item ? `/boards/${a.board_id}?item=${item.id}` : `/boards/${a.board_id}`);
      break;
    }
    case "webhook": {
      if (!action.url || !/^https:\/\//.test(action.url)) throw new Error("Webhook URL must be https");
      const res = await fetch(action.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": "ProjectOS-Automations/1.0" },
        body: JSON.stringify({ automation: { id: a.id, name: a.name }, board: { id: a.board_id, name: board?.name }, item, event: e ?? null }),
      });
      if (!res.ok) throw new Error(`Webhook responded ${res.status}`);
      break;
    }
    case "ai_fill": {
      const { aiFillValue } = await import("../routes/ai");
      await aiFillValue(env, ctx, actor, needItem(), columns, action.columnId!, action.prompt ?? "Fill this in", { users });
      break;
    }
  }
  return false;
}

// ---- Time-based triggers (Cron) --------------------------------------------

const todayUTC = (t = now()) => new Date(t).toISOString().slice(0, 10);

export async function runScheduledAutomations(env: Env, ctx: Waiter, at = now()) {
  const d = new Date(at);
  const hour = d.getUTCHours();
  const autos = (await all(env.DB, "SELECT a.* FROM automations a JOIN boards b ON b.id = a.board_id WHERE a.enabled = 1 AND b.archived_at IS NULL AND json_extract(a.trigger, '$.type') IN ('date_arrives', 'recurring')")).map(toAutomation);
  for (const a of autos) {
    const t = a.trigger;
    if ((t.hour ?? 8) !== hour) continue;
    if (t.type === "recurring") {
      const dow = d.getUTCDay();
      const ok =
        t.every === "day" ||
        (t.every === "weekday" && dow >= 1 && dow <= 5) ||
        (t.every === "week" && dow === (t.weekday ?? 1)) ||
        (t.every === "month" && d.getUTCDate() === (t.monthDay ?? 1));
      if (!ok) continue;
      const key = `rec:${a.id}:${todayUTC(at)}`;
      if (await env.KV.get(key)) continue;
      await env.KV.put(key, "1", { expirationTtl: 60 * 60 * 26 });
      await startRun(env, ctx, a, null);
    } else if (t.type === "date_arrives" && t.columnId) {
      const target = todayUTC(at - (t.offsetDays ?? 0) * 86400000);
      const columns = await boardColumns(env, a.board_id);
      const col = columns.find((c) => c.id === t.columnId);
      if (!col) continue;
      const path = col.type === "timeline" ? `$."${col.id}".to` : `$."${col.id}".date`;
      const items = await all<{ id: string; vals: string }>(env.DB, `SELECT id, vals FROM items WHERE board_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND json_extract(vals, ?) = ?`, a.board_id, path, target);
      for (const it of items) {
        const key = `date:${a.id}:${it.id}:${target}`;
        if (await env.KV.get(key)) continue;
        await env.KV.put(key, "1", { expirationTtl: 60 * 60 * 48 });
        const item = { ...(it as unknown as Item), vals: parseJSON(it.vals, {}) };
        if (conditionsPass(a, item, columns)) await startRun(env, ctx, a, it.id);
      }
    }
  }
}
