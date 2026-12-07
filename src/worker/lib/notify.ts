import type { Env } from "../env";
import type { Notification } from "../../shared/types";
import { newId } from "../../shared/columns";
import { all, now, parseJSON, qs } from "./db";
import { publish } from "../realtime";

export interface NotifyInput {
  userIds: string[];
  actorId?: string | null;
  type: string;
  text: string;
  workspaceId?: string | null;
  boardId?: string | null;
  itemId?: string | null;
  updateId?: string | null;
  email?: boolean; // also send an email (respecting user prefs)
}

export async function notify(env: Env, n: NotifyInput) {
  const targets = [...new Set(n.userIds)].filter((u) => u && u !== n.actorId);
  if (!targets.length) return [];
  const t = now();
  const rows: Notification[] = targets.map((uid) => ({
    id: newId("n_"),
    user_id: uid,
    actor_id: n.actorId ?? null,
    type: n.type,
    workspace_id: n.workspaceId ?? null,
    board_id: n.boardId ?? null,
    item_id: n.itemId ?? null,
    update_id: n.updateId ?? null,
    text: n.text,
    read_at: null,
    created_at: t,
  }));
  await env.DB.batch(
    rows.map((r) =>
      env.DB.prepare(
        "INSERT INTO notifications (id, user_id, actor_id, type, workspace_id, board_id, item_id, update_id, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(r.id, r.user_id, r.actor_id, r.type, r.workspace_id, r.board_id, r.item_id, r.update_id, r.text, r.created_at),
    ),
  );
  await Promise.all(rows.map((r) => publish(env, `user:${r.user_id}`, { t: "notification", notification: r })));
  if (n.email) await emailUsers(env, targets, `${env.APP_NAME}: ${n.text.slice(0, 80)}`, n.text, n.boardId && n.itemId ? `/boards/${n.boardId}?item=${n.itemId}` : "/inbox");
  return rows;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export async function sendEmail(env: Env, to: string | string[], subject: string, text: string, linkPath?: string) {
  if (!env.EMAIL_FROM || !env.EMAIL) return false;
  const url = linkPath && env.APP_URL ? env.APP_URL.replace(/\/$/, "") + linkPath : undefined;
  const html = `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:auto;padding:24px">
    <div style="font-weight:700;font-size:18px;color:#6161ff;margin-bottom:16px">${esc(env.APP_NAME)}</div>
    <div style="font-size:15px;line-height:1.5;color:#323338;white-space:pre-wrap">${esc(text)}</div>
    ${url ? `<p style="margin-top:24px"><a href="${esc(url)}" style="background:#0073ea;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Open in ${esc(env.APP_NAME)}</a></p>` : ""}
  </div>`;
  try {
    await env.EMAIL.send({ from: { name: env.APP_NAME, email: env.EMAIL_FROM }, to, subject, text: url ? `${text}\n\n${url}` : text, html });
    return true;
  } catch (e) {
    console.warn("email send failed", e);
    return false;
  }
}

async function emailUsers(env: Env, userIds: string[], subject: string, text: string, linkPath?: string) {
  if (!env.EMAIL_FROM) return;
  const users = await all<{ email: string; settings: string }>(env.DB, `SELECT email, settings FROM users WHERE id IN (${qs(userIds.length)})`, ...userIds);
  const to = users.filter((u) => parseJSON<{ emailNotifications?: boolean }>(u.settings, {}).emailNotifications !== false).map((u) => u.email);
  if (to.length) await sendEmail(env, to, subject, text, linkPath);
}

/** Extract @mentions: the editor encodes them as @[Name](user:ID). */
export function mentionedUserIds(body: string) {
  return [...body.matchAll(/@\[[^\]]+\]\(user:([A-Za-z0-9_]+)\)/g)].map((m) => m[1]);
}
