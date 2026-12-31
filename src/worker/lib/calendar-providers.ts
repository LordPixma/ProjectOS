// The parts of Google Calendar and Microsoft Graph that due date sync uses.
import { HTTPException } from "hono/http-exception";
import type { Env } from "../env";
import { addDays } from "../../shared/prefs";
import type { Due } from "./calendar";

const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_OAUTH = "https://oauth2.googleapis.com";
const GOOGLE_API = "https://www.googleapis.com/calendar/v3";
const MICROSOFT_AUTH = "https://login.microsoftonline.com/common/oauth2/v2.0";
const GRAPH = "https://graph.microsoft.com/v1.0";

export type ProviderId = "google" | "microsoft";

/** reconnect: it won't work again until the person signs in again. */
export class CalendarError extends Error {
  constructor(message: string, readonly reconnect = false, readonly status?: number) {
    super(message);
  }
}

export interface Tokens { access_token: string; refresh_token?: string; id_token?: string; scope?: string }

export interface Provider {
  name: string;
  keys(env: Env): { id?: string; secret?: string };
  authUrl(id: string, redirect: string, state: string, challenge: string): string;
  exchange(env: Env, code: string, redirect: string, verifier: string): Promise<Tokens>;
  refresh(env: Env, token: string): Promise<Tokens>;
  revoke?(token: string): Promise<unknown>;
  createCalendar(token: string, name: string): Promise<string>;
  hasCalendar(token: string, id: string): Promise<boolean>;
  removeCalendar(token: string, id: string): Promise<unknown>;
  /** `unique` makes a repeated create return the first event instead of a second one */
  create(token: string, cal: string, unique: string, due: Due): Promise<string>;
  update(token: string, cal: string, id: string, due: Due): Promise<unknown>;
  remove(token: string, cal: string, id: string): Promise<unknown>;
}

async function tokenRequest(url: string, form: Record<string, string | undefined>): Promise<Tokens> {
  const res = await fetch(url, { method: "POST", body: new URLSearchParams(Object.entries(form).filter((e): e is [string, string] => !!e[1])), signal: AbortSignal.timeout(20_000) });
  const body = (await res.json().catch(() => ({}))) as Tokens & { error?: string };
  if (res.ok && body.access_token) return body;
  if (body.error === "invalid_grant" || body.error === "interaction_required") throw new CalendarError("Access has ended. Connect again to carry on.", true);
  throw new CalendarError(`sign-in service answered ${res.status} ${body.error ?? ""}`);
}

/** Answers in `accept` are returned rather than thrown. */
async function call(token: string, method: string, url: string, body?: unknown, accept: number[] = []) {
  for (let tries = 0; ; tries++) {
    const res = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000) });
    const text = await res.text();
    if (res.ok || accept.includes(res.status)) return { status: res.status, data: (text ? JSON.parse(text) : {}) as Record<string, any> };
    const busy = res.status === 429 || res.status === 503 || (res.status === 403 && /rateLimitExceeded/i.test(text));
    if (!busy || tries >= 2) throw new CalendarError(`${method} answered ${res.status} ${text.slice(0, 200)}`, false, res.status);
    await new Promise((r) => setTimeout(r, Math.min(Number(res.headers.get("Retry-After")) || 2 ** tries, 15) * 1000));
  }
}

const id = encodeURIComponent;

const googleEvent = (d: Due) => ({
  summary: d.title,
  description: `${d.about}\n${d.url}`,
  start: d.at ? { dateTime: new Date(d.at).toISOString(), date: null } : { date: d.start, dateTime: null },
  end: d.at ? { dateTime: new Date(d.at + 30 * 60_000).toISOString(), date: null } : { date: addDays(d.end, 1), dateTime: null },
  transparency: "transparent", // a due date doesn't make anyone busy
  reminders: { useDefault: false }, // this app does the reminding
  source: d.url.startsWith("https:") ? { title: "ProjectOS", url: d.url } : undefined,
});

const google: Provider = {
  name: "Google Calendar",
  keys: (env) => ({ id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET }),
  // app.created reaches only the calendars this app made, never the person's own
  authUrl: (client, redirect, state, challenge) => `${GOOGLE_AUTH}?${new URLSearchParams({ client_id: client, redirect_uri: redirect, response_type: "code", scope: "openid email https://www.googleapis.com/auth/calendar.app.created", access_type: "offline", prompt: "consent", state, code_challenge: challenge, code_challenge_method: "S256" })}`,
  exchange: (env, code, redirect, verifier) => tokenRequest(`${GOOGLE_OAUTH}/token`, { grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: verifier, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET }),
  refresh: (env, token) => tokenRequest(`${GOOGLE_OAUTH}/token`, { grant_type: "refresh_token", refresh_token: token, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET }),
  revoke: (token) => fetch(`${GOOGLE_OAUTH}/revoke`, { method: "POST", body: new URLSearchParams({ token }) }),
  createCalendar: async (t, name) => (await call(t, "POST", `${GOOGLE_API}/calendars`, { summary: name, description: `Due dates from ${name}. Changes made here aren't sent back.` })).data.id,
  hasCalendar: async (t, cal) => (await call(t, "GET", `${GOOGLE_API}/calendars/${id(cal)}`, undefined, [404, 410])).status < 400,
  removeCalendar: (t, cal) => call(t, "DELETE", `${GOOGLE_API}/calendars/${id(cal)}`, undefined, [404, 410]),
  create: async (t, cal, unique, due) => {
    const url = `${GOOGLE_API}/calendars/${id(cal)}/events`;
    // Google takes our own id, made of the characters 0-9 and a-v
    const event = [...unique].map((ch) => ch.charCodeAt(0).toString(16)).join("");
    const r = await call(t, "POST", url, JSON.parse(JSON.stringify({ id: event, ...googleEvent(due) }, (_, v) => v ?? undefined)), [409]);
    if (r.status === 409) await call(t, "PATCH", `${url}/${event}`, { ...googleEvent(due), status: "confirmed" });
    return event;
  },
  update: (t, cal, event, due) => call(t, "PATCH", `${GOOGLE_API}/calendars/${id(cal)}/events/${id(event)}`, googleEvent(due), [404, 410]),
  remove: (t, cal, event) => call(t, "DELETE", `${GOOGLE_API}/calendars/${id(cal)}/events/${id(event)}`, undefined, [404, 410]),
};

