// Workspace administration: general, members & invites, teams, usage.
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { Copy, Trash2, Mail, Users, Plus, BarChart3, HardDrive, LayoutGrid, Workflow, FileText, MessageSquare, ListChecks, X } from "lucide-react";
import type { Member, Team } from "../../shared/types";
import { GuestFields, type GuestAccess } from "../components/GuestFields";
import { useApp } from "../lib/app";
import { api } from "../lib/api";
import { toast, toastError } from "../lib/toast";
import { fmtBytes, timeAgo } from "../lib/util";
import { Avatar, ColorGrid, Dropdown, EmojiGrid, Modal, Spinner, Tabs, confirmDialog, promptDialog } from "../components/ui";

type Tab = "general" | "members" | "teams" | "usage";

export default function WorkspaceSettings() {
  const { workspace, tree, guest } = useApp();
  const admin = tree?.role === "owner" || tree?.role === "admin";
  const [tab, setTab] = useState<Tab>(guest ? "general" : "members");
  if (!workspace) return <div className="h-full flex items-center justify-center"><Spinner /></div>;
  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-[960px] mx-auto px-4 sm:px-8 py-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-12 h-12 rounded-xl flex items-center justify-center text-2xl text-white" style={{ background: workspace.color }}>{workspace.icon || workspace.name[0]}</div>
          <div>
            <h1 className="text-2xl font-semibold">{workspace.name}</h1>
            <div className="text-sm text-fg-3">Your role: <span className="capitalize">{tree?.role}</span></div>
          </div>
        </div>
        <Tabs className="mb-6" value={tab} onChange={setTab} tabs={[...(guest ? [] : [{ id: "members" as Tab, label: "Members" }, { id: "teams" as Tab, label: "Teams" }]), { id: "general", label: "General" }, ...(admin ? [{ id: "usage" as Tab, label: "Usage" }] : [])]} />
        {tab === "general" && <General admin={admin} />}
        {tab === "members" && <MembersTab admin={admin} />}
        {tab === "teams" && <TeamsTab admin={admin} />}
        {tab === "usage" && <Usage />}
      </div>
    </div>
  );
}

