// Working without a connection. Two things are kept on this device, in IndexedDB:
//  - copies of recently opened boards, docs and lists, so they open offline (removed when you log out)
//  - changes that couldn't be sent, which go out in order once there's a connection
// A change is sent with the value it replaced. If someone else changed the same thing meanwhile, the server
// refuses it and the person chooses which one to keep.
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { BoardBundle, Column, Item, Update } from "../../shared/types";

export interface Op {
  id?: number;
  /** who made it: never sent for anyone else */
  uid: string;
  kind: "value" | "name" | "create" | "move" | "delete" | "archive" | "comment" | "doc";
  method: "PUT" | "PATCH" | "POST" | "DELETE";
  path: string;
  body?: Record<string, unknown>;
  /** sent along with it: what the change replaced */
  guard?: Record<string, unknown>;
  /** a later change with the same key replaces this one */
  key: string;
  /** the item or doc it's about */
  target: string;
  /** for people: “Design homepage” */
  name: string;
  column?: Column;
  /** what a created item or comment looks like until the server has it */
  item?: Item;
  update?: Update;
  at: number;
  problem?: { status: number; message: string; current?: unknown };
}
export type NewOp = Omit<Op, "id" | "uid" | "at" | "problem">;

/** Thrown by the api module; kept structural here so the two don't import each other. */
interface Failure { status: number; message: string; data?: { current?: unknown } }
type Send = (method: string, path: string, body?: unknown) => Promise<unknown>;

// ---- storage ------------------------------------------------------------------

const MAX_COPIES = 300;
let opening: Promise<IDBDatabase> | undefined;
const db = () =>
  (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open("projectos", 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("copies", { keyPath: "path" }).createIndex("at", "at");
      r.result.createObjectStore("outbox", { keyPath: "id", autoIncrement: true });
    };
    r.onsuccess = () => {
      r.result.onversionchange = () => r.result.close();
      resolve(r.result);
    };
    r.onerror = () => reject(r.error);
  }).catch((e) => {
    opening = undefined;
    throw e;
  }));

async function tx<T>(store: "copies" | "outbox", mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const t = (await db()).transaction(store, mode);
  const req = fn(t.objectStore(store));
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve(req?.result as T);
    t.onerror = t.onabort = () => reject(t.error);
  });
}

// ---- copies -------------------------------------------------------------------

const KEPT = [/^\/auth\/(me|config)$/, /^\/workspaces$/, /^\/workspaces\/[^/]+\/(tree|members)$/, /^\/(boards|docs|items)\/[^/?]+$/, /^\/my-work$/, /^\/recent$/, /^\/portfolio\?/, /^\/notifications(\?|$)/];
export const isKept = (path: string) => KEPT.some((r) => r.test(path));

/** Whose copies these are; someone else signing in here starts afresh. */
const OWNER = "dw:offline-user";
let puts = 0;

export async function keepCopy(path: string, data: unknown) {
  if (!isKept(path)) return;
  try {
    if (path === "/auth/me") {
      const uid = (data as { user: { id: string } | null }).user?.id ?? "";
      if (localStorage.getItem(OWNER) !== uid) await forgetCopies();
      if (!uid) return;
      localStorage.setItem(OWNER, uid);
    }
    await tx("copies", "readwrite", (s) => s.put({ path, data, at: Date.now() }));
    if (++puts % 25 === 1) {
      const paths = (await tx("copies", "readonly", (s) => s.index("at").getAllKeys())) as string[];
      const old = paths.slice(0, Math.max(0, paths.length - MAX_COPIES));
      if (old.length) await tx("copies", "readwrite", (s) => old.forEach((p) => void s.delete(p)));
    }
  } catch {
    /* private window or full disk: works online only */
  }
}

export const copyOf = (path: string) => tx<{ data: unknown } | undefined>("copies", "readonly", (s) => s.get(path)).then((r) => r?.data, () => undefined);
export const dropCopy = (path: string) => tx("copies", "readwrite", (s) => s.delete(path)).catch(() => undefined);

/** Signed out: nothing of theirs stays readable. Unsent changes are kept for when they sign in again. */
export async function forgetCopies() {
  localStorage.removeItem(OWNER);
  await tx("copies", "readwrite", (s) => s.clear()).catch(() => undefined);
}

