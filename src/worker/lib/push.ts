// Web Push: message encryption (RFC 8291) and server identification (VAPID, RFC 8292) with WebCrypto.
// The push service (Apple, Google, Mozilla, Microsoft) only ever sees encrypted text.
import type { Env } from "../env";
import type { Notification, PushMessage } from "../../shared/types";
import { all, first, qs, run } from "./db";

export interface Subscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

type Bytes = Uint8Array<ArrayBuffer>;
const utf8 = (s: string) => new TextEncoder().encode(s) as Bytes;
const b64url = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)) as Bytes;
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** VAPID_KEY is a P-256 private key as JWK. Browsers subscribe with its public half. */
export function vapidPublicKey(env: Env): string | null {
  if (!env.VAPID_KEY) return null;
  const { x, y } = JSON.parse(env.VAPID_KEY) as { x: string; y: string };
  return b64url(concat(new Uint8Array([4]), unb64url(x), unb64url(y)));
}

async function vapidHeader(env: Env, endpoint: string) {
  const key = await crypto.subtle.importKey("jwk", JSON.parse(env.VAPID_KEY!) as JsonWebKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const part = (o: object) => b64url(utf8(JSON.stringify(o)));
  const body = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.APP_URL })}`;
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8(body));
  return `vapid t=${body}.${b64url(sig)}, k=${vapidPublicKey(env)}`;
}

async function hkdf(secret: Bytes, salt: Bytes, info: Bytes, bytes: number) {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

async function encrypt(sub: Subscription, text: string) {
  const device = unb64url(sub.p256dh);
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const ours = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const deviceKey = await crypto.subtle.importKey("raw", device, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: deviceKey } as unknown as SubtleCryptoDeriveKeyAlgorithm, pair.privateKey, 256));
  const secret = await hkdf(shared, unb64url(sub.auth), concat(utf8("WebPush: info\0"), device, ours), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const contentKey = await crypto.subtle.importKey("raw", await hkdf(secret, salt, utf8("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const nonce = await hkdf(secret, salt, utf8("Content-Encoding: nonce\0"), 12);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, contentKey, concat(utf8(text), new Uint8Array([2])))); // 2 marks the last record
  // header: salt, record size (4096), key length, our public key
  return concat(salt, new Uint8Array([0, 0, 16, 0, ours.length]), ours, sealed);
}

/** Sends to one device. "gone": it no longer accepts messages. "retry": worth trying again later. */
export async function pushTo(env: Env, sub: Subscription, payload: object): Promise<"ok" | "gone" | "retry" | "failed"> {
  try {
    const res = await fetch(sub.endpoint, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: { Authorization: await vapidHeader(env, sub.endpoint), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: "high" },
      body: await encrypt(sub, JSON.stringify(payload)),
    });
    if (res.ok) {
      await res.body?.cancel();
      return "ok";
    }
    console.warn("push refused", new URL(sub.endpoint).host, res.status, (await res.text()).slice(0, 200));
    if (res.status === 404 || res.status === 410) return "gone";
    return res.status === 429 || res.status >= 500 ? "retry" : "failed";
  } catch (err) {
    console.warn("push failed", String(err));
    return "retry";
  }
}

const TITLES: Record<string, string> = {
  mention: "You were mentioned",
  reply: "New reply",
  assigned: "Assigned to you",
  due: "Due today",
  invite: "New workspace",
  automation: "Automation",
};

/** Queue notifications for the devices of the people who turned push on. Reactions stay in the Inbox only. */
export async function queuePush(env: Env, rows: Notification[]) {
  if (!env.VAPID_KEY || rows[0].type === "reaction") return;
  const ids = rows.map((r) => r.user_id);
  const wanted = new Set((await all<{ user_id: string }>(env.DB, `SELECT DISTINCT user_id FROM push_subscriptions WHERE user_id IN (${qs(ids.length)})`, ...ids)).map((r) => r.user_id));
  for (const r of rows.filter((x) => wanted.has(x.user_id))) {
    const push: PushMessage = {
      userId: r.user_id,
      attempt: 1,
      id: r.id,
      title: TITLES[r.type] ?? env.APP_NAME,
      body: r.text.replace(/^⏰ /, "").slice(0, 300),
      url: r.board_id ? `/boards/${r.board_id}${r.item_id ? `?item=${r.item_id}` : ""}` : r.type === "invite" ? "/" : "/inbox",
    };
    await env.EVENTS.send({ type: "push.deliver", workspaceId: "", boardId: "", push, at: r.created_at });
  }
}

/** After quiet hours: the notification itself if there's one, otherwise how many there are. */
export async function queueSummaryPush(env: Env, userId: string, unread: Pick<Notification, "id" | "type" | "text" | "board_id" | "item_id">[], at: number) {
  if (unread.length === 1) return queuePush(env, [{ ...unread[0], user_id: userId, created_at: at } as Notification]);
  if (!env.VAPID_KEY || !(await first(env.DB, "SELECT 1 FROM push_subscriptions WHERE user_id = ?", userId))) return;
  const push: PushMessage = { userId, attempt: 1, id: unread[0].id, title: `${unread.length} notifications while you were away`, body: unread.slice(0, 3).map((n) => n.text.replace(/^⏰ /, "").slice(0, 90)).join("\n"), url: "/inbox" };
  await env.EVENTS.send({ type: "push.deliver", workspaceId: "", boardId: "", push, at });
}

/** Waits before each new try at a device whose push service was busy: 1 min, 10 min, 1 h. */
const RETRY_SECONDS = [60, 600, 3600];

/** Queue consumer: one notification to every device of one person. */
export async function deliverPush(env: Env, msg: PushMessage) {
  if (!env.VAPID_KEY) return;
  const { userId, attempt, only, ...shown } = msg;
  if (attempt > 1 && !(await first(env.DB, "SELECT 1 FROM notifications WHERE id = ? AND read_at IS NULL", msg.id))) return; // read meanwhile
  const subs = (await all<Subscription>(env.DB, "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?", userId)).filter((s) => !only || only.includes(s.id));
  if (!subs.length) return;
  const unread = (await first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL", userId))?.n ?? 0;
  const results = await Promise.all(subs.map(async (s) => ({ id: s.id, result: await pushTo(env, s, { ...shown, unread }) })));
  for (const r of results) if (r.result === "gone") await run(env.DB, "DELETE FROM push_subscriptions WHERE id = ?", r.id);
  const retry = results.filter((r) => r.result === "retry").map((r) => r.id);
  const delaySeconds = RETRY_SECONDS[attempt - 1];
  if (retry.length && delaySeconds) await env.EVENTS.send({ type: "push.deliver", workspaceId: "", boardId: "", push: { ...msg, attempt: attempt + 1, only: retry }, at: Date.now() }, { delaySeconds });
}
