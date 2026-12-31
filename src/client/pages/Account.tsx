// Personal account: profile, avatar, preferences, password, API tokens.
import { useEffect, useRef, useState } from "react";
import { Copy, KeyRound, Plug, Trash2, Upload, Sun, Moon, Monitor } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { DIGEST_DEFAULT, QUIET_DEFAULT, type NotificationPrefs } from "../../shared/prefs";
import { CalendarSettings } from "../components/CalendarSettings";
import { PushSettings } from "../components/PushSettings";
import { useApp } from "../lib/app";
import { api } from "../lib/api";
import { toast, toastError } from "../lib/toast";
import { cn, timeAgo } from "../lib/util";
import { Avatar, ColorGrid, Spinner, Switch, Tabs, confirmDialog } from "../components/ui";

type Tab = "profile" | "preferences" | "calendar" | "security" | "claude" | "api";

export default function Account() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") as Tab) || "profile";
  const setTab = (t: Tab) => setParams({ tab: t }, { replace: true });
  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-[760px] mx-auto px-4 sm:px-8 py-8">
        <h1 className="text-2xl font-semibold mb-6">My account</h1>
        <Tabs className="mb-6 overflow-x-auto" value={tab} onChange={setTab} tabs={[{ id: "profile", label: "Profile" }, { id: "preferences", label: "Preferences" }, { id: "calendar", label: "Calendar" }, { id: "security", label: "Password" }, { id: "claude", label: "Connect to Claude" }, { id: "api", label: "API tokens" }]} />
        {tab === "profile" && <Profile />}
        {tab === "preferences" && <Preferences />}
        {tab === "calendar" && <CalendarSettings />}
        {tab === "security" && <Security />}
        {tab === "claude" && <Connections />}
        {tab === "api" && <Tokens />}
      </div>
    </div>
  );
}

function Profile() {
  const { me, refreshMe, refreshMembers } = useApp();
  const [name, setName] = useState(me!.name);
  const [title, setTitle] = useState(me!.title ?? "");
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const save = async (p: object) => {
    try {
      await api.patch("/auth/me", p);
      await refreshMe();
      refreshMembers();
      toast("Profile updated", { icon: "✅" });
    } catch (e) {
      toastError(e);
    }
  };
  const upload = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    const fd = new FormData();
    fd.append("file", f);
    try {
      await api.upload("/auth/me/avatar", fd);
      await refreshMe();
      refreshMembers();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-4">
        <Avatar user={me} size={72} />
        <div>
          <button className="btn-outline" onClick={() => file.current?.click()} disabled={busy}>{busy ? <Spinner size={15} /> : <Upload size={15} />} Upload photo</button>
          <input ref={file} type="file" accept="image/*" hidden onChange={(e) => upload(e.target.files?.[0])} />
          <div className="text-xs text-fg-3 mt-1">Stored in R2. PNG, JPG or GIF.</div>
        </div>
      </div>
      <label className="block"><span className="label">Full name</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="block"><span className="label">Title</span><input className="input" placeholder="e.g. Product designer" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <label className="block"><span className="label">Email</span><input className="input" value={me!.email} disabled /></label>
      <div><span className="label">Avatar colour</span><ColorGrid value={me!.color} onChange={(c) => save({ color: c })} /></div>
      <button className="btn-primary" onClick={() => save({ name, title })}>Save</button>
    </div>
  );
}

