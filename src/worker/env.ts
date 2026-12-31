import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { RealtimeRoom } from "./realtime";

export interface Env {
  APP_NAME: string;
  EMAIL_FROM: string;
  AI_TEXT_MODEL: string;
  AI_EMBED_MODEL: string;
  AI_GATEWAY_ID: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  TURNSTILE_SITE_KEY: string;
  TURNSTILE_SECRET?: string; // secret
  APP_URL?: string;
  VAPID_KEY?: string; // secret: P-256 private key (JWK) that signs push notifications
  // due dates in Google Calendar and Outlook; each is hidden until both of its values are set
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string; // secret
  MICROSOFT_CLIENT_ID?: string;
  MICROSOFT_CLIENT_SECRET?: string; // secret

  ASSETS: Fetcher;
  DB: D1Database;
  KV: KVNamespace;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers; // added to env by the OAuth layer, not a binding
  FILES: R2Bucket;
  ROOMS: DurableObjectNamespace<RealtimeRoom>;
  EVENTS: Queue<import("../shared/types").DomainEvent>;
  AUTOMATION_WORKFLOW: Workflow<AutomationParams>;
  AI: Ai;
  VECTORS: VectorizeIndex;
  ANALYTICS: AnalyticsEngineDataset;
  AUTH_LIMITER: RateLimit;
  API_LIMITER: RateLimit;
  EMAIL: SendEmail;
}

export interface AutomationParams {
  automationId: string;
  boardId: string;
  itemId?: string | null;
  event?: import("../shared/types").DomainEvent;
  runId: string;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  color: string;
}

export type AppEnv = { Bindings: Env; Variables: { user: AuthUser; requestId: string; access?: "read" | "full" } };
