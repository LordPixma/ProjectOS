import type { Env } from "../env";
import type { DomainEvent, RealtimeEvent } from "../../shared/types";
import { newId } from "../../shared/columns";
import { now } from "./db";
import { publish } from "../realtime";

/** Run background work after the response is sent. */
export type Waiter = { waitUntil(p: Promise<unknown>): void };

export function emit(env: Env, ctx: Waiter, event: Omit<DomainEvent, "at">) {
  const e: DomainEvent = { ...event, at: now() };
  ctx.waitUntil(
    env.EVENTS.send(e).catch(async (err: unknown) => {
      console.error("queue send failed", err);
    }),
  );
  track(env, e.type, [e.workspaceId, e.boardId]);
}

/** Ask the queue consumer to embed every item on a board (after template / import / AI bulk creation). */
export function indexBoardLater(env: Env, ctx: Waiter, workspaceId: string, boardId: string) {
  ctx.waitUntil(env.EVENTS.send({ type: "board.index", workspaceId, boardId, at: now() } as DomainEvent).catch(() => undefined));
}

export function broadcast(env: Env, ctx: Waiter, boardId: string, event: RealtimeEvent) {
  ctx.waitUntil(publish(env, `board:${boardId}`, event));
}

export function logActivity(
  env: Env,
  ctx: Waiter,
  a: { boardId: string; itemId?: string | null; userId?: string | null; action: string; columnId?: string | null; oldValue?: unknown; newValue?: unknown },
) {
  const s = (v: unknown) => (v === undefined || v === null ? null : typeof v === "string" ? v : JSON.stringify(v));
  ctx.waitUntil(
    env.DB.prepare(
      "INSERT INTO activity (id, board_id, item_id, user_id, action, column_id, old_value, new_value, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(newId("a_"), a.boardId, a.itemId ?? null, a.userId ?? null, a.action, a.columnId ?? null, s(a.oldValue), s(a.newValue), now())
      .run()
      .catch((e: unknown) => console.error("activity log failed", e)),
  );
}

/** Workers Analytics Engine — product usage metrics. */
export function track(env: Env, event: string, blobs: (string | undefined | null)[] = [], value = 1) {
  try {
    env.ANALYTICS?.writeDataPoint({ indexes: [event], blobs: [event, ...blobs.map((b) => b ?? "")], doubles: [value] });
  } catch {
    /* analytics is best-effort */
  }
}
