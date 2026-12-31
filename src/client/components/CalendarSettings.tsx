// Account → Calendar: due dates in the person's own calendar.
import { useCallback, useEffect, useState } from "react";
import { CalendarDays, Copy, RefreshCw, TriangleAlert } from "lucide-react";
import { useSearchParams } from "react-router";
import { api } from "../lib/api";
import { useApp } from "../lib/app";
import { toast, toastError } from "../lib/toast";
import { timeAgo } from "../lib/util";
import { Spinner, confirmDialog } from "./ui";

interface Connection { email: string; error: string | null; synced_at: number | null }
interface State { feed: string | null; providers: { id: "google" | "microsoft"; name: string; connection: Connection | null }[] }

const RESULTS: Record<string, [string, "success" | "error"]> = {
  connected: ["Connected. Your due dates will appear in a minute or two.", "success"],
  cancelled: ["Nothing was connected.", "error"],
  permission: ["Calendar access wasn't given. Connect again and leave the calendar permission ticked.", "error"],
  expired: ["That sign-in took too long. Try again.", "error"],
  failed: ["The calendar couldn't be connected. Try again in a moment.", "error"],
};

export function CalendarSettings() {
  const { config } = useApp();
  const app = config?.appName ?? "ProjectOS";
  const [params, setParams] = useSearchParams();
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  const load = useCallback(() => api.get<State>("/calendar").then(setState).catch(toastError), []);
  useEffect(() => { load(); }, [load]);
  const result = params.get("result");
  useEffect(() => {
    if (!result) return;
    const [text, kind] = RESULTS[result] ?? RESULTS.failed;
    toast(text, { kind });
    setParams({ tab: "calendar" }, { replace: true });
  }, [result, setParams]);
  // the first copy takes a moment, so look again until it's there
  const waiting = state?.providers.some((p) => p.connection && !p.connection.synced_at && !p.connection.error);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [waiting, load]);

  const act = async (id: string, f: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await f();
      await load();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const connect = async (id: string) => {
    setBusy(id);
    try {
      window.location.href = (await api.post<{ url: string }>(`/calendar/connect/${id}`, { timezone })).url;
    } catch (e) {
      toastError(e);
      setBusy(null);
    }
  };

  if (!state) return <Spinner size={22} />;
  const webcal = state.feed?.replace(/^https?:/, "webcal:") ?? "";
  return (
    <div className="space-y-6">
      <p className="text-sm text-fg-2">See the due dates of everything assigned to you in your own calendar. Changes go one way: moving an event in your calendar doesn't change it in {app}.</p>
      {state.providers.map((p) => {
        const c = p.connection;
        return (
          <div key={p.id} className="card p-4 flex flex-wrap items-center gap-x-4 gap-y-3">
            <CalendarDays size={20} className="text-primary shrink-0" />
            <div className="flex-1 min-w-[200px]">
              <div className="font-semibold text-sm">{p.name}</div>
              {c?.error ? (
                <div className="text-xs text-danger flex items-start gap-1.5 mt-0.5"><TriangleAlert size={13} className="shrink-0 mt-0.5" /> {c.error}</div>
              ) : (
                <div className="text-xs text-fg-3 mt-0.5">{c ? `${c.email ? `${c.email} · ` : ""}${c.synced_at ? `updated ${timeAgo(c.synced_at).replace(/^(\d+\w)$/, "$1 ago")}` : "copying your due dates…"}` : `Adds a separate “${app}” calendar and keeps it up to date within a minute or so.`}</div>
              )}
            </div>
            {c && !c.error && <button className="btn-ghost btn-sm" disabled={!!busy} onClick={() => act(`${p.id}-sync`, () => api.post("/calendar/sync", {}))}><RefreshCw size={14} className={busy === `${p.id}-sync` ? "animate-spin" : ""} /> Update now</button>}
            {(!c || c.error) && <button className="btn-primary btn-sm" disabled={!!busy} onClick={() => connect(p.id)}>{busy === p.id && <Spinner size={13} className="text-white" />} {c ? "Connect again" : "Connect"}</button>}
            {c && (
              <button className="btn-outline btn-sm" disabled={!!busy} onClick={async () => {
                if (!(await confirmDialog(`Disconnect ${p.name}? The “${app}” calendar it added is removed. Your other calendars and your items stay as they are.`, { danger: true, ok: "Disconnect" }))) return;
                act(p.id, async () => {
                  const r = await api.del<{ removed: boolean }>(`/calendar/${p.id}`);
                  toast(r.removed ? `${p.name} disconnected` : `Disconnected. The “${app}” calendar couldn't be removed, so delete it in ${p.name}.`);
                });
              }}>Disconnect</button>
            )}
          </div>
        );
      })}
      <div className="card p-4 space-y-3">
        <div>
          <div className="font-semibold text-sm">Any calendar app</div>
          <div className="text-xs text-fg-3 mt-0.5">Subscribe with a private address in Apple Calendar, Google Calendar, Outlook and others. The app decides how often it looks for changes: Apple can check hourly, Google and Outlook can take up to a day.</div>
        </div>
        {!state.feed ? (
          <button className="btn-outline btn-sm" disabled={!!busy} onClick={() => act("feed", () => api.post("/calendar/feed", { timezone }))}>Create my address</button>
        ) : (
          <>
            <div className="flex gap-2">
              <input className="input font-mono text-xs min-w-0" readOnly aria-label="Calendar address" value={state.feed} onFocus={(e) => e.target.select()} />
              <button className="btn-outline shrink-0" onClick={() => navigator.clipboard.writeText(state.feed!).then(() => toast("Address copied", { icon: "🔗" }), toastError)}><Copy size={14} /> Copy</button>
            </div>
            <div className="flex flex-wrap gap-2">
              <a className="btn-outline btn-sm" href={webcal}>Apple Calendar</a>
              <a className="btn-outline btn-sm" target="_blank" rel="noreferrer" href={`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`}>Google Calendar</a>
              <a className="btn-outline btn-sm" target="_blank" rel="noreferrer" href={`https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(state.feed)}&name=${encodeURIComponent(app)}`}>Outlook.com</a>
              <a className="btn-outline btn-sm" target="_blank" rel="noreferrer" href={`https://outlook.office.com/calendar/0/addfromweb?url=${encodeURIComponent(state.feed)}&name=${encodeURIComponent(app)}`}>Outlook for work</a>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-3">
              <span>Anyone with this address can see your due dates, so keep it to yourself.</span>
              <button className="text-primary hover:underline" disabled={!!busy} onClick={async () => (await confirmDialog("Create a new address? Calendars using the current one stop updating.", { ok: "Create new address" })) && act("feed", () => api.post("/calendar/feed", { timezone }))}>Create a new one</button>
              <button className="text-danger hover:underline" disabled={!!busy} onClick={() => act("feed", () => api.del("/calendar/feed"))}>Turn off</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
