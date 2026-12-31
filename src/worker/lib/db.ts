import { HTTPException } from "hono/http-exception";
import type {
  Board,
  Column,
  Group,
  Item,
  View,
  Automation,
  Update,
  Widget,
  Dashboard,
  Goal,
} from "../../shared/types";

export const now = () => Date.now();

/** Someone else changed it first. `current` is what it says now. */
export class Conflict extends HTTPException {
  constructor(message: string, readonly current: unknown) {
    super(409, { message });
  }
}

export function parseJSON<T>(s: unknown, fallback: T): T {
  if (typeof s !== "string") return (s as T) ?? fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

export async function first<T = Record<string, unknown>>(db: D1Database, sql: string, ...binds: unknown[]) {
  return (await db.prepare(sql).bind(...binds).first<T>()) ?? null;
}

export async function all<T = Record<string, unknown>>(db: D1Database, sql: string, ...binds: unknown[]) {
  return (await db.prepare(sql).bind(...binds).all<T>()).results ?? [];
}

export async function run(db: D1Database, sql: string, ...binds: unknown[]) {
  return db.prepare(sql).bind(...binds).run();
}

export function notFound(what = "Not found"): never {
  throw new HTTPException(404, { message: what });
}
export function forbidden(what = "Forbidden"): never {
  throw new HTTPException(403, { message: what });
}
export function badRequest(what = "Bad request"): never {
  throw new HTTPException(400, { message: what });
}

/** Build `?, ?, ?` for IN clauses. */
export const qs = (n: number) => Array.from({ length: n }, () => "?").join(",");

type Row = Record<string, unknown>;

export const toBoard = (r: Row): Board => ({ ...(r as unknown as Board), settings: parseJSON(r.settings, {}) });
export const toColumn = (r: Row): Column => ({ ...(r as unknown as Column), settings: parseJSON(r.settings, {}) });
export const toGroup = (r: Row): Group => r as unknown as Group;
export const toItem = (r: Row): Item => ({ ...(r as unknown as Item), vals: parseJSON(r.vals, {}) });
export const toView = (r: Row): View => ({ ...(r as unknown as View), settings: parseJSON(r.settings, {}) });
export const toWidget = (r: Row): Widget => ({ ...(r as unknown as Widget), settings: parseJSON(r.settings, {}) });
export const toDashboard = (r: Row): Dashboard => ({ ...(r as unknown as Dashboard), board_ids: parseJSON(r.board_ids, []) });
export const toGoal = (r: Row): Goal => ({ ...(r as unknown as Goal), target: parseJSON(r.target, { kind: "percent" }) });
export const toAutomation = (r: Row): Automation => ({
  ...(r as unknown as Automation),
  trigger: parseJSON(r.trigger, { type: "item_created" }),
  conditions: parseJSON(r.conditions, []),
  actions: parseJSON(r.actions, []),
});

export async function loadUpdates(db: D1Database, itemId: string): Promise<Update[]> {
  const rows = await all<Row>(db, "SELECT * FROM updates WHERE item_id = ? ORDER BY created_at ASC", itemId);
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id as string);
  const reacts = await all<{ update_id: string; user_id: string; emoji: string }>(
    db,
    `SELECT update_id, user_id, emoji FROM update_reactions WHERE update_id IN (${qs(ids.length)})`,
    ...ids,
  );
  const seen = await all<{ update_id: string; user_id: string }>(
    db,
    `SELECT update_id, user_id FROM update_seen WHERE update_id IN (${qs(ids.length)})`,
    ...ids,
  );
  return rows.map((r) => {
    const map = new Map<string, string[]>();
    for (const x of reacts.filter((x) => x.update_id === r.id)) map.set(x.emoji, [...(map.get(x.emoji) ?? []), x.user_id]);
    return {
      ...(r as unknown as Update),
      reactions: [...map.entries()].map(([emoji, user_ids]) => ({ emoji, user_ids })),
      seen_by: seen.filter((s) => s.update_id === r.id).map((s) => s.user_id),
    };
  });
}

export async function loadUpdate(db: D1Database, id: string): Promise<Update | null> {
  const r = await first<Row>(db, "SELECT item_id FROM updates WHERE id = ?", id);
  if (!r) return null;
  return (await loadUpdates(db, r.item_id as string)).find((u) => u.id === id) ?? null;
}

/** Fractional position after the last sibling. */
export async function nextPosition(db: D1Database, table: string, where: string, ...binds: unknown[]) {
  const r = await first<{ p: number | null }>(db, `SELECT MAX(position) AS p FROM ${table} WHERE ${where}`, ...binds);
  return (r?.p ?? 0) + 1024;
}

/** zod 4 fills .default()s even in .partial() schemas: keep only the keys the client actually sent (PATCH semantics). */
export function sentOnly<T extends object>(parsed: T, raw: Record<string, unknown>): Partial<T> {
  return Object.fromEntries(Object.entries(parsed).filter(([k]) => k in raw)) as Partial<T>;
}
