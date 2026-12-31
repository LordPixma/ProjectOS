import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { createSession, destroySession, ensurePersonalWorkspace, hashPassword, requireAuth, requireSession, resolveUser, verifyPassword, verifyTurnstile, randomToken, sha256 } from "../lib/auth";
import { all, badRequest, first, now, run, parseJSON } from "../lib/db";
import { newId, PALETTE } from "../../shared/columns";
import { HTTPException } from "hono/http-exception";
import { track } from "../lib/events";
import { sendEmail } from "../lib/notify";
import { connections, revokeAllGrants } from "../oauth";
import { joinWorkspace } from "../lib/perms";
import { PrefsSchema } from "../lib/prefs";
import { pushTo, vapidPublicKey, type Subscription } from "../lib/push";

const r = new Hono<AppEnv>();

async function limit(c: { env: AppEnv["Bindings"]; req: { header(n: string): string | undefined } }, key: string) {
  const ip = c.req.header("CF-Connecting-IP") ?? "local";
  const { success } = await c.env.AUTH_LIMITER.limit({ key: `${key}:${ip}` }).catch(() => ({ success: true }));
  if (!success) throw new HTTPException(429, { message: "Too many attempts, try again in a minute" });
}

const SignupBody = z.object({
  email: z.string().email().max(200),
  password: z.string().min(8).max(200),
  name: z.string().min(1).max(100),
  invite: z.string().optional(),
  turnstileToken: z.string().optional(),
});

r.get("/config", (c) =>
  c.json({
    appName: c.env.APP_NAME,
    turnstileSiteKey: c.env.TURNSTILE_SITE_KEY || null,
    accessEnabled: !!(c.env.ACCESS_AUD && c.env.ACCESS_TEAM_DOMAIN),
    emailEnabled: !!c.env.EMAIL_FROM,
    pushKey: vapidPublicKey(c.env),
  }),
);

r.post("/signup", async (c) => {
  await limit(c, "signup");
  const body = SignupBody.parse(await c.req.json());
  if (!(await verifyTurnstile(c.env, body.turnstileToken, c.req.header("CF-Connecting-IP"), "signup"))) badRequest("Bot check failed");
  const exists = await first(c.env.DB, "SELECT 1 FROM users WHERE email = ? COLLATE NOCASE", body.email.trim());
  if (exists) badRequest("An account with that email already exists");
  const user = { id: newId("u_"), email: body.email.toLowerCase(), name: body.name.trim(), color: PALETTE[Math.floor(Math.random() * 12)] };
  await run(c.env.DB, "INSERT INTO users (id, email, name, password_hash, color, created_at) VALUES (?, ?, ?, ?, ?, ?)", user.id, user.email, user.name, await hashPassword(body.password), user.color, now());
  let workspaceId: string | undefined;
  if (body.invite) workspaceId = await acceptInvite(c.env, body.invite, user.id).catch(() => undefined);
  if (!workspaceId) workspaceId = await ensurePersonalWorkspace(c.env, user);
  await createSession(c, user.id);
  track(c.env, "signup");
  return c.json({ user, workspaceId });
});

r.post("/login", async (c) => {
  await limit(c, "login");
  const body = z.object({ email: z.string(), password: z.string() }).parse(await c.req.json());
  const u = await first<{ id: string; password_hash: string; email: string; name: string; color: string }>(c.env.DB, "SELECT * FROM users WHERE email = ? COLLATE NOCASE", body.email.trim());
  if (!u || !(await verifyPassword(body.password, u.password_hash))) throw new HTTPException(401, { message: "Wrong email or password" });
  await createSession(c, u.id);
  await run(c.env.DB, "UPDATE users SET last_seen_at = ? WHERE id = ?", now(), u.id);
  track(c.env, "login");
  return c.json({ user: { id: u.id, email: u.email, name: u.name, color: u.color } });
});

