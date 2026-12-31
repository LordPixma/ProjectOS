// Due dates in people's own calendars: a private iCalendar address, and copies kept in Google or Outlook.
// Both show the items assigned to a person, one event per Date or Timeline value. Changes only go one way.
import type { Env } from "../env";
import type { DomainEvent } from "../../shared/types";
import { newId, statusLabel } from "../../shared/columns";
import { addDays, wallToUtc } from "../../shared/prefs";
import { all, first, now, parseJSON, qs, run } from "./db";
import { sha256 } from "./auth";
import { assignedTo } from "./my-work";
import { prefsOf } from "./prefs";
import { PROVIDERS, CalendarError, open, seal, type ProviderId } from "./calendar-providers";

export interface Due {
  /** item:column */
  key: string;
  title: string;
  about: string;
  url: string;
  /** YYYY-MM-DD; end is the last day, included */
  start: string;
  end: string;
  /** a moment, when the date has a time */
  at?: number;
  updated: number;
}

export async function dueDates(env: Env, uid: string): Promise<Due[]> {
  const [{ items, columns }, user] = await Promise.all([assignedTo(env, uid), first<{ settings: string }>(env.DB, "SELECT settings FROM users WHERE id = ?", uid)]);
  const { timezone } = prefsOf(user?.settings ?? "{}");
  const base = env.APP_URL?.replace(/\/$/, "") ?? "";
  return items.flatMap((i) => {
    const cols = columns.filter((c) => c.board_id === i.board_id);
    const dates = cols.filter((c) => c.type === "date" || c.type === "timeline");
    const done = cols.some((c) => c.type === "status" && statusLabel(c, i.vals[c.id])?.done);
    return dates.flatMap((c): Due[] => {
      const v = i.vals[c.id] as { date?: string; time?: string; from?: string; to?: string } | undefined;
      const start = v?.date ?? v?.from ?? v?.to, end = v?.date ?? v?.to ?? v?.from;
      if (!start || !end || !/^\d{4}-\d\d-\d\d$/.test(start) || !/^\d{4}-\d\d-\d\d$/.test(end) || end < start) return [];
      const at = v?.date && v.time && /^\d\d:\d\d/.test(v.time) ? wallToUtc(v.date, v.time.slice(0, 5), timezone) : undefined;
      // the column only needs naming where it tells two dates apart
      const title = `${done ? "✓ " : ""}${i.name}${dates.length > 1 ? ` (${c.title})` : ""}`.slice(0, 500);
      return [{ key: `${i.id}:${c.id}`, title, about: `${i.board_name} › ${i.group_name}`, url: `${base}/boards/${i.board_id}?item=${i.id}`, start, end, at, updated: i.updated_at }];
    });
  });
}

// ---- iCalendar address ------------------------------------------------------

const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n|\r/g, "\\n");
const icsTime = (t: number) => new Date(t).toISOString().replace(/[-:]|\.\d+/g, "");

/** Lines longer than 75 bytes continue on the next one, without splitting a character. */
function fold(line: string) {
  const out: string[] = [];
  let part = "", size = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (size + n > 73) {
      out.push(part);
      part = "", size = 0;
    }
    part += ch;
    size += n;
  }
  return [...out, part].join("\r\n ");
}

