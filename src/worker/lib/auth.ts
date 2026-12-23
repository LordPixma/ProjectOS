import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import type { AppEnv, AuthUser, Env } from "../env";
import { first, run, now } from "./db";
import { newId, PALETTE } from "../../shared/columns";

const enc = new TextEncoder();
const SESSION_COOKIE = "dw_session";
const SESSION_TTL = 60 * 60 * 24 * 30; // 30 days
const PBKDF2_ITERATIONS = 100_000; // Workers runtime maximum

const b64 = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64url = (buf: ArrayBuffer | Uint8Array) => b64(buf).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function randomToken(bytes = 32) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return b64url(a);
}

export async function sha256(s: string) {
  return b64url(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
}

export async function hashPassword(password: string) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(hash)}`;
}

export async function verifyPassword(password: string, stored: string | null | undefined) {
  if (!stored) return false;
  const [scheme, iter, salt, hash] = stored.split("$");
  if (scheme !== "pbkdf2") return false;
  const got = await pbkdf2(password, unb64(salt), parseInt(iter, 10));
  return timingSafeEqual(got, unb64(hash));
}

// ---- Sessions (Workers KV) -------------------------------------------------

export async function createSession(c: Context<AppEnv>, userId: string) {
  const token = randomToken();
  await c.env.KV.put(`sess:${await sha256(token)}`, JSON.stringify({ userId, created: now() }), { expirationTtl: SESSION_TTL });
  const secure = new URL(c.req.url).protocol === "https:";
  setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure, sameSite: "Lax", path: "/", maxAge: SESSION_TTL });
  return token;
}

export async function destroySession(c: Context<AppEnv>) {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.env.KV.delete(`sess:${await sha256(token)}`);
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}

async function userById(env: Env, id: string) {
  return first<AuthUser>(env.DB, "SELECT id, email, name, color FROM users WHERE id = ?", id);
}

async function sessionUser(env: Env, token: string | undefined) {
  if (!token) return null;
  const raw = await env.KV.get<{ userId: string; created?: number }>(`sess:${await sha256(token)}`, "json");
  if (!raw) return null;
  const u = await first<AuthUser & { password_changed_at: number | null }>(env.DB, "SELECT id, email, name, color, password_changed_at FROM users WHERE id = ?", raw.userId);
  if (!u) return null;
  // a password change or reset signs out every session that started before it
  if (u.password_changed_at && (raw.created ?? 0) < u.password_changed_at) return null;
  const { password_changed_at: _, ...user } = u;
  return user;
}

async function apiTokenUser(env: Env, bearer: string) {
  const row = await first<{ id: string; user_id: string; access: "read" | "full"; expires_at: number | null; last_used_at: number | null }>(env.DB, "SELECT id, user_id, access, expires_at, last_used_at FROM api_tokens WHERE token_hash = ?", await sha256(bearer));
  if (!row || (row.expires_at && row.expires_at < now())) return null;
  // once a minute is precise enough, and saves a write on every call
  if ((row.last_used_at ?? 0) < now() - 60_000) await run(env.DB, "UPDATE api_tokens SET last_used_at = ? WHERE id = ?", now(), row.id);
  const user = await userById(env, row.user_id);
  return user && { user, access: row.access };
}

// ---- Cloudflare Access (optional SSO) --------------------------------------

interface Jwk { kid: string; kty: string; n: string; e: string; alg?: string }

async function accessUser(env: Env, jwt: string): Promise<AuthUser | null> {
  if (!env.ACCESS_AUD || !env.ACCESS_TEAM_DOMAIN) return null;
  const [h, p, s] = jwt.split(".");
  if (!h || !p || !s) return null;
  const header = JSON.parse(atob(h.replace(/-/g, "+").replace(/_/g, "/"))) as { kid: string };
  const payload = JSON.parse(atob(p.replace(/-/g, "+").replace(/_/g, "/"))) as { aud: string | string[]; email?: string; exp: number; iss: string };
  const team = env.ACCESS_TEAM_DOMAIN.replace(/^https?:\/\//, "").replace(/\/$/, "");
  if (payload.exp * 1000 < now()) return null;
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(env.ACCESS_AUD)) return null;
  if (payload.iss !== `https://${team}`) return null;
  let jwks = await env.KV.get<{ keys: Jwk[] }>("access:jwks", "json");
  if (!jwks?.keys.find((k) => k.kid === header.kid)) {
    jwks = await (await fetch(`https://${team}/cdn-cgi/access/certs`)).json<{ keys: Jwk[] }>();
    await env.KV.put("access:jwks", JSON.stringify(jwks), { expirationTtl: 3600 });
  }
  const jwk = jwks.keys.find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", jwk as JsonWebKey, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const sig = Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, enc.encode(`${h}.${p}`));
  if (!ok || !payload.email) return null;
  const existing = await first<AuthUser>(env.DB, "SELECT id, email, name, color FROM users WHERE email = ?", payload.email);
  if (existing) return existing;
  const user = { id: newId("u_"), email: payload.email, name: payload.email.split("@")[0], color: PALETTE[Math.floor(Math.random() * 12)] };
  await run(env.DB, "INSERT INTO users (id, email, name, color, created_at) VALUES (?, ?, ?, ?, ?)", user.id, user.email, user.name, user.color, now());
  await ensurePersonalWorkspace(env, user);
  return user;
}

