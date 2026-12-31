// WebSocket client for Durable Object rooms with auto-reconnect + keepalive.
import { useEffect, useRef, useState } from "react";
import type { PresenceEntry, RealtimeEvent } from "../../shared/types";

type Handler = (e: RealtimeEvent & Record<string, unknown>) => void;

export function useRoom(path: string | null, onEvent: Handler) {
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const wsRef = useRef<WebSocket | null>(null);
  const [connected, setConnected] = useState(false);
  const [presence, setPresence] = useState<PresenceEntry[]>([]);

  useEffect(() => {
    if (!path) return;
    let stopped = false;
    let retry = 0;
    let ping: ReturnType<typeof setInterval> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const ws = new WebSocket(`${proto}://${location.host}/ws/${path}`);
      wsRef.current = ws;
      ws.onopen = () => {
        retry = 0;
        setConnected(true);
        ping = setInterval(() => ws.readyState === 1 && ws.send('{"t":"ping"}'), 25000);
      };
      ws.onmessage = (m) => {
        try {
          const e = JSON.parse(m.data as string);
          if (e.t === "pong" || e.t === "hello") return;
          if (e.t === "presence") setPresence(e.users);
          handler.current(e);
        } catch {
          /* ignore */
        }
      };
      ws.onclose = () => {
        if (wsRef.current !== ws) return; // replaced or stopped
        setConnected(false);
        clearInterval(ping);
        if (!stopped) timer = setTimeout(connect, Math.min(15000, 500 * 2 ** retry++));
      };
    };
    connect();
    // After a spell in the background the socket may be dead without knowing it: start a fresh one.
    const reconnect = () => {
      const old = wsRef.current;
      wsRef.current = null;
      old?.close();
      clearInterval(ping);
      clearTimeout(timer);
      setConnected(false);
      retry = 0;
      connect();
    };
    window.addEventListener("dw:resume", reconnect);
    return () => {
      window.removeEventListener("dw:resume", reconnect);
      stopped = true;
      clearInterval(ping);
      clearTimeout(timer);
      wsRef.current?.close();
      setPresence([]);
    };
  }, [path]);

  const send = (msg: Record<string, unknown>) => {
    if (wsRef.current?.readyState === 1) wsRef.current.send(JSON.stringify(msg));
  };
  return { connected, presence, send };
}
