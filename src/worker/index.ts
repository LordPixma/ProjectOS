import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import type { AppEnv, Env } from "./env";
import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { actAs, requireAuth, resolveUser } from "./lib/auth";
import { appOrigin, oauthPages, SCOPE_READ, SCOPE_WRITE, type McpProps } from "./oauth";
import { handleMcp } from "./mcp";
import type { Dispatch } from "./lib/plain";
import { requireBoard, requireWorkspace } from "./lib/perms";
import { Conflict, first } from "./lib/db";
import authRoutes from "./routes/auth";
import workspaceRoutes from "./routes/workspaces";
import boardRoutes from "./routes/boards";
import importRoutes from "./routes/import";
import itemRoutes from "./routes/items";
import timeRoutes from "./routes/time";
import calendarRoutes from "./routes/calendar";
import fileRoutes from "./routes/files";
import miscRoutes from "./routes/misc";
import aiRoutes from "./routes/ai";
import automationRoutes from "./routes/automations";
import contentRoutes from "./routes/content";
import publicRoutes from "./routes/public";
import { apiV1 } from "./routes/v1";
import { handleQueue, handleScheduled } from "./background";
import type { DomainEvent } from "../shared/types";

export { RealtimeRoom } from "./realtime";
export { AutomationWorkflow } from "./background";

const app = new Hono<AppEnv>();

app.use("/api/*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
});

app.onError((err, c) => {
  if (err instanceof Conflict) return c.json({ error: err.message, current: err.current }, 409);
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  if (err instanceof ZodError) return c.json({ error: "Invalid input", issues: err.issues.slice(0, 5) }, 400);
  console.error(err);
  return c.json({ error: "Something went wrong" }, 500);
});

app.get("/api/health", (c) => c.json({ ok: true, app: c.env.APP_NAME }));

// Public (no auth)
app.route("/api/auth", authRoutes);
app.route("/api/public", publicRoutes);

// Public API: its own token check, errors and CORS. It and the MCP connector run on the routes below.
const dispatchTo = (env: Env, ctx: ExecutionContext): Dispatch => async (req, user) => {
  actAs(req, user);
  return app.fetch(req, env, ctx);
};
app.route("/api/v1", apiV1((c) => dispatchTo(c.env, c.executionCtx as ExecutionContext)));

// Everything else requires a user
app.use("/api/*", requireAuth);
app.use("/api/*", async (c, next) => {
  const { success } = await c.env.API_LIMITER.limit({ key: c.get("user").id }).catch(() => ({ success: true }));
  if (!success) throw new HTTPException(429, { message: "Rate limit exceeded" });
  await next();
});
app.route("/api/workspaces", workspaceRoutes);
app.route("/api/boards", boardRoutes);
app.route("/api", importRoutes);
app.route("/api", timeRoutes);
app.route("/api", calendarRoutes);
app.route("/api/items", itemRoutes);
app.route("/api/files", fileRoutes);
app.route("/api/ai", aiRoutes);
app.route("/api", automationRoutes);
app.route("/api", contentRoutes);
app.route("/api", miscRoutes);

app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

// ---- Connector sign-in page (tokens and registration are handled by the OAuth layer below) ----
app.route("/oauth", oauthPages);

// ---- Realtime websockets → Durable Objects ---------------------------------
app.get("/ws/:kind/:id?", async (c) => {
  if (c.req.header("Upgrade") !== "websocket") return c.text("Expected websocket", 426);
  const user = await resolveUser(c);
  if (!user) return c.text("Unauthorized", 401);
  const kind = c.req.param("kind");
  const id = c.req.param("id");
  let room: string;
  if (kind === "board" && id) {
    await requireBoard(c.env, id, user.id);
    room = `board:${id}`;
  } else if (kind === "doc" && id) {
    const d = await first<{ workspace_id: string }>(c.env.DB, "SELECT workspace_id FROM docs WHERE id = ?", id);
    if (!d) return c.text("Not found", 404);
    await requireWorkspace(c.env, d.workspace_id, user.id);
    room = `doc:${id}`;
  } else if (kind === "user") {
    room = `user:${user.id}`;
  } else return c.text("Unknown room", 404);
  const stub = c.env.ROOMS.get(c.env.ROOMS.idFromName(room));
  const headers = new Headers(c.req.raw.headers);
  headers.set("X-User-Id", user.id);
  headers.set("X-User-Name", encodeURIComponent(user.name));
  headers.set("X-User-Color", user.color);
  return stub.fetch(new Request(c.req.url, { headers }));
});

// ---- MCP connector -----------------------------------------------------------
// The OAuth layer sits in front of the app: it serves discovery, client registration and tokens,
// lets only valid tokens reach /mcp, and passes everything else to the app unchanged.
let provider: OAuthProvider<Env> | undefined;
const oauthProvider = (env: Env) =>
  (provider ??= new OAuthProvider<Env>({
    apiRoute: "/mcp",
    apiHandler: {
      fetch: (req, env, ctx) =>
        handleMcp(req, env, (ctx as unknown as { props: McpProps }).props, dispatchTo(env, ctx)),
    },
    defaultHandler: { fetch: (req, env, ctx) => app.fetch(req, env, ctx) },
    authorizeEndpoint: "/oauth/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    scopesSupported: [SCOPE_READ, SCOPE_WRITE],
    refreshTokenIdleTTL: 90 * 86400, // stays connected while it's used at least every 90 days
    resourceMetadata: { resource: `${appOrigin(env)}/mcp`, authorization_servers: [appOrigin(env)], scopes_supported: [SCOPE_READ, SCOPE_WRITE], resource_name: "ProjectOS" },
  }));

export default {
  fetch: async (req: Request, env: Env, ctx: ExecutionContext) => {
    // registration is open to anyone by design, so cap how fast one address can fill storage
    if (req.method === "POST" && new URL(req.url).pathname === "/oauth/register") {
      const { success } = await env.AUTH_LIMITER.limit({ key: `oauth-register:${req.headers.get("CF-Connecting-IP") ?? "local"}` }).catch(() => ({ success: true }));
      if (!success) return Response.json({ error: "temporarily_unavailable", error_description: "Too many registrations, try again in a minute" }, { status: 429 });
    }
    return oauthProvider(env).fetch(req, env, ctx);
  },
  queue: (batch: MessageBatch<DomainEvent>, env: Env, ctx: ExecutionContext) => handleQueue(batch, env, ctx),
  scheduled: (controller: ScheduledController, env: Env, ctx: ExecutionContext) => handleScheduled(controller, env, ctx),
} satisfies ExportedHandler<Env, DomainEvent>;