export async function ensurePersonalWorkspace(env: Env, user: AuthUser) {
  const has = await first(env.DB, "SELECT 1 FROM workspace_members WHERE user_id = ? LIMIT 1", user.id);
  if (has) return;
  const wsId = newId("ws_");
  const t = now();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO workspaces (id, name, color, owner_id, created_at) VALUES (?, ?, ?, ?, ?)").bind(wsId, "Main workspace", "#6161ff", user.id, t),
    env.DB.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").bind(wsId, user.id, t),
  ]);
  return wsId;
}

/**
 * Requests the Worker makes to its own API for a user it has already authenticated (the MCP tools).
 * Keyed by the Request object itself, so nothing sent over the network can claim to be one.
 */
const internalUsers = new WeakMap<Request, AuthUser>();
export const actAs = (req: Request, user: AuthUser) => internalUsers.set(req, user);

/** Resolve the caller from (1) an internal request, (2) Cloudflare Access JWT, (3) Bearer API token, (4) session cookie. */
export async function resolveUser(c: Context<AppEnv>): Promise<AuthUser | null> {
  const internal = internalUsers.get(c.req.raw);
  if (internal) return internal;
  const accessJwt = c.req.header("Cf-Access-Jwt-Assertion");
  if (accessJwt) {
    const u = await accessUser(c.env, accessJwt).catch(() => null);
    if (u) return u;
  }
  const auth = c.req.header("Authorization");
  if (auth?.startsWith("Bearer dw_")) {
    const t = await apiTokenUser(c.env, auth.slice(7));
    if (!t) return null;
    c.set("access", t.access);
    return t.user;
  }
  return sessionUser(c.env, getCookie(c, SESSION_COOKIE));
}

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = await resolveUser(c);
  if (!user) throw new HTTPException(401, { message: c.req.header("Authorization") ? "This API token is wrong, expired or revoked" : "Not signed in" });
  if (c.get("access") === "read" && c.req.method !== "GET" && c.req.method !== "HEAD") throw new HTTPException(403, { message: "This API token is read-only" });
  c.set("user", user);
  await next();
};

/** For account security settings: a leaked API token must not be able to mint tokens or approve apps that outlive it. */
export const requireSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.header("Authorization") || internalUsers.has(c.req.raw)) throw new HTTPException(403, { message: "API tokens can't be used here. Sign in to ProjectOS instead" });
  return requireAuth(c, next);
};

/**
 * Server-side Turnstile check. Passes when no secret is configured (local dev).
 * `action` must match what the widget was rendered with, so a token solved on
 * one form can't be replayed on another.
 */
export async function verifyTurnstile(env: Env, token: string | undefined, ip?: string, action?: string) {
  if (!env.TURNSTILE_SECRET) return true; // not configured
  if (!token || token.length > 2048) return false;
  const body = new FormData();
  body.append("secret", env.TURNSTILE_SECRET);
  body.append("response", token);
  if (ip) body.append("remoteip", ip);
  try {
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
    const out = (await r.json()) as { success: boolean; action?: string; "error-codes"?: string[] };
    if (!out.success) console.warn("turnstile rejected", out["error-codes"]);
    return out.success && (!action || !out.action || out.action === action);
  } catch (e) {
    console.error("turnstile siteverify failed", e);
    return false;
  }
}
