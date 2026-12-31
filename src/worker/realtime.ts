// RealtimeRoom — one Durable Object per room ("board:<id>", "user:<id>", "doc:<id>").
// Uses the WebSocket Hibernation API so idle rooms cost nothing while sockets stay open.
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import type { PresenceEntry, RealtimeEvent } from "../shared/types";

interface Attachment extends PresenceEntry {
  joinedAt: number;
}

export class RealtimeRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answer keep-alive pings without waking the object.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected websocket", { status: 426 });
    const userId = request.headers.get("X-User-Id");
    if (!userId) return new Response("Unauthorized", { status: 401 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const att: Attachment = {
      userId,
      name: decodeURIComponent(request.headers.get("X-User-Name") ?? "Someone"),
      color: request.headers.get("X-User-Color") ?? "#579bfc",
      connId: crypto.randomUUID(),
      itemId: null,
      joinedAt: Date.now(),
    };
    this.ctx.acceptWebSocket(server, [userId]);
    server.serializeAttachment(att);
    server.send(JSON.stringify({ t: "hello", connId: att.connId }));
    this.broadcastPresence();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== "string") return;
    let msg: { t?: string; itemId?: string | null; [k: string]: unknown };
    try {
      msg = JSON.parse(message);
    } catch {
      return;
    }
    const att = ws.deserializeAttachment() as Attachment;
    if (msg.t === "presence") {
      att.itemId = (msg.itemId as string | null) ?? null;
      ws.serializeAttachment(att);
      this.broadcastPresence();
    } else if (msg.t === "typing" || msg.t === "cursor") {
      // ephemeral peer-to-peer signals (typing indicators, doc cursors)
      this.send({ ...msg, userId: att.userId, name: att.name, color: att.color } as unknown as RealtimeEvent, ws);
    }
  }

  async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code, "bye");
    } catch {
      /* already closed */
    }
    this.broadcastPresence(ws);
  }

  async webSocketError(ws: WebSocket) {
    this.broadcastPresence(ws);
  }

  /** RPC: fan an event out to every connected client. */
  async broadcast(event: RealtimeEvent): Promise<number> {
    return this.send(event);
  }

  /** RPC: close someone's connections after their access changed. They reconnect only if they still have access. */
  async drop(userId: string) {
    for (const ws of this.ctx.getWebSockets(userId)) ws.close(1000, "access changed");
  }

  /** RPC: who is here right now. */
  async presence(): Promise<PresenceEntry[]> {
    return this.presenceList();
  }

  private presenceList(exclude?: WebSocket): PresenceEntry[] {
    return this.ctx
      .getWebSockets()
      .filter((ws) => ws !== exclude && ws.readyState === WebSocket.OPEN)
      .map((ws) => {
        const a = ws.deserializeAttachment() as Attachment;
        return { userId: a.userId, name: a.name, color: a.color, itemId: a.itemId, connId: a.connId };
      });
  }

  private broadcastPresence(exclude?: WebSocket) {
    this.send({ t: "presence", users: this.presenceList(exclude) }, exclude);
  }

  private send(event: RealtimeEvent, exclude?: WebSocket) {
    const data = JSON.stringify(event);
    let n = 0;
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      try {
        ws.send(data);
        n++;
      } catch {
        /* socket closing */
      }
    }
    return n;
  }
}

export async function dropLive(env: Env, rooms: string[], userId: string) {
  await Promise.all(rooms.map((room) => env.ROOMS.get(env.ROOMS.idFromName(room)).drop(userId).catch(() => undefined)));
}

/** Fire-and-forget publish helper used by API routes and background jobs. */
export function publish(env: Env, room: string, event: RealtimeEvent) {
  const stub = env.ROOMS.get(env.ROOMS.idFromName(room));
  return stub.broadcast(event).catch((e: unknown) => console.warn("realtime publish failed", room, e));
}
