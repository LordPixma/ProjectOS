// Account → Calendar: the private calendar address, and connecting Google or Outlook.
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { randomToken, requireSession, sha256 } from "../lib/auth";
import { all, first, now, parseJSON, run } from "../lib/db";
import { disconnect, queueSync, saveConnection } from "../lib/calendar";
import { CalendarError, PROVIDERS, configured, providerOf, type ProviderId } from "../lib/calendar-providers";
import { PrefsSchema } from "../lib/prefs";

const r = new Hono<AppEnv>();
r.use("/calendar", requireSession);
r.use("/calendar/*", requireSession);

const base = (env: AppEnv["Bindings"], url: string) => (env.APP_URL || new URL(url).origin).replace(/\/$/, "");
const redirectUri = (env: AppEnv["Bindings"], url: string, p: ProviderId) => `${base(env, url)}/api/calendar/callback/${p}`;

// times in due dates are the person's own clock, so their zone is kept with their settings
const Zone = z.object({ timezone: PrefsSchema.shape.timezone });
const keepZone = (env: AppEnv["Bindings"], uid: string, timezone?: string) => (timezone ? run(env.DB, "UPDATE users SET settings = json_set(COALESCE(settings, '{}'), '$.timezone', ?) WHERE id = ?", timezone, uid) : undefined);

r.get("/calendar", async (c) => {
  const uid = c.get("user").id;
  const [feed, rows] = await Promise.all([
    first<{ token: string }>(c.env.DB, "SELECT token FROM calendar_feeds WHERE user_id = ?", uid),
    all<{ provider: ProviderId; email: string; error: string | null; synced_at: number | null }>(c.env.DB, "SELECT provider, email, error, synced_at FROM calendar_connections WHERE user_id = ?", uid),
  ]);
  return c.json({
    feed: feed ? `${base(c.env, c.req.url)}/api/public/calendar/${feed.token}.ics` : null,
    providers: (Object.keys(PROVIDERS) as ProviderId[]).filter((p) => configured(c.env, p)).map((id) => ({ id, name: PROVIDERS[id].name, connection: rows.find((x) => x.provider === id) ?? null })),
  });
});

/** Makes the address, or replaces it with a new one. */
r.post("/calendar/feed", async (c) => {
  const uid = c.get("user").id;
  await keepZone(c.env, uid, Zone.parse(await c.req.json()).timezone);
  await run(c.env.DB, "INSERT INTO calendar_feeds (user_id, token, created_at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET token = excluded.token, created_at = excluded.created_at", uid, randomToken(), now());
  return c.json({ ok: true });
});

r.delete("/calendar/feed", async (c) => {
  await run(c.env.DB, "DELETE FROM calendar_feeds WHERE user_id = ?", c.get("user").id);
  return c.json({ ok: true });
});

r.post("/calendar/connect/:provider", async (c) => {
  const p = providerOf(c.env, c.req.param("provider"));
  const uid = c.get("user").id;
  await keepZone(c.env, uid, Zone.parse(await c.req.json()).timezone);
  const state = randomToken(), verifier = randomToken(48);
  await c.env.KV.put(`cal-oauth:${await sha256(state)}`, JSON.stringify({ uid, p, verifier }), { expirationTtl: 900 });
  return c.json({ url: PROVIDERS[p].authUrl(PROVIDERS[p].keys(c.env).id!, redirectUri(c.env, c.req.url, p), state, await sha256(verifier)) });
});

// the browser comes back here from Google or Microsoft
r.get("/calendar/callback/:provider", async (c) => {
  const p = providerOf(c.env, c.req.param("provider"));
  const uid = c.get("user").id;
  const back = (result: string) => c.redirect(`/account?${new URLSearchParams({ tab: "calendar", result })}`);
  const { state, code } = c.req.query();
  const key = `cal-oauth:${await sha256(state ?? "")}`;
  const saved = parseJSON<{ uid: string; p: string; verifier: string } | null>(await c.env.KV.get(key), null);
  if (!saved || saved.uid !== uid || saved.p !== p) return back("expired");
  await c.env.KV.delete(key);
  if (!code) return back("cancelled");
  try {
    const t = await PROVIDERS[p].exchange(c.env, code, redirectUri(c.env, c.req.url, p), saved.verifier);
    // straight from the provider over TLS, so the token's claims can be read without checking its signature
    const claims = parseJSON<{ email?: string; preferred_username?: string }>(new TextDecoder().decode(Uint8Array.from(atob((t.id_token?.split(".")[1] ?? "e30").replace(/-/g, "+").replace(/_/g, "/")), (x) => x.charCodeAt(0))), {});
    // both let people untick the calendar permission and still finish
    if (!t.refresh_token || !/calendar/i.test(t.scope ?? "")) return back("permission");
    await saveConnection(c.env, uid, p, claims.email ?? claims.preferred_username ?? "", t.refresh_token);
    await queueSync(c.env, uid);
    return back("connected");
  } catch (err) {
    console.warn("calendar connect failed", p, String(err));
    return back(err instanceof CalendarError && err.reconnect ? "expired" : "failed");
  }
});

r.post("/calendar/sync", async (c) => {
  await run(c.env.DB, "UPDATE calendar_connections SET dirty = 1 WHERE user_id = ?", c.get("user").id);
  await queueSync(c.env, c.get("user").id);
  return c.json({ ok: true });
});

r.delete("/calendar/:provider", async (c) => c.json({ removed: await disconnect(c.env, c.get("user").id, providerOf(c.env, c.req.param("provider"))) }));

export default r;