function Preferences() {
  const { me, refreshMe, config } = useApp();
  const set = async (settings: object) => {
    try {
      await api.patch("/auth/me", { settings });
      await refreshMe();
    } catch (e) {
      toastError(e);
    }
  };
  const theme = me?.settings?.theme ?? "dark";
  return (
    <div className="space-y-6">
      <div>
        <span className="label">Theme</span>
        <div className="flex gap-2">
          {([["light", <Sun size={16} />, "Light"], ["dark", <Moon size={16} />, "Dark"], ["system", <Monitor size={16} />, "System"]] as const).map(([id, icon, label]) => (
            <button key={id} onClick={() => set({ theme: id })} className={cn("card px-4 py-3 flex items-center gap-2 text-sm", theme === id && "border-primary bg-primary-soft")}>{icon}{label}</button>
          ))}
        </div>
      </div>
      <div className="card p-4 space-y-3">
        <Switch checked={me?.settings?.emailNotifications !== false} onChange={(v) => set({ emailNotifications: v })} label="Email me about mentions, assignments and due dates" />
        {!config?.emailEnabled && <div className="text-xs text-fg-3">Email delivery isn't configured on this deployment yet (Cloudflare Email Service). In-app notifications still work.</div>}
        <PushSettings />
      </div>
      <QuietAndDigest set={set} />
    </div>
  );
}

/** The browser's time zone goes along with each change, so times mean the user's own clock. */
function QuietAndDigest({ set }: { set: (s: NotificationPrefs) => void }) {
  const { me, config } = useApp();
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const saved = me?.settings?.timezone;
  const quiet = { ...QUIET_DEFAULT, ...me?.settings?.quiet };
  const digest = { ...DIGEST_DEFAULT, ...me?.settings?.digest };
  const change = (p: NotificationPrefs) => set({ ...p, timezone: here });
  // saved on leaving the field, not at every keystroke
  const time = (label: string, value: string, on: (v: string) => void) => (
    <label className="flex items-center gap-2 text-sm text-fg-2">{label}<input key={value} type="time" className="input w-auto h-8" defaultValue={value} onBlur={(e) => e.target.value && e.target.value !== value && on(e.target.value)} /></label>
  );
  return (
    <div className="card p-4 space-y-4">
      <div className="space-y-3">
        <Switch checked={quiet.on} onChange={(on) => change({ quiet: { ...quiet, on } })} label="Quiet hours" />
        <p className="text-xs text-fg-3">No push notifications or emails during these times. They wait in your inbox, and you get one summary when quiet hours end.</p>
        {quiet.on && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {time("From", quiet.from, (from) => change({ quiet: { ...quiet, from } }))}
            {time("to", quiet.to, (to) => change({ quiet: { ...quiet, to } }))}
            <label className="flex items-center gap-2 text-sm text-fg-2"><input type="checkbox" checked={quiet.weekends} onChange={(e) => change({ quiet: { ...quiet, weekends: e.target.checked } })} /> All weekend too</label>
          </div>
        )}
      </div>
      {config?.emailEnabled && (
        <div className="space-y-3 border-t border-line-soft pt-4">
          <Switch checked={digest.on} onChange={(on) => change({ digest: { ...digest, on } })} label="Daily digest email" />
          <p className="text-xs text-fg-3">One email with what's due today, overdue and coming up in your name. It replaces separate emails about due dates, and isn't sent when there's nothing to report.</p>
          {digest.on && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              {time("At", digest.at, (at) => change({ digest: { ...digest, at } }))}
              <label className="flex items-center gap-2 text-sm text-fg-2"><input type="checkbox" checked={digest.weekends} onChange={(e) => change({ digest: { ...digest, weekends: e.target.checked } })} /> At weekends too</label>
            </div>
          )}
        </div>
      )}
      {(quiet.on || digest.on) && (
        <p className="text-xs text-fg-3">
          Times are in {(saved ?? here).replace(/_/g, " ")}.{" "}
          {saved && saved !== here && <button className="text-primary hover:underline" onClick={() => set({ timezone: here })}>Use {here.replace(/_/g, " ")}</button>}
        </p>
      )}
    </div>
  );
}

function Security() {
  const { config } = useApp();
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.post("/auth/password", { current: cur, next });
      toast("Password changed", { icon: "🔐" });
      setCur("");
      setNext("");
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4 max-w-[420px]">
      {config?.accessEnabled && <div className="text-sm bg-surface-2 rounded-lg p-3">This deployment also supports single sign-on through Cloudflare Access.</div>}
      <label className="block"><span className="label">Current password</span><input type="password" className="input" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" /></label>
      <label className="block"><span className="label">New password</span><input type="password" className="input" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" /></label>
      {next && next.length < 8 && <div className="text-xs text-danger">At least 8 characters.</div>}
      <button className="btn-primary" disabled={!cur || next.length < 8 || busy} onClick={save}>Change password</button>
    </div>
  );
}

interface ConnectedApp { id: string; name: string; host: string; canEdit: boolean; connected_at: number }