// ---- outbox -------------------------------------------------------------------

export interface OutboxState { waiting: number; sending: boolean; problems: Op[] }
let state: OutboxState = { waiting: 0, sending: false, problems: [] };
let user = "";
let send: Send = () => Promise.reject(new Error("not started"));
let busyWith: number | undefined;
const watchers = new Set<() => void>();
const channel = "BroadcastChannel" in window ? new BroadcastChannel("dw-offline") : null;

const setState = (p: Partial<OutboxState>) => {
  state = { ...state, ...p };
  watchers.forEach((w) => w());
};
export const useOutbox = () =>
  useSyncExternalStore((w) => {
    watchers.add(w);
    return () => void watchers.delete(w);
  }, () => state);
export const isWaiting = () => state.waiting > 0;
/** Waiting, and waiting for a choice. */
export const unsent = () => state.waiting + state.problems.length;

async function mine(): Promise<Op[]> {
  if (!user) return [];
  return (await tx<Op[]>("outbox", "readonly", (s) => s.getAll()).catch(() => [])).filter((o) => o.uid === user);
}
async function recount(tell = true) {
  const ops = await mine();
  setState({ waiting: ops.filter((o) => !o.problem).length, problems: ops.filter((o) => o.problem) });
  if (tell) channel?.postMessage("changed");
}

const synced = () => window.dispatchEvent(new Event("dw:synced"));

/** Called with the signed-in person, or "" when nobody is. */
export function startOutbox(uid: string, sender: Send) {
  user = uid;
  send = sender;
  void recount(false).then(() => sendAll());
}

window.addEventListener("dw:resume", () => void sendAll());
setInterval(() => state.waiting && void sendAll(), 20_000);
channel?.addEventListener("message", (e) => {
  void recount(false);
  if (e.data === "sent") synced();
});

/** Tells what was sent, with the server's answer. */
type Sent = { op: Op; result: unknown };
const sentListeners = new Set<(s: Sent) => void>();
export function useOnSent(fn: (s: Sent) => void) {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    const l = (s: Sent) => latest.current(s);
    sentListeners.add(l);
    return () => void sentListeners.delete(l);
  }, []);
}

async function put(op: NewOp) {
  const ops = await mine();
  const same = ops.find((o) => o.key === op.key && o.id !== busyWith && !o.problem);
  if (same) await tx("outbox", "readwrite", (s) => s.put({ ...same, body: { ...same.body, ...op.body }, at: Date.now() }));
  else await tx("outbox", "readwrite", (s) => s.add({ ...op, uid: user, at: Date.now() }));
  await recount();
}

/**
 * Sends a change, or keeps it for later when there's no connection. Null: it's waiting on this device.
 * While earlier changes wait, new ones queue behind them so they arrive in order.
 */
export async function submit<T>(op: NewOp): Promise<T | null> {
  if (!state.waiting) {
    try {
      return (await send(op.method, op.path, op.body)) as T;
    } catch (e) {
      if ((e as Failure).status !== 0 || !user) throw e;
      await put(op).catch(() => {
        throw e; // no storage here: say it didn't save
      });
      return null;
    }
  }
  await put(op);
  void sendAll();
  return null;
}

/** Takes back changes to these items that haven't been sent. True if there were any deletes or archives. */
export async function takeBack(targets: string[]) {
  const ops = (await mine()).filter((o) => targets.includes(o.target) && (o.kind === "delete" || o.kind === "archive") && o.id !== busyWith);
  if (!ops.length) return false;
  await tx("outbox", "readwrite", (s) => ops.forEach((o) => void s.delete(o.id!)));
  await recount();
  return true;
}

let running: Promise<void> | null = null;
export function sendAll(): Promise<void> {
  if (!user || !navigator.onLine) return Promise.resolve();
  return (running ??= (navigator.locks ? navigator.locks.request("dw-outbox", drain) : drain()).finally(() => (running = null)) as Promise<void>);
}

