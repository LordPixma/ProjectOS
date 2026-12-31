// Runs every 15 minutes: sends what was kept back during quiet hours, and the daily digests that are due.
import type { Env } from "../env";
import { statusLabel } from "../../shared/columns";
import { DIGEST_DEFAULT, isQuiet, localClock, minutesOf } from "../../shared/prefs";
import { all, first, run } from "./db";
import { assignedTo } from "./my-work";
import { sendEmail } from "./notify";
import { prefsOf } from "./prefs";
import { queueSummaryPush } from "./push";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (lines: string[], max: number) => [...lines.slice(0, max), ...(lines.length > max ? [`…and ${lines.length - max} more`] : [])];

/** One push and one email per person whose quiet hours have ended, about what they still haven't read. */
export async function releaseHeld(env: Env, t: number) {
  const people = await all<{ id: string; email: string; settings: string }>(env.DB, "SELECT id, email, settings FROM users WHERE id IN (SELECT DISTINCT user_id FROM held_notifications)");
  for (const u of people) {
    const prefs = prefsOf(u.settings);
    if (isQuiet(prefs, t)) continue;
    // taking the rows out first means nobody is told twice
    const held = await all<{ notification_id: string; email: number }>(env.DB, "DELETE FROM held_notifications WHERE user_id = ? RETURNING notification_id, email", u.id);
    const ids = new Map(held.map((h) => [h.notification_id, h.email]));
    const unread = (await all<{ id: string; type: string; text: string; board_id: string | null; item_id: string | null; created_at: number }>(env.DB, "SELECT id, type, text, board_id, item_id, created_at FROM notifications WHERE user_id = ? AND read_at IS NULL ORDER BY created_at DESC LIMIT 500", u.id)).filter((n) => ids.has(n.id));
    if (!unread.length) continue;
    await queueSummaryPush(env, u.id, unread, t).catch((err) => console.warn("push not queued", String(err)));
    const mail = unread.filter((n) => ids.get(n.id));
    if (!mail.length || prefs.emailNotifications === false) continue;
    if (mail.length === 1) await sendEmail(env, u.email, `${env.APP_NAME}: ${mail[0].text.slice(0, 80)}`, mail[0].text, mail[0].board_id && mail[0].item_id ? `/boards/${mail[0].board_id}?item=${mail[0].item_id}` : "/inbox");
    else await sendEmail(env, u.email, `${env.APP_NAME}: ${mail.length} notifications from your quiet hours`, list(mail.map((n) => `• ${n.text}`), 25).join("\n"), "/inbox", { button: "Open your inbox" });
  }
}

/** What's overdue and due for one person, or null when there's nothing to say. */
export async function digestFor(env: Env, uid: string, today: string) {
  const { items, columns } = await assignedTo(env, uid);
  const open = items.flatMap((i) => {
    const cols = columns.filter((c) => c.board_id === i.board_id);
    if (cols.some((c) => c.type === "status" && statusLabel(c, i.vals[c.id])?.done)) return [];
    const due = cols.flatMap((c) => {
      const v = i.vals[c.id] as { date?: string; to?: string } | undefined;
      return c.type === "date" && v?.date ? [v.date] : c.type === "timeline" && v?.to ? [v.to] : [];
    }).sort()[0];
    return due ? [{ due, line: `${i.name} (${i.board_name})` }] : [];
  }).sort((a, b) => a.due.localeCompare(b.due));
  const at = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const week = new Date(Date.parse(`${today}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
  const overdue = open.filter((i) => i.due < today), now = open.filter((i) => i.due === today), soon = open.filter((i) => i.due > today && i.due <= week);
  const unread = (await first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL", uid))?.n ?? 0;
  if (!overdue.length && !now.length && !soon.length && !unread) return null;
  const section = (title: string, rows: typeof open, dated: boolean) => (rows.length ? [`${title} (${rows.length})\n${list(rows.map((i) => `• ${i.line}${dated ? `, ${at(i.due)}` : ""}`), 15).join("\n")}`] : []);
  return {
    subject: [now.length && `${now.length} due today`, overdue.length && `${overdue.length} overdue`, !now.length && !overdue.length && soon.length && `${soon.length} due this week`].filter(Boolean).join(", ") || plural(unread, "unread notification"),
    text: [...section("Due today", now, false), ...section("Overdue", overdue, true), ...section("In the next 7 days", soon, true), ...(unread ? [`${plural(unread, "unread notification")} in your inbox.`] : [])].join("\n\n"),
  };
}

export async function sendDigests(env: Env, t: number) {
  if (!env.EMAIL_FROM) return;
  const people = await all<{ id: string; email: string; settings: string }>(env.DB, "SELECT id, email, settings FROM users WHERE json_extract(settings, '$.digest.on') = 1");
  for (const u of people) {
    const prefs = prefsOf(u.settings);
    const digest = prefs.digest ?? DIGEST_DEFAULT;
    const { day, minutes, weekend } = localClock(t, prefs.timezone);
    const late = minutes - minutesOf(digest.at);
    if (!digest.on || late < 0 || late >= 120 || (weekend && !digest.weekends)) continue; // up to two hours late if a run was missed
    if (!(await run(env.DB, "INSERT INTO digests (user_id, day) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET day = excluded.day WHERE day <> excluded.day", u.id, day)).meta.changes) continue;
    try {
      const d = await digestFor(env, u.id, day);
      if (d) await sendEmail(env, u.email, `Your day: ${d.subject}`, d.text, "/my-work", { button: "Open My work" });
    } catch (err) {
      console.error("digest failed", u.id, String(err));
    }
  }
}
