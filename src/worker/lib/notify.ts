import type { Env } from "../env";
import type { Notification } from "../../shared/types";
import { newId } from "../../shared/columns";
import { all, first, now, qs, toBoard } from "./db";
import { boardRole } from "./perms";
import { publish } from "../realtime";
import { queuePush } from "./push";
import { prefsOf } from "./prefs";
import { isQuiet } from "../../shared/prefs";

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
  let targets = [...new Set(n.userIds)].filter((u) => u && u !== n.actorId);
  if (n.boardId && targets.length) targets = await canOpen(env, n.boardId, targets);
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
  // devices and email wait for the end of a person's quiet hours; the inbox doesn't
  const people = (await all<{ id: string; email: string; settings: string }>(env.DB, `SELECT id, email, settings FROM users WHERE id IN (${qs(targets.length)})`, ...targets)).map((u) => ({ ...u, prefs: prefsOf(u.settings) }));
  const quiet = new Set(people.filter((u) => isQuiet(u.prefs, t)).map((u) => u.id));
  // the digest already lists what's due
  const wantsEmail = (u: (typeof people)[number]) => !!n.email && u.prefs.emailNotifications !== false && !(n.type === "due" && u.prefs.digest?.on);
  const held = n.type === "reaction" ? [] : rows.filter((r) => quiet.has(r.user_id));
  if (held.length) await env.DB.batch(held.map((r) => env.DB.prepare("INSERT INTO held_notifications (notification_id, user_id, email) VALUES (?, ?, ?)").bind(r.id, r.user_id, wantsEmail(people.find((u) => u.id === r.user_id)!) ? 1 : 0)));
  const awake = rows.filter((r) => !quiet.has(r.user_id));
  if (awake.length) await queuePush(env, awake).catch((err) => console.warn("push not queued", String(err)));
  const to = people.filter((u) => !quiet.has(u.id) && wantsEmail(u)).map((u) => u.email);
  if (to.length) await sendEmail(env, to, `${env.APP_NAME}: ${n.text.slice(0, 80)}`, n.text, n.boardId && n.itemId ? `/boards/${n.boardId}?item=${n.itemId}` : "/inbox");
  return rows;
}

/** Keeps a board's item names and comments from people who can't open it, such as guests named in a comment. */
async function canOpen(env: Env, boardId: string, userIds: string[]) {
  const row = await first(env.DB, "SELECT * FROM boards WHERE id = ?", boardId);
  if (!row) return [];
  const roles = await Promise.all(userIds.map((u) => boardRole(env, toBoard(row), u)));
  return userIds.filter((_, i) => roles[i]);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * Send a notification email through Cloudflare Email Service. Each recipient
 * gets their own message, so addresses are never shown to other recipients.
 * Returns true if at least one message was accepted. Pass settingsFooter: false
 * for mail to people without an account (invites).
 */
export async function sendEmail(env: Env, to: string | string[], subject: string, text: string, linkPath?: string, opts: { settingsFooter?: boolean; button?: string } = {}) {
  if (!env.EMAIL_FROM || !env.EMAIL) return false;
  const recipients = [...new Set((Array.isArray(to) ? to : [to]).map((a) => a.trim().toLowerCase()).filter(Boolean))];
  if (!recipients.length) return false;
  const base = env.APP_URL?.replace(/\/$/, "");
  const url = linkPath && base ? base + linkPath : undefined;
  const prefs = base && opts.settingsFooter !== false ? `${base}/account` : undefined;
  const subj = subject.replace(/\s+/g, " ").trim().slice(0, 150);
  const footer = prefs ? `You're getting this because of your ${env.APP_NAME} notification settings. Turn off emails: ${prefs}` : "";
  const html = `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:auto;padding:24px">
    <div style="font-weight:700;font-size:18px;color:#6161ff;margin-bottom:16px">${esc(env.APP_NAME)}</div>
    <div style="font-size:15px;line-height:1.5;color:#323338;white-space:pre-wrap">${esc(text)}</div>
    ${url ? `<p style="margin-top:24px"><a href="${esc(url)}" style="background:#0073ea;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">${esc(opts.button ?? `Open in ${env.APP_NAME}`)}</a></p>` : ""}
    ${prefs ? `<p style="margin-top:32px;font-size:12px;color:#676879">You're getting this because of your ${esc(env.APP_NAME)} notification settings. <a href="${esc(prefs)}" style="color:#676879">Turn off emails</a>.</p>` : ""}
  </div>`;
  const plain = [text, url, footer].filter(Boolean).join("\n\n");
  const results = await Promise.allSettled(
    recipients.map((rcpt) => env.EMAIL.send({ from: { name: env.APP_NAME, email: env.EMAIL_FROM }, to: rcpt, subject: subj, text: plain, html })),
  );
  for (const r of results) {
    if (r.status === "rejected") {
      const e = r.reason as { code?: string; message?: string };
      console.warn("email send failed", e?.code ?? "", e?.message ?? String(e));
    }
  }
  return results.some((r) => r.status === "fulfilled");
}

/** Extract @mentions: the editor encodes them as @[Name](user:ID). */
export function mentionedUserIds(body: string) {
  return [...body.matchAll(/@\[[^\]]+\]\(user:([A-Za-z0-9_]+)\)/g)].map((m) => m[1]);
}
