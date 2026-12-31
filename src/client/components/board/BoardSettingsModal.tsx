// Board settings: general info, privacy & members, public share link, webhooks and API access.
import { useEffect, useState } from "react";
import { Copy, Globe, Lock, Users, Trash2, Plug, Link2, Mail, Code2 } from "lucide-react";
import type { BoardKind } from "../../../shared/types";
import { useBoardCtx } from "../../lib/board";
import { AccessPicker, type GuestAccess } from "../GuestFields";
import { useApp } from "../../lib/app";
import { api } from "../../lib/api";
import { toast, toastError } from "../../lib/toast";
import { Avatar, Modal, Spinner, Switch, Tabs, confirmDialog } from "../ui";
import { cn, timeAgo } from "../../lib/util";

type Tab = "members" | "general" | "share" | "integrations";

export default function BoardSettingsModal({ onClose }: { onClose: () => void }) {
  const { bundle } = useBoardCtx();
  const owner = bundle.board.my_role === "owner";
  const [tab, setTab] = useState<Tab>("members");
  return (
    <Modal open onClose={onClose} title={`${bundle.board.icon ?? ""} ${bundle.board.name}`} width={720}>
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "members", label: "Members" },
          { id: "general", label: "General" },
          { id: "share", label: "Share" },
          ...(owner ? [{ id: "integrations" as Tab, label: "Webhooks & API" }] : []),
        ]}
      />
      {tab === "members" && <Members />}
      {tab === "general" && <General />}
      {tab === "share" && <Share />}
      {tab === "integrations" && <Integrations />}
    </Modal>
  );
}

const KINDS: { id: BoardKind; icon: React.ReactNode; title: string; desc: string }[] = [
  { id: "public", icon: <Globe size={16} />, title: "Main", desc: "Visible to everyone in the workspace" },
  { id: "private", icon: <Lock size={16} />, title: "Private", desc: "Only people you invite to this board" },
  { id: "shareable", icon: <Users size={16} />, title: "Shareable", desc: "Visible to everyone in the workspace, and meant for sharing with guests" },
];