const outlookTime = (t: string) => ({ dateTime: t, timeZone: "UTC" });
const outlookEvent = (d: Due) => ({
  subject: d.title,
  body: { contentType: "text", content: `${d.about}\n${d.url}` },
  isAllDay: !d.at,
  start: outlookTime(d.at ? new Date(d.at).toISOString().slice(0, 19) : `${d.start}T00:00:00`),
  end: outlookTime(d.at ? new Date(d.at + 30 * 60_000).toISOString().slice(0, 19) : `${addDays(d.end, 1)}T00:00:00`),
  showAs: "free",
  isReminderOn: false,
});

const MS_SCOPE = "openid email offline_access Calendars.ReadWrite";
const microsoft: Provider = {
  name: "Outlook",
  keys: (env) => ({ id: env.MICROSOFT_CLIENT_ID, secret: env.MICROSOFT_CLIENT_SECRET }),
  authUrl: (client, redirect, state, challenge) => `${MICROSOFT_AUTH}/authorize?${new URLSearchParams({ client_id: client, redirect_uri: redirect, response_type: "code", scope: MS_SCOPE, prompt: "select_account", state, code_challenge: challenge, code_challenge_method: "S256" })}`,
  exchange: (env, code, redirect, verifier) => tokenRequest(`${MICROSOFT_AUTH}/token`, { grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: verifier, client_id: env.MICROSOFT_CLIENT_ID, client_secret: env.MICROSOFT_CLIENT_SECRET, scope: MS_SCOPE }),
  refresh: (env, token) => tokenRequest(`${MICROSOFT_AUTH}/token`, { grant_type: "refresh_token", refresh_token: token, client_id: env.MICROSOFT_CLIENT_ID, client_secret: env.MICROSOFT_CLIENT_SECRET, scope: MS_SCOPE }),
  createCalendar: async (t, name) => {
    const r = await call(t, "POST", `${GRAPH}/me/calendars`, { name }, [409]);
    // the name is taken, for example by a calendar from an earlier connection
    return r.status === 409 ? (await call(t, "POST", `${GRAPH}/me/calendars`, { name: `${name} due dates ${new Date().toISOString().slice(0, 16).replace("T", " ").replace(":", ".")}` })).data.id : r.data.id;
  },
  hasCalendar: async (t, cal) => (await call(t, "GET", `${GRAPH}/me/calendars/${id(cal)}`, undefined, [404])).status < 400,
  removeCalendar: (t, cal) => call(t, "DELETE", `${GRAPH}/me/calendars/${id(cal)}`, undefined, [404]),
  create: async (t, cal, unique, due) => (await call(t, "POST", `${GRAPH}/me/calendars/${id(cal)}/events`, { ...outlookEvent(due), transactionId: unique })).data.id,
  update: (t, _cal, event, due) => call(t, "PATCH", `${GRAPH}/me/events/${id(event)}`, outlookEvent(due), [404]),
  remove: (t, _cal, event) => call(t, "DELETE", `${GRAPH}/me/events/${id(event)}`, undefined, [404]),
};

export const PROVIDERS: Record<ProviderId, Provider> = { google, microsoft };
export const configured = (env: Env, p: ProviderId) => !!(PROVIDERS[p].keys(env).id && PROVIDERS[p].keys(env).secret);

export function providerOf(env: Env, raw: string): ProviderId {
  if ((raw !== "google" && raw !== "microsoft") || !configured(env, raw)) throw new HTTPException(404, { message: "That calendar service isn't set up here" });
  return raw;
}

// Refresh tokens are encrypted with a key made from the provider's client secret, so the database alone is no use to anyone.
async function tokenKey(env: Env, p: ProviderId) {
  const raw = await crypto.subtle.importKey("raw", new TextEncoder().encode(PROVIDERS[p].keys(env).secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: new TextEncoder().encode("calendar refresh token") }, raw, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function seal(env: Env, p: ProviderId, text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return `${b64(iv)}.${b64(new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await tokenKey(env, p), new TextEncoder().encode(text))))}`;
}

export async function open(env: Env, p: ProviderId, sealed: string) {
  const [iv, data] = sealed.split(".");
  try {
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await tokenKey(env, p), unb64(data)));
  } catch {
    throw new CalendarError("The sign-in settings changed. Connect again to carry on.", true);
  }
}