async function drain() {
  const uid = user;
  let sent = 0;
  try {
    for (;;) {
      const op = (await mine()).find((o) => !o.problem);
      if (!op || uid !== user) break;
      setState({ sending: true });
      busyWith = op.id;
      try {
        const result = await send(op.method, op.path, { ...op.body, ...op.guard });
        await tx("outbox", "readwrite", (s) => s.delete(op.id!));
        sentListeners.forEach((l) => l({ op, result }));
        sent++;
      } catch (e) {
        const { status, message, data } = e as Failure;
        if (!status || status === 401 || status === 429 || status >= 500) break; // try again later
        const gone = status === 404 && (op.kind === "delete" || op.kind === "archive");
        if (gone) await tx("outbox", "readwrite", (s) => s.delete(op.id!));
        else await tx("outbox", "readwrite", (s) => s.put({ ...op, problem: { status, message, current: data?.current } }));
        sent++;
      } finally {
        busyWith = undefined;
      }
      await recount();
    }
  } finally {
    setState({ sending: false });
    if (sent) {
      synced();
      channel?.postMessage("sent");
    }
  }
}

/** The person's choice for a change the server refused. */
export async function resolve(op: Op, keep: "mine" | "theirs") {
  if (keep === "mine") {
    const { problem: _, guard: __, ...again } = op;
    await tx("outbox", "readwrite", (s) => s.put(again));
  } else await tx("outbox", "readwrite", (s) => s.delete(op.id!));
  await recount();
  if (keep === "mine") await sendAll();
  else synced();
}

/** Logging out: unsent changes go with everything else. */
export async function forgetAll() {
  const ops = await mine();
  if (ops.length) await tx("outbox", "readwrite", (s) => ops.forEach((o) => void s.delete(o.id!))).catch(() => undefined);
  await recount();
  await forgetCopies();
}

// ---- what's on screen -----------------------------------------------------------

const without = <T extends { vals: Record<string, unknown> }>(i: T, column: string, value: unknown): T => ({ ...i, vals: { ...i.vals, [column]: value } });

function onItems(items: Item[], ops: Op[], boardId?: string): Item[] {
  let out = items;
  for (const o of ops) {
    const id = o.target;
    if (o.kind === "create" && boardId && o.item?.board_id === boardId && !out.some((i) => i.id === id)) out = [...out, o.item];
    else if (o.kind === "value") out = out.map((i) => (i.id === id ? without(i, o.column!.id, o.body!.value) : i));
    else if (o.kind === "name") out = out.map((i) => (i.id === id ? { ...i, name: o.body!.name as string } : i));
    else if (o.kind === "move") {
      const m = (o.body!.moves as { groupId: string; position: number }[])[0];
      out = out.map((i) => (i.id === id ? { ...i, group_id: m.groupId, position: m.position } : i));
    } else if (o.kind === "delete" || o.kind === "archive") out = out.filter((i) => i.id !== id && i.parent_id !== id);
  }
  return out;
}

/** Puts waiting changes on top of what the server, or the copy, says. */
export async function withWaiting<T>(path: string, data: T): Promise<T> {
  const m = /^\/(boards|docs|items|my-work)(?:\/([^/?]+))?$/.exec(path);
  if (!m) return data;
  const ops = (await mine()).filter((o) => !o.problem);
  if (!ops.length) return data;
  const [, what, id] = m;
  if (what === "boards") {
    const b = data as unknown as BoardBundle;
    return { ...b, items: onItems(b.items, ops, id) } as unknown as T;
  }
  if (what === "my-work") return { ...data, items: onItems((data as unknown as { items: Item[] }).items, ops) };
  if (what === "docs") return ops.filter((o) => o.kind === "doc" && o.target === id).reduce((d, o) => ({ ...d, ...o.body, waiting: true }), data);
  const d = data as unknown as { item: Item; subitems: Item[]; updates: Update[] };
  const said = ops.filter((o) => o.kind === "comment" && o.target === id && !d.updates.some((u) => u.id === o.update!.id)).map((o) => o.update!);
  return { ...d, item: onItems([d.item], ops)[0] ?? d.item, subitems: onItems(d.subitems, ops), updates: [...d.updates, ...said] } as unknown as T;
}

/** An item made offline has no copy of its own yet. */
export async function madeHere(path: string) {
  const id = /^\/items\/([^/?]+)$/.exec(path)?.[1];
  const op = id && (await mine()).find((o) => o.kind === "create" && o.target === id);
  return op ? { item: op.item!, subitems: [], updates: [], files: [] } : undefined;
}