function General({ admin }: { admin: boolean }) {
  const { workspace, refreshWorkspaces, workspaces, setWorkspaceId, tree, me } = useApp();
  const nav = useNavigate();
  const [name, setName] = useState(workspace!.name);
  const [desc, setDesc] = useState(workspace!.description ?? "");
  const save = async (p: object) => {
    try {
      await api.patch(`/workspaces/${workspace!.id}`, p);
      await refreshWorkspaces();
      toast("Saved", { icon: "✅" });
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <div className="space-y-5 max-w-[560px]">
      <label className="block"><span className="label">Name</span><input className="input" value={name} disabled={!admin} onChange={(e) => setName(e.target.value)} /></label>
      <label className="block"><span className="label">Description</span><textarea className="input" rows={3} value={desc} disabled={!admin} onChange={(e) => setDesc(e.target.value)} /></label>
      {admin && (
        <div className="flex gap-6">
          <div><span className="label">Icon</span>
            <Dropdown trigger={({ toggle, ref }) => <button ref={ref} onClick={toggle} className="btn-outline text-xl w-14 h-11">{workspace!.icon || "🏢"}</button>}>
              {(close) => <div className="menu"><EmojiGrid onPick={(e) => { close(); save({ icon: e }); }} /></div>}
            </Dropdown>
          </div>
          <div><span className="label">Colour</span><ColorGrid value={workspace!.color} onChange={(c) => save({ color: c })} /></div>
        </div>
      )}
      {admin && <button className="btn-primary" onClick={() => save({ name, description: desc })}>Save</button>}
      <div className="border-t border-line-soft pt-5">
        <div className="font-semibold text-danger mb-2">Danger zone</div>
        {tree?.role !== "owner" && (
          <button className="btn-outline" onClick={async () => {
            if (!(await confirmDialog(`Leave ${workspace!.name}?`, { danger: true, ok: "Leave" }))) return;
            await api.del(`/workspaces/${workspace!.id}/members/${me!.id}`).catch(toastError);
            await refreshWorkspaces();
            nav("/");
          }}>Leave workspace</button>
        )}
        {tree?.role === "owner" && (
          <button className="btn-danger" disabled={workspaces.length < 2} title={workspaces.length < 2 ? "You need at least one workspace" : undefined} onClick={async () => {
            const typed = await promptDialog(`Type “${workspace!.name}” to permanently delete this workspace and all its boards`);
            if (typed !== workspace!.name) return;
            await api.del(`/workspaces/${workspace!.id}`).catch(toastError);
            const next = workspaces.find((w) => w.id !== workspace!.id);
            if (next) setWorkspaceId(next.id);
            await refreshWorkspaces();
            nav("/");
          }}>Delete workspace</button>
        )}
      </div>
    </div>
  );
}

function MembersTab({ admin }: { admin: boolean }) {
  const { workspace, me, refreshMembers } = useApp();
  const { tree } = useApp();
  const [data, setData] = useState<{ members: Member[]; guestBoards: GuestBoard[]; invites: { token: string; email: string | null; role: string; boards: string | null; created_at: number; expires_at: number }[] } | null>(null);
  const [guestAccess, setGuestAccess] = useState<GuestAccess>({ boardIds: [], access: "viewer" });
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const [q, setQ] = useState("");
  const [link, setLink] = useState<string | null>(null);
  const load = () => api.get<NonNullable<typeof data>>(`/workspaces/${workspace!.id}/members`).then(setData).catch(toastError);
  useEffect(() => void load(), [workspace?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const invite = async () => {
    try {
      const r = await api.post<{ added?: boolean; link: string; emailed?: boolean }>(`/workspaces/${workspace!.id}/invites`, { email: email || undefined, role, ...(role === "guest" ? guestAccess : {}) });
      if (r.added) toast(`${email} added`, { icon: "✅" });
      else {
        setLink(r.link);
        toast(r.emailed ? "Invitation emailed" : "Invite link ready to share", { icon: "✉️" });
      }
      setEmail("");
      load();
      refreshMembers();
    } catch (e) {
      toastError(e);
    }
  };

  if (!data) return <Spinner />;
  const guests = data.members.filter((m) => m.role === "guest");
  const members = data.members.filter((m) => m.role !== "guest" || !admin).filter((m) => !q || m.name.toLowerCase().includes(q.toLowerCase()) || m.email.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="space-y-6">
      {admin && (
        <div className="card p-4">
          <div className="font-medium mb-2">Invite members</div>
          <div className="flex flex-wrap gap-2">
            <div className="relative flex-1 min-w-[200px]"><Mail size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-3" /><input className="input pl-9" placeholder="Email (leave empty to create a shareable link)" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key === "Enter" && invite()} /></div>
            <select className="input w-[120px]" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="member">Member</option><option value="admin">Admin</option><option value="viewer">Viewer</option><option value="guest">Guest</option>
            </select>
            <button className="btn-primary" disabled={role === "guest" && !guestAccess.boardIds.length} onClick={invite}>Invite</button>
          </div>
          {role === "guest" && <GuestFields value={guestAccess} onChange={setGuestAccess} />}
          {link && <div className="mt-2 flex items-center gap-2 text-sm bg-surface-2 rounded-lg px-3 py-2"><code className="truncate flex-1">{link}</code><button className="btn-ghost btn-sm" onClick={() => { navigator.clipboard.writeText(link); toast("Copied"); }}><Copy size={13} /> Copy</button></div>}
        </div>
      )}
      <div>
        <div className="flex items-center gap-3 mb-2">
          <div className="font-medium flex-1">Members ({data.members.length - (admin ? guests.length : 0)})</div>
          <input className="input w-[220px] h-8" placeholder="Search members" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="card divide-y divide-line-soft">
          {members.map((m) => (
            <div key={m.id} className="flex items-center gap-3 px-4 py-2.5">
              <Avatar user={m} size={32} />
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium">{m.name}{m.id === me?.id && <span className="text-fg-3 font-normal"> (you)</span>}</div>
                <div className="text-xs text-fg-3">{m.email}{m.title ? ` · ${m.title}` : ""}{m.last_seen_at ? ` · active ${timeAgo(m.last_seen_at)}` : ""}</div>
              </div>
              {admin && m.role !== "owner" && m.id !== me?.id ? (
                <select className="input h-8 w-[110px]" value={m.role} onChange={async (e) => { await api.patch(`/workspaces/${workspace!.id}/members/${m.id}`, { role: e.target.value }).catch(toastError); load(); refreshMembers(); }}>
                  <option value="admin">Admin</option><option value="member">Member</option><option value="viewer">Viewer</option><option value="guest">Guest</option>
                </select>
              ) : <span className="text-sm text-fg-3 capitalize w-[110px] text-center">{m.role}</span>}
              {admin && m.role !== "owner" && m.id !== me?.id ? (
                <button className="icon-btn" title="Remove" onClick={async () => { if (await confirmDialog(`Remove ${m.name} from the workspace?`, { danger: true, ok: "Remove" })) { await api.del(`/workspaces/${workspace!.id}/members/${m.id}`).catch(toastError); load(); refreshMembers(); } }}><Trash2 size={14} /></button>
              ) : <span className="w-9" />}
            </div>
          ))}
        </div>
      </div>
      {admin && guests.length > 0 && (
        <div>
          <div className="font-medium">Guests ({guests.length})</div>
          <p className="text-xs text-fg-3 mb-2">Guests only see the boards listed here, and the people on them.</p>
          <div className="card divide-y divide-line-soft">
            {guests.map((g) => <GuestRow key={g.id} guest={g} boards={data.guestBoards.filter((b) => b.user_id === g.id)} all={tree?.boards ?? []} onChange={() => { load(); refreshMembers(); }} />)}
          </div>
        </div>
      )}
      {admin && data.invites.length > 0 && (
        <div>
          <div className="font-medium mb-2">Pending invitations</div>
          <div className="card divide-y divide-line-soft">
            {data.invites.map((i) => (
              <div key={i.token} className="flex items-center gap-3 px-4 py-2 text-sm">
                <Mail size={15} className="text-fg-3" />
                <div className="flex-1">{i.email ?? <span className="text-fg-3">Shareable link</span>} <span className="text-fg-3 capitalize">· {i.role}</span>{i.boards && <span className="text-fg-3">: {(JSON.parse(i.boards) as { id: string }[]).map((b) => tree?.boards.find((x) => x.id === b.id)?.name ?? "a board").join(", ")}</span>}</div>
                <span className="text-xs text-fg-3">expires {new Date(i.expires_at).toLocaleDateString()}</span>
                <button className="btn-ghost btn-sm" onClick={() => { navigator.clipboard.writeText(`${location.origin}/invite/${i.token}`); toast("Link copied"); }}><Copy size={13} /></button>
                <button className="icon-btn" onClick={async () => { await api.del(`/workspaces/${workspace!.id}/invites/${i.token}`).catch(toastError); load(); }}><Trash2 size={14} /></button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

interface GuestBoard { user_id: string; board_id: string; role: "viewer" | "editor"; name: string }

function GuestRow({ guest, boards, all, onChange }: { guest: Member; boards: GuestBoard[]; all: { id: string; name: string; is_template?: number }[]; onChange: () => void }) {
  const { workspace } = useApp();
  const save = (p: Promise<unknown>) => p.catch(toastError).then(onChange);
  const rest = all.filter((b) => !b.is_template && !boards.some((x) => x.board_id === b.id));
  return (
    <div className="px-4 py-3">
      <div className="flex items-center gap-3">
        <Avatar user={guest} size={32} />
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium">{guest.name}</div>
          <div className="text-xs text-fg-3 truncate">{guest.email}{guest.last_seen_at ? ` · active ${timeAgo(guest.last_seen_at)}` : ""}</div>
        </div>
        <button className="btn-ghost btn-sm" onClick={async () => { if (await confirmDialog(`Make ${guest.name} a member? They'll see every main board, doc and dashboard in the workspace.`, { ok: "Make member" })) save(api.patch(`/workspaces/${workspace!.id}/members/${guest.id}`, { role: "member" })); }}>Make member</button>
        <button className="icon-btn" title="Remove guest" onClick={async () => { if (await confirmDialog(`Remove ${guest.name}? They lose access to every board shared with them.`, { danger: true, ok: "Remove" })) save(api.del(`/workspaces/${workspace!.id}/members/${guest.id}`)); }}><Trash2 size={14} /></button>
      </div>
      <div className="mt-2 sm:ml-11 grid gap-1.5">
        {boards.map((b) => (
          <div key={b.board_id} className="flex items-center gap-2 text-sm">
            <span className="flex-1 truncate">{b.name}</span>
            <select aria-label={`Access to ${b.name}`} className="input h-8 w-[150px]" value={b.role} onChange={(e) => save(api.put(`/boards/${b.board_id}/members/${guest.id}`, { role: e.target.value }))}>
              <option value="viewer">Can comment</option><option value="editor">Can edit items</option>
            </select>
            <button className="icon-btn" title={`Stop sharing ${b.name}`} onClick={() => save(api.del(`/boards/${b.board_id}/members/${guest.id}`))}><X size={14} /></button>
          </div>
        ))}
        {rest.length > 0 && (
          <select aria-label="Share another board" className="input h-8 max-w-[260px]" value="" onChange={(e) => e.target.value && save(api.put(`/boards/${e.target.value}/members/${guest.id}`, { role: "viewer" }))}>
            <option value="">Share another board…</option>
            {rest.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
      </div>
    </div>
  );
}

function TeamsTab({ admin }: { admin: boolean }) {
  const { workspace, teams, members, refreshMembers } = useApp();
  const [edit, setEdit] = useState<Partial<Team> | null>(null);
  const save = async () => {
    if (!edit?.name) return;
    try {
      const body = { name: edit.name, color: edit.color, memberIds: edit.member_ids ?? [] };
      if (edit.id) await api.put(`/workspaces/${workspace!.id}/teams/${edit.id}`, body);
      else await api.post(`/workspaces/${workspace!.id}/teams`, body);
      setEdit(null);
      refreshMembers();
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <div>
      <div className="flex items-center mb-3">
        <div className="text-sm text-fg-2 flex-1">Teams group people so you can assign and notify them together.</div>
        {admin && <button className="btn-primary" onClick={() => setEdit({ name: "", color: "#579bfc", member_ids: [] })}><Plus size={15} /> New team</button>}
      </div>
      {teams.length === 0 ? (
        <div className="card p-8 text-center text-sm text-fg-3"><Users size={28} className="mx-auto mb-2" />No teams yet.</div>
      ) : (
        <div className="grid sm:grid-cols-2 gap-3">
          {teams.map((t) => (
            <div key={t.id} className="card p-4">
              <div className="flex items-center gap-2 mb-3">
                <span className="w-3 h-3 rounded-full" style={{ background: t.color }} />
                <div className="font-medium flex-1">{t.name}</div>
                {admin && <button className="btn-ghost btn-sm" onClick={() => setEdit(t)}>Edit</button>}
                {admin && <button className="icon-btn" onClick={async () => { if (await confirmDialog(`Delete team ${t.name}?`, { danger: true, ok: "Delete" })) { await api.del(`/workspaces/${workspace!.id}/teams/${t.id}`).catch(toastError); refreshMembers(); } }}><Trash2 size={14} /></button>}
              </div>
              <div className="flex flex-wrap gap-1">
                {t.member_ids.map((id) => members.find((m) => m.id === id)).filter(Boolean).map((m) => <span key={m!.id} className="chip bg-surface-3"><Avatar user={m} size={16} /> {m!.name}</span>)}
                {t.member_ids.length === 0 && <span className="text-xs text-fg-3">No members</span>}
              </div>
            </div>
          ))}
        </div>
      )}
      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? "Edit team" : "New team"} footer={<><button className="btn-ghost" onClick={() => setEdit(null)}>Cancel</button><button className="btn-primary" disabled={!edit?.name} onClick={save}>Save</button></>}>
        {edit && (
          <div className="space-y-4">
            <label className="block"><span className="label">Name</span><input className="input" autoFocus value={edit.name ?? ""} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
            <div><span className="label">Colour</span><ColorGrid value={edit.color} onChange={(c) => setEdit({ ...edit, color: c })} /></div>
            <div>
              <span className="label">Members</span>
              <div className="card divide-y divide-line-soft max-h-[260px] overflow-y-auto">
                {members.map((m) => (
                  <label key={m.id} className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-surface-2">
                    <input type="checkbox" checked={edit.member_ids?.includes(m.id) ?? false} onChange={(e) => setEdit({ ...edit, member_ids: e.target.checked ? [...(edit.member_ids ?? []), m.id] : (edit.member_ids ?? []).filter((x) => x !== m.id) })} />
                    <Avatar user={m} size={22} /> {m.name}
                  </label>
                ))}
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

function Usage() {
  const { workspace } = useApp();
  const [s, setS] = useState<{ members: number; boards: number; items: number; updates: number; automations: number; storage_bytes: number; docs: number; activity: { day: string; n: number }[] } | null>(null);
  useEffect(() => {
    api.get<NonNullable<typeof s>>(`/workspaces/${workspace!.id}/stats`).then(setS).catch(toastError);
  }, [workspace]);
  if (!s) return <Spinner />;
  const max = Math.max(1, ...s.activity.map((a) => a.n));
  const tiles = [
    { icon: <Users size={16} />, label: "Members", v: s.members },
    { icon: <LayoutGrid size={16} />, label: "Boards", v: s.boards },
    { icon: <ListChecks size={16} />, label: "Items", v: s.items },
    { icon: <MessageSquare size={16} />, label: "Updates", v: s.updates },
    { icon: <Workflow size={16} />, label: "Active automations", v: s.automations },
    { icon: <FileText size={16} />, label: "Docs", v: s.docs },
    { icon: <HardDrive size={16} />, label: "Storage (R2)", v: fmtBytes(s.storage_bytes) },
  ];
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {tiles.map((t) => (
          <div key={t.label} className="card p-4">
            <div className="text-fg-3 flex items-center gap-1.5 text-xs">{t.icon}{t.label}</div>
            <div className="text-2xl font-semibold mt-1">{typeof t.v === "number" ? t.v.toLocaleString() : t.v}</div>
          </div>
        ))}
      </div>
      <div className="card p-4">
        <div className="font-medium flex items-center gap-1.5 mb-4"><BarChart3 size={16} /> Activity, last 30 days</div>
        {s.activity.length === 0 ? <div className="text-sm text-fg-3">No activity yet.</div> : (
          <div className="flex items-end gap-1 h-[140px]">
            {s.activity.map((a) => (
              <div key={a.day} className="flex-1 flex flex-col items-center justify-end h-full group relative">
                <div className="w-full bg-primary rounded-t" style={{ height: `${(a.n / max) * 100}%`, minHeight: 2 }} />
                <div className="absolute -top-6 text-xs bg-fg text-bg rounded px-1.5 py-0.5 hidden group-hover:block whitespace-nowrap">{a.day}: {a.n}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
