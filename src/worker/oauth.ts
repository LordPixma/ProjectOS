// "Connect to Claude": OAuth sign-in for the MCP connector at /mcp.
// The library issues and stores tokens (in KV); this file is the consent page plus the list of connected apps.
import { Hono } from "hono";
import { AuthorizationError, type ConsentDescription, type GrantSummary } from "@cloudflare/workers-oauth-provider";
import type { AppEnv, AuthUser, Env } from "./env";
import { requireSession, resolveUser } from "./lib/auth";

// Permission names from before the app was renamed. Changing them would disconnect every connected app.
export const SCOPE_READ = "daywin:read";
export const SCOPE_WRITE = "daywin:write";

export interface McpProps {
  userId: string;
  scope: string[];
}

export const appOrigin = (env: Env) => new URL(env.APP_URL || "http://localhost:5173").origin;

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

const page = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><link rel="icon" href="/favicon.svg">
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;color:#e8edf7;font:14px/1.55 Inter,ui-sans-serif,system-ui,sans-serif;
 background:radial-gradient(700px 420px at 12% -8%,rgba(34,211,238,.16),transparent),radial-gradient(760px 480px at 100% 108%,rgba(168,85,247,.18),transparent),#070b16}
main{width:100%;max-width:440px;background:#0e1527;border:1px solid #26324f;border-radius:18px;padding:28px;box-shadow:0 24px 60px rgba(0,0,0,.45)}
.brand{display:flex;align-items:center;gap:10px;font-weight:600;font-size:16px}.brand img{width:28px;height:28px}
h1{font-size:21px;line-height:1.3;margin:22px 0 6px;letter-spacing:-.01em;overflow-wrap:anywhere}p{margin:0 0 14px;color:#a3aec6}strong{color:#e8edf7;overflow-wrap:anywhere}
fieldset{border:0;padding:0;margin:18px 0;display:grid;gap:10px}legend{padding:0;margin-bottom:8px;font-weight:600}
label{display:flex;gap:12px;border:1px solid #26324f;background:#121a2f;border-radius:12px;padding:12px 14px;cursor:pointer}
label:has(input:checked){border-color:#4f86ff;background:#14264a}label span{color:#a3aec6;font-size:13px}label b{display:block;color:#e8edf7;font-size:14px}
input{accent-color:#4f86ff;margin-top:4px}.warn{border:1px solid rgba(251,191,77,.4);background:rgba(251,191,77,.09);color:#fbd68a;border-radius:12px;padding:10px 14px}
.row{display:flex;gap:10px;margin-top:20px}button,.btn{flex:1;height:42px;border-radius:10px;font:600 14px Inter,system-ui,sans-serif;cursor:pointer;border:1px solid #26324f;background:#121a2f;color:#e8edf7;text-decoration:none;display:flex;align-items:center;justify-content:center}
button.go{border:0;color:#fff;background:linear-gradient(135deg,#0ea5c6 0%,#3f74f0 55%,#8b45e0 100%)}:focus-visible{outline:2px solid #22d3ee;outline-offset:2px}
small{display:block;margin-top:18px;color:#8b98b5;font-size:12.5px}a{color:#7fa8ff}
</style></head><body><main><div class="brand"><img src="/favicon.svg" alt="">ProjectOS</div>${body}</main></body></html>`;

function consentHtml(d: ConsentDescription, handle: string, user: AuthUser) {
  const name = esc(d.clientName || "An app");
  return page(
    `Connect ${d.clientName || "app"} to ProjectOS`,
    `<h1>Connect ${name} to your ProjectOS account?</h1>
<p>Signed in as <strong>${esc(user.email)}</strong>. Access will be sent to <strong>${esc(d.redirectHost)}</strong>.</p>
${d.redirectIsLoopback ? `<p class="warn">This sends access to an app on this computer. Continue only if you just started connecting from it.</p>` : ""}
<form method="post" action="/oauth/authorize">
<input type="hidden" name="handle" value="${esc(handle)}"><input type="hidden" name="user" value="${esc(user.id)}">
<fieldset><legend>What it can do</legend>
<label><input type="radio" name="access" value="write" checked><span><b>Read and edit</b>See everything you can see, and create or change boards, items, comments and docs as you.</span></label>
<label><input type="radio" name="access" value="read"><span><b>Read only</b>See everything you can see, but change nothing.</span></label>
</fieldset>
<div class="row"><button name="decision" value="deny">Cancel</button><button class="go" name="decision" value="approve">Connect</button></div>
</form>
<small>The app's name is chosen by the app, so check that you started this yourself. You can disconnect it at any time in My account → Connect to Claude.</small>`,
  );
}

const errorHtml = (message: string) =>
  page("Couldn't connect", `<h1>Couldn't connect</h1><p>${esc(message)}</p><p>Go back to the app you were connecting and start again.</p><div class="row"><a class="btn" href="/">Open ProjectOS</a></div>`);

const html = (body: string, status = 200, headers = new Headers()) => {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  return new Response(body, { status, headers });
};

export const oauthPages = new Hono<AppEnv>();

// only a person signed in on this page can approve an app, never an API token
oauthPages.use("*", async (c, next) => (c.req.header("Authorization") ? html(errorHtml("Open this page in your browser while signed in to ProjectOS."), 403) : next()));

oauthPages.onError((err, c) => {
  if (err instanceof AuthorizationError) return err.redirectTo ? c.redirect(err.redirectTo) : html(errorHtml(err.description), 400);
  console.error("oauth page failed", err);
  return html(errorHtml("Something went wrong on our side."), 500);
});

oauthPages.get("/authorize", async (c) => {
  const oauth = c.env.OAUTH_PROVIDER;
  const request = await oauth.parseAuthRequest(c.req.raw);
  const user = await resolveUser(c);
  if (!user) {
    const url = new URL(c.req.url);
    return c.redirect(`/login?next=${encodeURIComponent(url.pathname + url.search)}`);
  }
  const details = await oauth.describeConsent(request);
  const consent = await oauth.beginConsent(request);
  return html(consentHtml(details, consent.handle, user), 200, consent.headers);
});

oauthPages.post("/authorize", async (c) => {
  const oauth = c.env.OAUTH_PROVIDER;
  const form = await c.req.formData();
  const handle = String(form.get("handle") ?? "");
  if (form.get("decision") !== "approve") {
    const denied = await oauth.denyConsent(c.req.raw, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  const user = await resolveUser(c);
  // the account must still be the one named on the page the user approved
  if (!user || user.id !== form.get("user")) return html(errorHtml("You're signed in to a different account than when this page opened."), 400);
  const scope = form.get("access") === "write" ? [SCOPE_READ, SCOPE_WRITE] : [SCOPE_READ];
  const approved = await oauth.approveConsent(c.req.raw, handle, { scope });
  const details = await oauth.describeConsent(approved.request);
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request,
    userId: user.id,
    metadata: { name: details.clientName, host: details.redirectHost },
    scope,
    props: { userId: user.id, scope } satisfies McpProps,
  });
  approved.headers.set("Location", redirectTo);
  return new Response(null, { status: 302, headers: approved.headers });
});

// ---- Connected apps (My account) ----
async function userGrants(env: Env, userId: string) {
  const out: GrantSummary[] = [];
  let cursor: string | undefined;
  do {
    const p = await env.OAUTH_PROVIDER.listUserGrants(userId, { cursor });
    out.push(...p.items);
    cursor = p.cursor;
  } while (cursor);
  return out;
}

export async function revokeAllGrants(env: Env, userId: string) {
  for (const g of await userGrants(env, userId)) await env.OAUTH_PROVIDER.revokeGrant(g.id, userId);
}

export const connections = new Hono<AppEnv>();
connections.use("*", requireSession);

connections.get("/", async (c) => {
  const grants = await userGrants(c.env, c.get("user").id);
  return c.json({
    url: `${appOrigin(c.env)}/mcp`,
    apps: grants
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((g) => ({ id: g.id, name: g.metadata?.name ?? "App", host: g.metadata?.host ?? "", canEdit: g.scope.includes(SCOPE_WRITE), connected_at: g.createdAt * 1000 })),
  });
});

connections.delete("/:id", async (c) => {
  await c.env.OAUTH_PROVIDER.revokeGrant(c.req.param("id"), c.get("user").id);
  return c.json({ ok: true });
});