r.post("/logout", async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

r.get("/me", async (c) => {
  const u = await resolveUser(c);
  if (!u) return c.json({ user: null });
  const full = await first<Record<string, unknown>>(c.env.DB, "SELECT id, email, name, color, title, avatar_key, settings, created_at FROM users WHERE id = ?", u.id);
  c.executionCtx.waitUntil(run(c.env.DB, "UPDATE users SET last_seen_at = ? WHERE id = ?", now(), u.id));
  return c.json({ user: { ...full, settings: parseJSON(full?.settings, {}) } });
});

r.patch("/me", requireAuth, async (c) => {
  const body = z
    .object({ name: z.string().min(1).max(100).optional(), title: z.string().max(100).nullable().optional(), color: z.string().max(20).optional(), settings: PrefsSchema.loose().optional() })
    .parse(await c.req.json());
  const u = c.get("user");
  if (body.name) await run(c.env.DB, "UPDATE users SET name = ? WHERE id = ?", body.name, u.id);
  if (body.title !== undefined) await run(c.env.DB, "UPDATE users SET title = ? WHERE id = ?", body.title, u.id);
  if (body.color) await run(c.env.DB, "UPDATE users SET color = ? WHERE id = ?", body.color, u.id);
  if (body.settings) {
    const cur = await first<{ settings: string }>(c.env.DB, "SELECT settings FROM users WHERE id = ?", u.id);
    await run(c.env.DB, "UPDATE users SET settings = ? WHERE id = ?", JSON.stringify({ ...parseJSON(cur?.settings, {}), ...body.settings }), u.id);
  }
  return c.json({ ok: true });
});

r.post("/password", requireSession, async (c) => {
  const body = z.object({ current: z.string(), next: z.string().min(8) }).parse(await c.req.json());
  const u = await first<{ password_hash: string }>(c.env.DB, "SELECT password_hash FROM users WHERE id = ?", c.get("user").id);
  if (!(await verifyPassword(body.current, u?.password_hash))) badRequest("Current password is wrong");
  await setPassword(c.env, c.get("user").id, body.next);
  await createSession(c, c.get("user").id); // keep this device signed in; others are signed out
  return c.json({ ok: true });
});

async function setPassword(env: AppEnv["Bindings"], userId: string, password: string) {
  // sessions store their start time in ms; one ms later so this request's new session survives
  await run(env.DB, "UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?", await hashPassword(password), now() - 1, userId);
  await run(env.DB, "DELETE FROM push_subscriptions WHERE user_id = ?", userId); // signed-out devices stop getting notifications; this one signs up again by itself
  await revokeAllGrants(env, userId); // disconnect apps too: whoever knew the old password may have added one
}

// ---- Forgot / reset password ----
const RESET_TTL = 60 * 60; // 1 hour
const RESETS_PER_EMAIL_PER_DAY = 5;

r.post("/forgot", async (c) => {
  await limit(c, "forgot");
  const body = z.object({ email: z.string().email().max(200), turnstileToken: z.string().optional() }).parse(await c.req.json());
  if (!(await verifyTurnstile(c.env, body.turnstileToken, c.req.header("CF-Connecting-IP"), "forgot"))) badRequest("Bot check failed");
  const email = body.email.trim().toLowerCase();
  const u = await first<{ id: string; email: string; name: string }>(c.env.DB, "SELECT id, email, name FROM users WHERE email = ? COLLATE NOCASE", email);
  // Same answer whether or not the account exists, so this can't be used to find out who has one.
  if (u) {
    const capKey = `pwreset-mail:${u.id}:${new Date().toISOString().slice(0, 10)}`;
    const sent = parseInt((await c.env.KV.get(capKey)) ?? "0", 10);
    if (sent < RESETS_PER_EMAIL_PER_DAY) {
      const token = randomToken();
      await c.env.KV.put(`pwreset:${await sha256(token)}`, JSON.stringify({ userId: u.id, created: now() }), { expirationTtl: RESET_TTL });
      await c.env.KV.put(capKey, String(sent + 1), { expirationTtl: 2 * 86400 });
      const text = `Hi ${u.name.split(" ")[0]},\n\nSomeone asked to reset the password for your ${c.env.APP_NAME} account (${u.email}). Use the button below to choose a new one. The link works once and expires in 1 hour.\n\nIf this wasn't you, ignore this email: your password stays the same.`;
      c.executionCtx.waitUntil(sendEmail(c.env, u.email, `Reset your ${c.env.APP_NAME} password`, text, `/reset?token=${encodeURIComponent(token)}`, { settingsFooter: false, button: "Choose a new password" }));
    }
  }
  return c.json({ ok: true });
});

r.post("/reset", async (c) => {
  await limit(c, "reset");
  const body = z.object({ token: z.string().min(20).max(200), password: z.string().min(8).max(200) }).parse(await c.req.json());
  const key = `pwreset:${await sha256(body.token)}`;
  const raw = await c.env.KV.get<{ userId: string }>(key, "json");
  if (!raw) badRequest("This reset link is invalid or has expired. Ask for a new one.");
  await c.env.KV.delete(key); // single use
  const u = await first<{ id: string; email: string; name: string; color: string }>(c.env.DB, "SELECT id, email, name, color FROM users WHERE id = ?", raw!.userId);
  if (!u) badRequest("This reset link is invalid or has expired. Ask for a new one.");
  await setPassword(c.env, u!.id, body.password);
  await createSession(c, u!.id);
  track(c.env, "password_reset");
  return c.json({ user: u });
});

// ---- Push notifications: one subscription per device ----
/** Browsers get their address from one of these. Checked so an account can't point our requests elsewhere. */
const PUSH_HOSTS = /\.(googleapis\.com|google\.com|mozilla\.com|windows\.com|apple\.com)$/;
const MAX_DEVICES = 20;
const PushBody = z.object({
  endpoint: z.string().max(1000).url().refine((s) => { const u = new URL(s); return u.protocol === "https:" && !u.port && PUSH_HOSTS.test(u.hostname); }, "This browser's push service isn't supported"),
  keys: z.object({ p256dh: z.string().regex(/^[\w-]{87}$/), auth: z.string().regex(/^[\w-]{22}$/) }),
});

r.post("/push", requireSession, async (c) => {
  if (!c.env.VAPID_KEY) badRequest("Push notifications aren't set up on this server");
  const { endpoint, keys } = PushBody.parse(await c.req.json());
  const uid = c.get("user").id;
  await run(
    c.env.DB,
    "INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth",
    newId("push_"), uid, endpoint, keys.p256dh, keys.auth, now(),
  );
  await run(c.env.DB, "DELETE FROM push_subscriptions WHERE user_id = ? AND id NOT IN (SELECT id FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT ?)", uid, uid, MAX_DEVICES);
  return c.json({ ok: true });
});

r.post("/push/test", requireSession, async (c) => {
  await limit(c, "push-test");
  const { endpoint } = z.object({ endpoint: z.string().max(1000) }).parse(await c.req.json());
  const uid = c.get("user").id;
  const sub = await first<Subscription>(c.env.DB, "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE endpoint = ? AND user_id = ?", endpoint, uid);
  if (!sub || !c.env.VAPID_KEY) badRequest("Notifications aren't on for this device");
  const unread = (await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL", uid))?.n ?? 0;
  const result = await pushTo(c.env, sub!, { title: "Notifications are on", body: "This is how ProjectOS will reach you on this device.", url: "/inbox", unread, test: true });
  if (result === "gone") await run(c.env.DB, "DELETE FROM push_subscriptions WHERE id = ?", sub!.id);
  if (result !== "ok") badRequest("The device's push service didn't accept the message. Turn notifications off and on again, then retry.");
  return c.json({ ok: true });
});

r.post("/push/remove", requireSession, async (c) => {
  const { endpoint } = z.object({ endpoint: z.string().max(1000) }).parse(await c.req.json());
  await run(c.env.DB, "DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?", endpoint, c.get("user").id);
  return c.json({ ok: true });
});

// ---- Connected apps (Claude and other MCP clients) ----
r.route("/connections", connections);

// ---- Avatars (R2) ----
r.post("/me/avatar", requireAuth, async (c) => {
  const form = await c.req.formData();
  const file = form.get("file") as unknown as File | null;
  if (!file || typeof file === "string") badRequest("No file");
  if (file.size > 5 * 1024 * 1024 || !file.type.startsWith("image/")) badRequest("Avatar must be an image under 5MB");
  const key = `avatars/${c.get("user").id}/${newId("", 8)}`;
  await c.env.FILES.put(key, file.stream(), { httpMetadata: { contentType: file.type, cacheControl: "public, max-age=31536000, immutable" } });
  await run(c.env.DB, "UPDATE users SET avatar_key = ? WHERE id = ?", key, c.get("user").id);
  return c.json({ avatar_key: key });
});

r.get("/avatar/:userId", async (c) => {
  const u = await first<{ avatar_key: string | null }>(c.env.DB, "SELECT avatar_key FROM users WHERE id = ?", c.req.param("userId"));
  if (!u?.avatar_key) return c.notFound();
  const obj = await c.env.FILES.get(u.avatar_key);
  if (!obj) return c.notFound();
  const h = new Headers();
  obj.writeHttpMetadata(h);
  h.set("Cache-Control", "public, max-age=3600");
  return new Response(obj.body, { headers: h });
});

// ---- Invites ----
export async function acceptInvite(env: AppEnv["Bindings"], token: string, userId: string) {
  const inv = await first<{ workspace_id: string; role: string; expires_at: number; email: string | null; boards: string | null; accepted_by: string | null }>(env.DB, "SELECT * FROM invites WHERE token = ?", token);
  // an invitation sent to one person works for one person
  if (!inv || inv.expires_at < now() || (inv.email && inv.accepted_by && inv.accepted_by !== userId)) badRequest("Invite expired or invalid");
  await joinWorkspace(env, inv.workspace_id, userId, inv.role, parseJSON(inv.boards, []));
  await run(env.DB, "UPDATE invites SET accepted_by = ? WHERE token = ?", userId, token);
  return inv.workspace_id;
}

r.get("/invites/:token", async (c) => {
  const inv = await first<{ workspace_id: string; email: string | null; expires_at: number; name: string; inviter: string }>(
    c.env.DB,
    "SELECT i.*, w.name, u.name AS inviter FROM invites i JOIN workspaces w ON w.id = i.workspace_id JOIN users u ON u.id = i.created_by WHERE token = ?",
    c.req.param("token"),
  );
  if (!inv || inv.expires_at < now()) return c.json({ valid: false });
  return c.json({ valid: true, workspaceName: inv.name, inviter: inv.inviter, email: inv.email });
});

r.post("/invites/:token/accept", requireAuth, async (c) => {
  const wsId = await acceptInvite(c.env, c.req.param("token"), c.get("user").id);
  return c.json({ workspaceId: wsId });
});

// ---- Personal API tokens ----
r.get("/tokens", requireSession, async (c) => c.json(await all(c.env.DB, "SELECT id, name, prefix, access, created_at, expires_at, last_used_at FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC", c.get("user").id)));

r.post("/tokens", requireSession, async (c) => {
  const body = z.object({ name: z.string().min(1).max(100), access: z.enum(["read", "full"]).default("full"), expiresInDays: z.number().int().min(1).max(3650).nullable().default(null) }).parse(await c.req.json());
  const token = `dw_${randomToken(24)}`;
  const id = newId("tok_");
  const t = now();
  await run(c.env.DB, "INSERT INTO api_tokens (id, user_id, name, token_hash, prefix, access, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, c.get("user").id, body.name, await sha256(token), token.slice(0, 9), body.access, body.expiresInDays ? t + body.expiresInDays * 86400000 : null, t);
  return c.json({ id, token });
});

r.delete("/tokens/:id", requireSession, async (c) => {
  await run(c.env.DB, "DELETE FROM api_tokens WHERE id = ? AND user_id = ?", c.req.param("id"), c.get("user").id);
  return c.json({ ok: true });
});

export default r;