function Connections() {
  const [data, setData] = useState<{ url: string; apps: ConnectedApp[] } | null>(null);
  const load = () => api.get<NonNullable<typeof data>>("/auth/connections").then(setData).catch(toastError);
  useEffect(() => void load(), []);
  if (!data) return <Spinner />;
  const disconnect = async (a: ConnectedApp) => {
    if (!(await confirmDialog(`Disconnect “${a.name}”? It loses access to your ProjectOS account.`, { danger: true, ok: "Disconnect" }))) return;
    await api.del(`/auth/connections/${a.id}`).catch(toastError);
    load();
  };
  return (
    <div className="space-y-5">
      <p className="text-sm text-fg-2">Add ProjectOS to Claude as a custom connector, then ask Claude to look things up, create items or update your boards. It can only see and do what you can.</p>
      <div className="card p-4 sm:p-5 space-y-4">
        <div>
          <span className="label">Connector address</span>
          <div className="flex gap-2">
            <input readOnly className="input flex-1 min-w-0" value={data.url} onFocus={(e) => e.target.select()} aria-label="Connector address" />
            <button className="btn-primary h-9" onClick={() => { navigator.clipboard.writeText(data.url); toast("Copied"); }}><Copy size={14} /> Copy</button>
          </div>
        </div>
        <ol className="list-decimal pl-5 text-sm text-fg-2 space-y-1.5">
          <li>In Claude, open <span className="text-fg">Settings → Connectors</span> and choose <span className="text-fg">Add custom connector</span>.</li>
          <li>Name it ProjectOS, paste the address above and add it.</li>
          <li>Choose <span className="text-fg">Connect</span>, then pick read and edit, or read only.</li>
        </ol>
      </div>
      <div>
        <h3 className="panel-title mb-2">Connected apps</h3>
        <div className="card divide-y divide-line-soft">
          {!data.apps.length ? <div className="p-4 text-sm text-fg-3">Nothing connected yet.</div> : data.apps.map((a) => (
            <div key={a.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
              <Plug size={15} className="text-fg-3 shrink-0" />
              <div className="flex-1 min-w-0"><div className="font-medium truncate">{a.name}</div><div className="text-xs text-fg-3 truncate">{a.host} · {a.canEdit ? "read and edit" : "read only"} · connected {timeAgo(a.connected_at)}</div></div>
              <button className="btn-outline btn-sm" onClick={() => disconnect(a)}>Disconnect</button>
            </div>
          ))}
        </div>
      </div>
      <p className="text-xs text-fg-3">Changing or resetting your password disconnects every app.</p>
    </div>
  );
}

interface ApiToken { id: string; name: string; prefix: string; access: "read" | "full"; created_at: number; expires_at: number | null; last_used_at: number | null }

function Tokens() {
  const [list, setList] = useState<ApiToken[] | null>(null);
  const [name, setName] = useState("");
  const [access, setAccess] = useState<ApiToken["access"]>("full");
  const [days, setDays] = useState("90");
  const [created, setCreated] = useState<string | null>(null);
  const load = () => api.get<ApiToken[]>("/auth/tokens").then(setList).catch(toastError);
  useEffect(() => void load(), []);
  const create = async () => {
    try {
      const r = await api.post<{ token: string }>("/auth/tokens", { name, access, expiresInDays: Number(days) || null });
      setCreated(r.token);
      setName("");
      load();
    } catch (e) {
      toastError(e);
    }
  };
  const state = (t: ApiToken) => (!t.expires_at ? "never expires" : t.expires_at < Date.now() ? "expired" : `expires ${new Date(t.expires_at).toLocaleDateString()}`);
  return (
    <div className="space-y-5">
      <p className="text-sm text-fg-2">API tokens let your scripts and integrations act as you. See the <Link className="text-primary underline" to="/developers">API reference</Link> for what they can do.</p>
      <div className="card p-4 grid gap-3 sm:grid-cols-[1fr_auto_auto_auto] sm:items-end">
        <label className="block min-w-0"><span className="label">Name</span><input className="input w-full" placeholder="e.g. Reporting script" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && name.trim() && create()} /></label>
        <label className="block"><span className="label">Access</span><select className="input w-full" value={access} onChange={(e) => setAccess(e.target.value as ApiToken["access"])}><option value="full">Read and edit</option><option value="read">Read only</option></select></label>
        <label className="block"><span className="label">Expires</span><select className="input w-full" value={days} onChange={(e) => setDays(e.target.value)}><option value="30">In 30 days</option><option value="90">In 90 days</option><option value="365">In a year</option><option value="0">Never</option></select></label>
        <button className="btn-primary h-9" disabled={!name.trim()} onClick={create}><KeyRound size={15} /> Create token</button>
      </div>
      {created && (
        <div className="bg-warning/15 rounded-lg p-3 text-sm">
          <div className="font-medium mb-1">Copy your token now. It won't be shown again.</div>
          <div className="flex items-center gap-2"><code className="break-all flex-1">{created}</code><button className="btn-outline btn-sm" onClick={() => { navigator.clipboard.writeText(created); toast("Copied"); }}><Copy size={13} /> Copy</button></div>
        </div>
      )}
      <div className="card divide-y divide-line-soft">
        {!list ? <div className="p-4"><Spinner /></div> : list.length === 0 ? <div className="p-4 text-sm text-fg-3">No tokens yet.</div> : list.map((t) => (
          <div key={t.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
            <KeyRound size={15} className="text-fg-3 shrink-0" />
            <div className="flex-1 min-w-0"><div className="font-medium truncate">{t.name}</div><div className="text-xs text-fg-3"><code>{t.prefix}…</code> · {t.access === "read" ? "read only" : "read and edit"} · {state(t)} · {t.last_used_at ? `last used ${timeAgo(t.last_used_at)}` : "never used"}</div></div>
            <button className="icon-btn" aria-label={`Revoke ${t.name}`} onClick={async () => { if (await confirmDialog(`Revoke “${t.name}”? Anything using it stops working.`, { danger: true, ok: "Revoke" })) { await api.del(`/auth/tokens/${t.id}`).catch(toastError); load(); } }}><Trash2 size={14} /></button>
          </div>
        ))}
      </div>
      <p className="text-xs text-fg-3">Tokens keep working after a password change. Revoke any you don't recognise.</p>
    </div>
  );
}