export function toIcs(name: string, dues: Due[]) {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", `PRODID:-//${icsText(name)}//Due dates//EN`, "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${icsText(name)}`, "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H"];
  for (const d of dues) {
    lines.push("BEGIN:VEVENT", `UID:${d.key.replace(":", "-")}@projectos`, `DTSTAMP:${icsTime(d.updated)}`, `LAST-MODIFIED:${icsTime(d.updated)}`);
    if (d.at) lines.push(`DTSTART:${icsTime(d.at)}`, `DTEND:${icsTime(d.at + 30 * 60_000)}`);
    else lines.push(`DTSTART;VALUE=DATE:${d.start.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${addDays(d.end, 1).replace(/-/g, "")}`);
    lines.push(`SUMMARY:${icsText(d.title)}`, `DESCRIPTION:${icsText(`${d.about}\n${d.url}`)}`, `URL:${d.url}`, "TRANSP:TRANSPARENT", "END:VEVENT");
  }
  return `${[...lines, "END:VCALENDAR"].map(fold).join("\r\n")}\r\n`;
}

// ---- Google and Outlook -----------------------------------------------------

interface Connection { id: string; user_id: string; provider: ProviderId; refresh_token: string; calendar_id: string | null }

const LEASE = 4 * 60_000;
/** Changes sent per run; the rest follows in the next one, a few seconds later. */
const MAX_CHANGES = 150;

/** Brings one person's connected calendars up to date. True when there is more to send. */
export async function syncCalendars(env: Env, uid: string): Promise<boolean> {
  const conns = await all<Connection>(env.DB, "SELECT id, user_id, provider, refresh_token, calendar_id FROM calendar_connections WHERE user_id = ? AND error IS NULL", uid);
  let more = false;
  for (const conn of conns) {
    // one run at a time: a change that arrives during a run marks the connection, and the run goes round again
    const t = now();
    const got = await run(env.DB, "UPDATE calendar_connections SET locked_until = ?, dirty = 0 WHERE id = ? AND locked_until < ?", t + LEASE, conn.id, t);
    if (!got.meta.changes) {
      await run(env.DB, "UPDATE calendar_connections SET dirty = 1 WHERE id = ?", conn.id);
      continue;
    }
    let error: string | null = null, left = false, failed = false;
    try {
      left = await syncOne(env, conn);
    } catch (err) {
      if (err instanceof CalendarError && err.reconnect) error = err.message;
      else {
        failed = true; // the next sweep tries again, not this loop
        console.warn("calendar sync will retry", conn.provider, String(err));
      }
    }
    const end = await first<{ dirty: number }>(env.DB, "UPDATE calendar_connections SET locked_until = 0, error = ?, synced_at = ?, dirty = MAX(dirty, ?) WHERE id = ? RETURNING dirty", error, now(), left || failed ? 1 : 0, conn.id);
    if (end?.dirty && !error && !failed) more = true;
  }
  return more;
}

async function syncOne(env: Env, conn: Connection): Promise<boolean> {
  const p = PROVIDERS[conn.provider];
  const dues = await dueDates(env, conn.user_id);
  const have = new Map((await all<{ key: string; event_id: string; hash: string }>(env.DB, "SELECT key, event_id, hash FROM calendar_events WHERE connection_id = ?", conn.id)).map((e) => [e.key, e]));
  const recent = addDays(new Date().toISOString().slice(0, 10), -30);
  const changes: { due: Due; hash: string; eventId?: string }[] = [];
  const wanted = new Set<string>();
  for (const due of dues) {
    wanted.add(due.key);
    const { updated: _, ...shown } = due;
    const hash = await sha256(JSON.stringify(shown));
    const old = have.get(due.key);
    if (old ? old.hash !== hash : due.end >= recent) changes.push({ due, hash, eventId: old?.event_id });
  }
  const gone = [...have.values()].filter((e) => !wanted.has(e.key));
  if (!changes.length && !gone.length && conn.calendar_id) return false;

  const refresh = await open(env, conn.provider, conn.refresh_token);
  const token = await p.refresh(env, refresh);
  if (token.refresh_token && token.refresh_token !== refresh) await run(env.DB, "UPDATE calendar_connections SET refresh_token = ? WHERE id = ?", await seal(env, conn.provider, token.refresh_token), conn.id);
  let cal = conn.calendar_id;
  if (!cal) {
    cal = await p.createCalendar(token.access_token, env.APP_NAME);
    await run(env.DB, "UPDATE calendar_connections SET calendar_id = ? WHERE id = ?", cal, conn.id);
  } else if (!(await p.hasCalendar(token.access_token, cal))) {
    throw new CalendarError(`The ${env.APP_NAME} calendar was deleted there. Connect again to create a new one.`, true);
  }
  let budget = MAX_CHANGES;
  for (const e of gone) {
    if (budget-- <= 0) return true;
    await p.remove(token.access_token, cal, e.event_id);
    await run(env.DB, "DELETE FROM calendar_events WHERE connection_id = ? AND key = ?", conn.id, e.key);
  }
  for (const { due, hash, eventId } of changes) {
    if (budget-- <= 0) return true;
    let id: string;
    try {
      // an event the person deleted in their calendar stays deleted
      id = eventId ? (await p.update(token.access_token, cal, eventId, due), eventId) : await p.create(token.access_token, cal, await sha256(`${cal}|${due.key}`), due);
    } catch (err) {
      // one event they won't take mustn't hold up the rest
      if (!(err instanceof CalendarError) || err.status !== 400) throw err;
      console.warn("calendar event refused", conn.provider, due.key, err.message);
      continue;
    }
    await run(env.DB, "INSERT INTO calendar_events (connection_id, key, event_id, hash) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET event_id = excluded.event_id, hash = excluded.hash", conn.id, due.key, id, hash);
  }
  return false;
}

export const queueSync = (env: Env, uid: string, delaySeconds = 0) => env.EVENTS.send({ type: "calendar.sync", workspaceId: "", boardId: "", userId: uid, at: now() }, { delaySeconds });

/** The people whose calendars a batch of board events may change. */
export async function calendarsTouched(env: Env, events: DomainEvent[]) {
  const relevant = events.filter((e) => e.itemId && e.type !== "update.created");
  if (!relevant.length || !(await first(env.DB, "SELECT 1 AS x FROM calendar_connections LIMIT 1"))) return [];
  const people = new Set<string>();
  const ids = [...new Set(relevant.map((e) => e.itemId!))];
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const rows = await all<{ vals: string }>(env.DB, `SELECT vals FROM items WHERE id IN (${qs(chunk.length)})`, ...chunk);
    for (const v of [...rows.flatMap((r) => Object.values(parseJSON<Record<string, unknown>>(r.vals, {}))), ...relevant.map((e) => e.oldValue)]) {
      const who = (v as { ids?: unknown } | null)?.ids;
      if (Array.isArray(who)) for (const id of who) if (typeof id === "string") people.add(id);
    }
  }
  const list = [...people];
  const out: string[] = [];
  for (let i = 0; i < list.length; i += 80) {
    const chunk = list.slice(i, i + 80);
    out.push(...(await all<{ user_id: string }>(env.DB, `SELECT DISTINCT user_id FROM calendar_connections WHERE error IS NULL AND user_id IN (${qs(chunk.length)})`, ...chunk)).map((r) => r.user_id));
  }
  return [...new Set(out)];
}

/** Every 15 minutes: unfinished runs, and once an hour everyone, for changes no event tells about (access, names). */
export async function sweepCalendars(env: Env, t: number) {
  const due = await all<{ user_id: string }>(env.DB, "SELECT DISTINCT user_id FROM calendar_connections WHERE error IS NULL AND (dirty = 1 OR synced_at IS NULL OR synced_at < ?)", t - 55 * 60_000);
  for (const { user_id } of due) await queueSync(env, user_id);
}

export async function saveConnection(env: Env, uid: string, provider: ProviderId, email: string, refreshToken: string) {
  const old = await first<{ id: string; email: string; calendar_id: string | null; error: string | null }>(env.DB, "SELECT id, email, calendar_id, error FROM calendar_connections WHERE user_id = ? AND provider = ?", uid, provider);
  const sealed = await seal(env, provider, refreshToken);
  // the same account again keeps its calendar, unless that calendar is gone
  if (old && old.email === email && !old.error?.includes("deleted")) return void (await run(env.DB, "UPDATE calendar_connections SET refresh_token = ?, error = NULL, dirty = 1, locked_until = 0 WHERE id = ?", sealed, old.id));
  if (old) await run(env.DB, "DELETE FROM calendar_connections WHERE id = ?", old.id);
  await run(env.DB, "INSERT INTO calendar_connections (id, user_id, provider, email, refresh_token, created_at) VALUES (?, ?, ?, ?, ?, ?)", newId("cal"), uid, provider, email, sealed, now());
}

/** Removes the copies as well: the calendar is one this app created. */
export async function disconnect(env: Env, uid: string, provider: ProviderId) {
  const conn = await first<Connection>(env.DB, "DELETE FROM calendar_connections WHERE user_id = ? AND provider = ? RETURNING id, user_id, provider, refresh_token, calendar_id", uid, provider);
  if (!conn) return true;
  const p = PROVIDERS[provider];
  try {
    const refresh = await open(env, provider, conn.refresh_token);
    const { access_token } = await p.refresh(env, refresh);
    if (conn.calendar_id) await p.removeCalendar(access_token, conn.calendar_id);
    await p.revoke?.(refresh);
    return true;
  } catch (err) {
    console.warn("calendar not removed", provider, String(err));
    return false;
  }
}