function Members() {
  const { bundle, actions } = useBoardCtx();
  const { members: wsMembers, workspace, me, refreshMembers } = useApp();
  const admin = workspace?.role === "owner" || workspace?.role === "admin";
  const owner = bundle.board.my_role === "owner";
  const [boardMembers, setBoardMembers] = useState<{ id: string; name: string; email: string; color: string; role: string; guest: number }[]>([]);
  const [access, setAccess] = useState<GuestAccess["access"]>("viewer");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState(admin ? "member" : "guest");
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const priv = bundle.board.kind !== "public";
  const load = () => api.get<typeof boardMembers>(`/boards/${bundle.board.id}/members`).then(setBoardMembers).catch(() => undefined);
  useEffect(() => void load(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const invite = async () => {
    if (!workspace) return;
    setBusy(true);
    try {
      const r = await api.post<{ added?: boolean; link: string; emailed?: boolean }>(`/workspaces/${workspace.id}/invites`, { email: email || undefined, role, ...(role === "guest" ? { boardIds: [bundle.board.id], access } : {}) });
      if (r.added) {
        toast(role === "guest" ? `Shared with ${email}` : `${email} was added to the workspace`, { icon: "✅" });
        load();
      }
      else {
        setLink(r.link);
        toast(r.emailed ? `Invite emailed to ${email}` : "Invite link created: copy and share it", { icon: "✉️" });
      }
      setEmail("");
      await refreshMembers();
      await actions.reload();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const setBoardRole = async (userId: string, r: string | null) => {
    try {
      if (r) await api.put(`/boards/${bundle.board.id}/members/${userId}`, { role: r });
      else await api.del(`/boards/${bundle.board.id}/members/${userId}`);
      load();
      actions.reload();
    } catch (e) {
      toastError(e);
    }
  };

  const bmIds = new Set(boardMembers.map((m) => m.id));
  const guests = boardMembers.filter((m) => m.guest);
  const staff = boardMembers.filter((m) => !m.guest);
  const wsStaff = wsMembers.filter((m) => m.role !== "guest");
  return (
    <div className="space-y-5">
      {(admin || owner) && <div>
        <div className="label">{role === "guest" ? "Share this board with a guest" : "Invite people to the workspace"}</div>
        <div className="flex flex-wrap gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Mail size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-3" />
            <input className="input pl-9" placeholder="name@company.com (or leave empty for a link)" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key === "Enter" && invite()} />
          </div>
          <select className="input w-[120px]" value={role} onChange={(e) => setRole(e.target.value)}>
            {admin && <option value="member">Member</option>}
            {admin && <option value="viewer">Viewer</option>}
            {owner && <option value="guest">Guest</option>}
            {admin && <option value="admin">Admin</option>}
          </select>
          <button className="btn-primary" onClick={invite} disabled={busy}>{busy ? <Spinner size={15} className="text-white" /> : "Invite"}</button>
        </div>
        {role === "guest" && <AccessPicker value={access} onChange={setAccess} />}
        {link && (
          <div className="mt-2 flex items-center gap-2 text-sm bg-surface-2 rounded-lg px-3 py-2">
            <Link2 size={14} /> <code className="truncate flex-1">{link}</code>
            <button className="btn-ghost btn-sm" onClick={() => { navigator.clipboard.writeText(link); toast("Copied"); }}><Copy size={13} /> Copy</button>
          </div>
        )}
      </div>}

      {guests.length > 0 && (
        <div>
          <div className="label">Guests on this board ({guests.length})</div>
          <div className="card divide-y divide-line-soft">
            {guests.map((m) => (
              <div key={m.id} className="flex items-center gap-3 px-3 py-2">
                <Avatar user={m} size={28} />
                <div className="flex-1 min-w-0"><div className="text-sm font-medium">{m.name}</div><div className="text-xs text-fg-3 truncate">{m.email}</div></div>
                {owner ? (
                  <select aria-label={`Access for ${m.name}`} className="input h-8 w-[150px]" value={m.role === "viewer" ? "viewer" : "editor"} onChange={(e) => setBoardRole(m.id, e.target.value)}>
                    <option value="viewer">Can comment</option><option value="editor">Can edit items</option>
                  </select>
                ) : <span className="text-sm text-fg-3">{m.role === "viewer" ? "Can comment" : "Can edit items"}</span>}
                {owner && <button className="icon-btn" title={`Stop sharing with ${m.name}`} onClick={() => setBoardRole(m.id, null)}><Trash2 size={14} /></button>}
              </div>
            ))}
          </div>
        </div>
      )}

      {priv && (
        <div>
          <div className="label">Board members ({staff.length})</div>
          <div className="card divide-y divide-line-soft">
            {staff.map((m) => (
              <div key={m.id} className="flex items-center gap-3 px-3 py-2">
                <Avatar user={m} size={28} />
                <div className="flex-1 min-w-0"><div className="text-sm font-medium">{m.name}{m.id === me?.id && " (you)"}</div><div className="text-xs text-fg-3">{m.email}</div></div>
                {owner ? (
                  <select className="input h-8 w-[110px]" value={m.role} onChange={(e) => setBoardRole(m.id, e.target.value)}>
                    <option value="owner">Owner</option><option value="editor">Editor</option><option value="viewer">Viewer</option>
                  </select>
                ) : <span className="text-sm text-fg-3 capitalize">{m.role}</span>}
                {owner && m.id !== me?.id && <button className="icon-btn" onClick={() => setBoardRole(m.id, null)}><Trash2 size={14} /></button>}
              </div>
            ))}
          </div>
          {owner && wsMembers.some((m) => !bmIds.has(m.id)) && (
            <div className="mt-2 flex items-center gap-2">
              <select className="input flex-1" defaultValue="" onChange={(e) => { if (e.target.value) { setBoardRole(e.target.value, "editor"); e.target.value = ""; } }}>
                <option value="">Add a workspace member to this board…</option>
                {wsMembers.filter((m) => !bmIds.has(m.id)).map((m) => <option key={m.id} value={m.id}>{m.name} ({m.email})</option>)}
              </select>
            </div>
          )}
        </div>
      )}

      {!priv && (
        <div>
          <div className="label">Workspace members with access ({wsStaff.length})</div>
          <div className="card divide-y divide-line-soft max-h-[300px] overflow-y-auto">
            {wsStaff.map((m) => (
              <div key={m.id} className="flex items-center gap-3 px-3 py-2">
                <Avatar user={m} size={28} />
                <div className="flex-1 min-w-0"><div className="text-sm font-medium">{m.name}</div><div className="text-xs text-fg-3">{m.email}</div></div>
                <span className="text-xs text-fg-3 capitalize">{m.role}</span>
                {owner && <select className="input h-8 w-[110px]" value={boardMembers.find((x) => x.id === m.id)?.role ?? ""} onChange={(e) => setBoardRole(m.id, e.target.value || null)}>
                  <option value="">Default</option><option value="owner">Board owner</option><option value="viewer">Viewer only</option>
                </select>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function General() {
  const { bundle, actions, readOnly } = useBoardCtx();
  const { refreshTree } = useApp();
  const owner = bundle.board.my_role === "owner";
  const [name, setName] = useState(bundle.board.name);
  const [desc, setDesc] = useState(bundle.board.description ?? "");
  const [noun, setNoun] = useState(bundle.board.item_noun);
  const save = async () => {
    await actions.updateBoard({ name, description: desc, item_noun: noun.trim() || "item" });
    refreshTree();
    toast("Saved", { icon: "✅" });
  };
  return (
    <div className="space-y-4">
      <label className="block"><span className="label">Board name</span><input className="input" value={name} disabled={readOnly} onChange={(e) => setName(e.target.value)} /></label>
      <label className="block"><span className="label">Description</span><textarea className="input" rows={3} value={desc} disabled={readOnly} onChange={(e) => setDesc(e.target.value)} placeholder="What is this board for?" /></label>
      <label className="block"><span className="label">Item terminology</span>
        <input className="input w-[240px]" value={noun} disabled={readOnly} onChange={(e) => setNoun(e.target.value)} placeholder="item, task, deal, bug…" />
      </label>
      <div>
        <span className="label">Privacy</span>
        <div className="grid grid-cols-3 gap-2">
          {KINDS.map((k) => (
            <button key={k.id} disabled={!owner} onClick={() => actions.updateBoard({ kind: k.id }).then(refreshTree)} className={cn("card p-3 text-left disabled:opacity-60", bundle.board.kind === k.id && "border-primary bg-primary-soft")}>
              <div className="flex items-center gap-1.5 font-medium text-sm">{k.icon} {k.title}</div>
              <div className="text-xs text-fg-3 mt-1">{k.desc}</div>
            </button>
          ))}
        </div>
        {!owner && <div className="text-xs text-fg-3 mt-1">Only board owners can change privacy.</div>}
      </div>
      {!readOnly && <div className="flex justify-end"><button className="btn-primary" onClick={save}>Save changes</button></div>}
    </div>
  );
}

function Share() {
  const { bundle, actions, derived } = useBoardCtx();
  const owner = bundle.board.my_role === "owner";
  const [token, setToken] = useState(bundle.board.share_token ?? null);
  const link = token ? `${location.origin}/share/${token}` : null;
  const forms = derived.views.filter((v) => v.type === "form" && v.public_token);
  const toggle = async (on: boolean) => {
    try {
      const r = await api.post<{ token: string | null }>(`/boards/${bundle.board.id}/share`, { enabled: on });
      setToken(r.token);
      actions.reload();
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <div className="space-y-5">
      <div className="card p-4">
        <div className="flex items-center gap-3">
          <Globe size={20} className="text-primary" />
          <div className="flex-1"><div className="font-medium">Public read-only link</div><div className="text-xs text-fg-3">Anyone with the link can view this board (no sign-in). Served from Cloudflare's edge.</div></div>
          <Switch checked={!!token} onChange={(v) => owner && toggle(v)} />
        </div>
        {link && (
          <div className="mt-3 flex items-center gap-2 text-sm bg-surface-2 rounded-lg px-3 py-2">
            <code className="truncate flex-1">{link}</code>
            <button className="btn-ghost btn-sm" onClick={() => { navigator.clipboard.writeText(link); toast("Copied"); }}><Copy size={13} /> Copy</button>
            <a className="btn-ghost btn-sm" href={link} target="_blank" rel="noreferrer">Open</a>
          </div>
        )}
        {!owner && <div className="text-xs text-fg-3 mt-2">Only board owners can manage the share link.</div>}
      </div>
      <div className="card p-4">
        <div className="font-medium mb-1">Forms</div>
        <div className="text-xs text-fg-3 mb-2">Each Form view has its own public link. Submissions become new {bundle.board.item_noun}s.</div>
        {forms.length === 0 ? <div className="text-sm text-fg-3">No forms yet. Add a “Form” view to collect submissions.</div> : forms.map((f) => {
          const url = `${location.origin}/f/${f.public_token}`;
          return (
            <div key={f.id} className="flex items-center gap-2 text-sm py-1">
              <span className="font-medium w-[140px] truncate">{f.name}</span>
              <code className="truncate flex-1 text-fg-2">{url}</code>
              <button className="btn-ghost btn-sm" onClick={() => { navigator.clipboard.writeText(url); toast("Copied"); }}><Copy size={13} /></button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const EVENTS = ["item.created", "item.updated", "column.changed", "item.moved", "item.deleted", "update.created", "form.submitted"];

function Integrations() {
  const { bundle } = useBoardCtx();
  const [hooks, setHooks] = useState<{ id: string; url: string; events: string; enabled: number; created_at: number; last_status: number | null; last_delivery_at: number | null }[] | null>(null);
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(["*"]);
  const [secret, setSecret] = useState<string | null>(null);
  const load = () => api.get<NonNullable<typeof hooks>>(`/boards/${bundle.board.id}/webhooks`).then(setHooks).catch(toastError);
  useEffect(() => void load(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const add = async () => {
    try {
      const r = await api.post<{ id: string; secret: string }>(`/boards/${bundle.board.id}/webhooks`, { url, events });
      setSecret(r.secret);
      setUrl("");
      load();
    } catch (e) {
      toastError(e);
    }
  };
  const toggleEv = (e: string) => setEvents((x) => (e === "*" ? ["*"] : x.includes(e) ? x.filter((y) => y !== e).length ? x.filter((y) => y !== e) : ["*"] : [...x.filter((y) => y !== "*"), e]));
  return (
    <div className="space-y-5">
      <div>
        <div className="font-medium flex items-center gap-1.5 mb-1"><Plug size={15} /> Outgoing webhooks</div>
        <div className="text-xs text-fg-3 mb-3">Events are delivered from a Cloudflare Queue with retries, signed with HMAC-SHA256 in the <code className="kbd">X-ProjectOS-Signature</code> header.</div>
        <div className="flex gap-2">
          <input className="input flex-1" placeholder="https://example.com/webhook" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button className="btn-primary" disabled={!url.startsWith("https://")} onClick={add}>Add</button>
        </div>
        <div className="flex flex-wrap gap-1 mt-2">
          {["*", ...EVENTS].map((e) => (
            <button key={e} onClick={() => toggleEv(e)} className={cn("chip h-6 border", events.includes(e) ? "border-primary bg-primary-soft" : "border-line")}>{e === "*" ? "All events" : e}</button>
          ))}
        </div>
        {secret && (
          <div className="mt-3 text-sm bg-warning/15 rounded-lg px-3 py-2">
            Signing secret (shown once): <code className="break-all">{secret}</code>
            <button className="btn-ghost btn-sm ml-2" onClick={() => { navigator.clipboard.writeText(secret); toast("Copied"); }}><Copy size={13} /></button>
          </div>
        )}
        <div className="card divide-y divide-line-soft mt-3">
          {!hooks ? <div className="p-4 flex justify-center"><Spinner /></div> : hooks.length === 0 ? <div className="p-4 text-sm text-fg-3">No webhooks yet.</div> : hooks.map((h) => (
            <div key={h.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className={cn("w-2 h-2 rounded-full", h.last_status == null ? "bg-fg-3" : h.last_status < 300 ? "bg-success" : "bg-danger")} title={h.last_status ? `Last status ${h.last_status}` : "Not delivered yet"} />
              <div className="flex-1 min-w-0"><div className="truncate">{h.url}</div><div className="text-xs text-fg-3">{(JSON.parse(h.events) as string[]).join(", ")}{h.last_delivery_at ? ` · last ${timeAgo(h.last_delivery_at)}` : ""}</div></div>
              <button className="icon-btn" onClick={async () => { if (await confirmDialog("Delete this webhook?", { danger: true, ok: "Delete" })) { await api.del(`/webhooks/${h.id}`).catch(toastError); load(); } }}><Trash2 size={14} /></button>
            </div>
          ))}
        </div>
      </div>
      <div>
        <div className="font-medium flex items-center gap-1.5 mb-1"><Code2 size={15} /> REST API</div>
        <div className="text-xs text-fg-3 mb-2">Create a token under <a className="underline" href="/account?tab=api">My account → API tokens</a>. The <a className="underline" href="/developers" target="_blank" rel="noreferrer">API reference</a> covers every endpoint.</div>
        <pre className="bg-surface-2 rounded-lg p-3 text-xs overflow-x-auto">{`# list this board's items
curl -H "Authorization: Bearer dw_…" "${location.origin}/api/v1/boards/${bundle.board.id}/items"

# create an item
curl -X POST -H "Authorization: Bearer dw_…" -H "Content-Type: application/json" \\
  -d '{"name":"From the API"}' "${location.origin}/api/v1/boards/${bundle.board.id}/items"`}</pre>
      </div>
    </div>
  );
}
