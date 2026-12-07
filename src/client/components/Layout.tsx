import { useEffect, useState } from "react";
import { NavLink, Outlet, useNavigate, useLocation } from "react-router";
import {
  Bell, Briefcase, ChevronDown, ChevronRight, FileText, Folder, Home, LayoutDashboard, LogOut, Moon, MoreHorizontal, Plus, Search,
  Settings, Star, Sun, Target, Trash2, User as UserIcon, PanelLeftClose, PanelLeft, Sparkles, FolderPlus, Pencil, Monitor,
} from "lucide-react";
import { useApp } from "../lib/app";
import { api } from "../lib/api";
import { cn } from "../lib/util";
import { Avatar, Dropdown, MenuDivider, MenuItem, MenuLabel, confirmDialog, promptDialog } from "./ui";
import { CommandPalette } from "./CommandPalette";
import { CreateBoardModal } from "./CreateBoardModal";
import { toastError } from "../lib/toast";
import { Logo } from "../pages/Auth";

export function Layout() {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("dw:sidebar") === "1");
  const [palette, setPalette] = useState(false);
  const [createBoard, setCreateBoard] = useState<{ folderId?: string | null; ai?: boolean } | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    const onCreate = (e: Event) => setCreateBoard({ folderId: (e as CustomEvent).detail?.folderId ?? null, ai: !!(e as CustomEvent).detail?.ai });
    window.addEventListener("keydown", onKey);
    window.addEventListener("dw:create-board", onCreate);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("dw:create-board", onCreate);
    };
  }, []);
  return (
    <div className="h-full flex bg-bg">
      {!collapsed && <Sidebar onSearch={() => setPalette(true)} onCollapse={() => { setCollapsed(true); localStorage.setItem("dw:sidebar", "1"); }} onCreateBoard={(folderId) => setCreateBoard({ folderId })} />}
      <main className="flex-1 min-w-0 flex flex-col relative">
        {collapsed && (
          <button className="icon-btn absolute left-2 top-3 z-10 bg-surface shadow-card" onClick={() => { setCollapsed(false); localStorage.setItem("dw:sidebar", "0"); }} title="Show sidebar">
            <PanelLeft size={16} />
          </button>
        )}
        <Outlet />
      </main>
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
      <CreateBoardModal open={!!createBoard} folderId={createBoard?.folderId ?? null} ai={!!createBoard?.ai} onClose={() => setCreateBoard(null)} />
    </div>
  );
}

function Sidebar({ onSearch, onCollapse, onCreateBoard }: { onSearch: () => void; onCollapse: () => void; onCreateBoard: (folderId?: string | null) => void }) {
  const { me, workspaces, workspace, setWorkspaceId, tree, unread, logout, refreshTree, refreshWorkspaces, isFavorite, updateMe } = useAppPlus();
  const nav = useNavigate();
  const [openFolders, setOpenFolders] = useState<Record<string, boolean>>(() => JSON.parse(localStorage.getItem("dw:folders") ?? "{}"));
  const toggleFolder = (id: string) => {
    const next = { ...openFolders, [id]: !openFolders[id] };
    setOpenFolders(next);
    localStorage.setItem("dw:folders", JSON.stringify(next));
  };
  const favBoards = tree?.boards.filter((b) => isFavorite("board", b.id)) ?? [];
  const favDocs = tree?.docs.filter((d) => isFavorite("doc", d.id)) ?? [];
  const favDash = tree?.dashboards.filter((d) => isFavorite("dashboard", d.id)) ?? [];

  const newDoc = async (folderId: string | null = null) => {
    if (!workspace) return;
    const r = await api.post<{ id: string }>("/docs", { workspaceId: workspace.id, title: "Untitled doc", folderId });
    await refreshTree();
    nav(`/docs/${r.id}`);
  };
  const newDashboard = async () => {
    if (!workspace) return;
    const name = await promptDialog("Dashboard name", "New dashboard");
    if (!name) return;
    const r = await api.post<{ id: string }>("/dashboards", { workspaceId: workspace.id, name, boardIds: tree?.boards.slice(0, 5).map((b) => b.id) ?? [] });
    await refreshTree();
    nav(`/dashboards/${r.id}`);
  };
  const newFolder = async () => {
    if (!workspace) return;
    const name = await promptDialog("Folder name", "New folder");
    if (!name) return;
    await api.post(`/workspaces/${workspace.id}/folders`, { name });
    await refreshTree();
  };

  const rootFolders = tree?.folders.filter((f) => !f.parent_id) ?? [];
  const entries = (folderId: string | null) => [
    ...(tree?.boards.filter((b) => (b.folder_id ?? null) === folderId && !b.is_template).map((b) => ({ kind: "board" as const, id: b.id, name: b.name, icon: b.icon, position: b.position, private: b.kind === "private" })) ?? []),
    ...(tree?.docs.filter((d) => (d.folder_id ?? null) === folderId).map((d) => ({ kind: "doc" as const, id: d.id, name: d.title, icon: d.icon, position: d.position + 1e9, private: false })) ?? []),
    ...(folderId === null ? tree?.dashboards.map((d) => ({ kind: "dashboard" as const, id: d.id, name: d.name, icon: null, position: d.position + 2e9, private: false })) ?? [] : []),
  ].sort((a, b) => a.position - b.position);

  return (
    <aside className="w-[260px] shrink-0 bg-surface border-r border-line-soft flex flex-col h-full">
      <div className="flex items-center justify-between px-3 h-14">
        <NavLink to="/"><Logo size={24} /></NavLink>
        <button className="icon-btn" onClick={onCollapse} title="Collapse sidebar"><PanelLeftClose size={16} /></button>
      </div>
      <nav className="px-2 grid gap-0.5">
        <SideLink to="/" icon={<Home size={16} />} end>Home</SideLink>
        <SideLink to="/my-work" icon={<Briefcase size={16} />}>My work</SideLink>
        <SideLink to="/inbox" icon={<Bell size={16} />} badge={unread}>Inbox</SideLink>
        <button className="flex items-center gap-2.5 px-2.5 h-8 rounded-md text-fg-2 hover:bg-hover hover:text-fg text-sm" onClick={onSearch}>
          <Search size={16} /> <span className="flex-1 text-left">Search</span> <span className="kbd">⌘K</span>
        </button>
        <SideLink to="/goals" icon={<Target size={16} />}>Goals</SideLink>
      </nav>

      {(favBoards.length > 0 || favDocs.length > 0 || favDash.length > 0) && (
        <div className="px-2 mt-4">
          <div className="px-2.5 text-[11px] uppercase tracking-wide font-semibold text-fg-3 mb-1 flex items-center gap-1"><Star size={11} /> Favorites</div>
          {favBoards.map((b) => <SideLink key={b.id} to={`/boards/${b.id}`} icon={<span className="w-4 text-center">{b.icon ?? "📋"}</span>}>{b.name}</SideLink>)}
          {favDocs.map((d) => <SideLink key={d.id} to={`/docs/${d.id}`} icon={<span className="w-4 text-center">{d.icon ?? "📄"}</span>}>{d.title}</SideLink>)}
          {favDash.map((d) => <SideLink key={d.id} to={`/dashboards/${d.id}`} icon={<LayoutDashboard size={16} />}>{d.name}</SideLink>)}
        </div>
      )}

      <div className="mt-4 mx-2 border-t border-line-soft pt-3 flex-1 min-h-0 flex flex-col">
        <div className="flex items-center gap-1 px-1 mb-2">
          <Dropdown
            width={260}
            trigger={({ toggle, ref }) => (
              <button ref={ref} onClick={toggle} className="flex-1 flex items-center gap-2 px-1.5 h-9 rounded-md hover:bg-hover min-w-0">
                <span className="w-6 h-6 rounded-md text-white text-xs font-bold flex items-center justify-center shrink-0" style={{ background: workspace?.color ?? "#6161ff" }}>{workspace?.icon ?? workspace?.name?.[0]?.toUpperCase()}</span>
                <span className="font-semibold truncate">{workspace?.name ?? "Workspace"}</span>
                <ChevronDown size={14} className="text-fg-3 shrink-0" />
              </button>
            )}
          >
            {(close) => (
              <div className="menu">
                <MenuLabel>Workspaces</MenuLabel>
                {workspaces.map((w) => (
                  <MenuItem key={w.id} active={w.id === workspace?.id} icon={<span className="w-4 h-4 rounded text-[10px] text-white flex items-center justify-center" style={{ background: w.color }}>{w.name[0]}</span>} onClick={() => { setWorkspaceId(w.id); close(); nav("/"); }}>
                    {w.name}
                  </MenuItem>
                ))}
                <MenuDivider />
                <MenuItem icon={<Plus size={14} />} onClick={async () => {
                  close();
                  const name = await promptDialog("New workspace name");
                  if (!name) return;
                  const r = await api.post<{ id: string }>("/workspaces", { name }).catch(toastError);
                  if (r) { await refreshWorkspaces(); setWorkspaceId(r.id); nav("/"); }
                }}>New workspace</MenuItem>
                <MenuItem icon={<Settings size={14} />} onClick={() => { close(); nav("/workspace"); }}>Workspace settings</MenuItem>
              </div>
            )}
          </Dropdown>
          <Dropdown
            placement="bottom-end"
            trigger={({ toggle, ref }) => (
              <button ref={ref} onClick={toggle} className="w-8 h-8 rounded-md bg-primary text-white flex items-center justify-center hover:bg-primary-hover" title="Add">
                <Plus size={16} />
              </button>
            )}
          >
            {(close) => (
              <div className="menu">
                <MenuItem icon={<span>📋</span>} onClick={() => { close(); onCreateBoard(null); }}>New board</MenuItem>
                <MenuItem icon={<Sparkles size={14} className="text-brand" />} onClick={() => { close(); window.dispatchEvent(new CustomEvent("dw:create-board", { detail: { ai: true } })); }}>Build board with AI</MenuItem>
                <MenuItem icon={<FileText size={14} />} onClick={() => { close(); newDoc(); }}>New doc</MenuItem>
                <MenuItem icon={<LayoutDashboard size={14} />} onClick={() => { close(); newDashboard(); }}>New dashboard</MenuItem>
                <MenuItem icon={<FolderPlus size={14} />} onClick={() => { close(); newFolder(); }}>New folder</MenuItem>
              </div>
            )}
          </Dropdown>
        </div>
        <div className="overflow-y-auto flex-1 -mx-2 px-2 pb-4">
          {rootFolders.map((f) => (
            <div key={f.id}>
              <div className="group flex items-center gap-1 px-1.5 h-8 rounded-md hover:bg-hover cursor-pointer text-sm" onClick={() => toggleFolder(f.id)}>
                {openFolders[f.id] ? <ChevronDown size={14} className="text-fg-3" /> : <ChevronRight size={14} className="text-fg-3" />}
                <Folder size={15} style={{ color: f.color ?? undefined }} className="text-fg-2" />
                <span className="flex-1 truncate">{f.name}</span>
                <FolderMenu folderId={f.id} name={f.name} onCreateBoard={() => onCreateBoard(f.id)} onNewDoc={() => newDoc(f.id)} />
              </div>
              {openFolders[f.id] && <div className="pl-4">{entries(f.id).map((e) => <TreeEntry key={e.id} e={e} />)}</div>}
            </div>
          ))}
          {entries(null).map((e) => <TreeEntry key={e.kind + e.id} e={e} />)}
          {tree && !tree.boards.length && !tree.docs.length && (
            <button className="w-full mt-2 text-left text-sm text-fg-2 p-3 rounded-lg border border-dashed border-line hover:bg-hover" onClick={() => onCreateBoard(null)}>
              ✨ Create your first board
            </button>
          )}
        </div>
      </div>

      <div className="border-t border-line-soft p-2 flex items-center gap-2">
        <Dropdown
          placement="bottom-start"
          trigger={({ toggle, ref }) => (
            <button ref={ref} onClick={toggle} className="flex items-center gap-2 flex-1 min-w-0 rounded-md hover:bg-hover p-1.5">
              <Avatar user={me} size={28} />
              <span className="truncate text-sm font-medium">{me?.name}</span>
            </button>
          )}
        >
          {(close) => (
            <div className="menu">
              <MenuItem icon={<UserIcon size={14} />} onClick={() => { close(); nav("/account"); }}>My profile</MenuItem>
              <MenuItem icon={<Settings size={14} />} onClick={() => { close(); nav("/workspace"); }}>Workspace & members</MenuItem>
              <MenuItem icon={<Trash2 size={14} />} onClick={() => { close(); nav("/trash"); }}>Archive & trash</MenuItem>
              <MenuDivider />
              <MenuLabel>Theme</MenuLabel>
              {(["light", "dark", "system"] as const).map((t) => (
                <MenuItem key={t} active={(me?.settings.theme ?? "system") === t} icon={t === "light" ? <Sun size={14} /> : t === "dark" ? <Moon size={14} /> : <Monitor size={14} />} onClick={() => updateMe({ settings: { theme: t } })}>
                  {t[0].toUpperCase() + t.slice(1)}
                </MenuItem>
              ))}
              <MenuDivider />
              <MenuItem icon={<LogOut size={14} />} onClick={() => { close(); logout(); }}>Log out</MenuItem>
            </div>
          )}
        </Dropdown>
      </div>
    </aside>
  );
}

function useAppPlus() {
  const app = useApp();
  return {
    ...app,
    updateMe: async (p: { settings?: Record<string, unknown> }) => {
      await api.patch("/auth/me", p).catch(toastError);
      if (p.settings?.theme) localStorage.setItem("dw:theme", JSON.stringify(p.settings.theme));
      await app.refreshMe();
    },
  };
}

function FolderMenu({ folderId, name, onCreateBoard, onNewDoc }: { folderId: string; name: string; onCreateBoard: () => void; onNewDoc: () => void }) {
  const { workspace, refreshTree } = useApp();
  return (
    <Dropdown
      placement="bottom-end"
      trigger={({ toggle, ref }) => (
        <button ref={ref} onClick={(e) => { e.stopPropagation(); toggle(); }} className="opacity-0 group-hover:opacity-100 icon-btn w-6 h-6">
          <MoreHorizontal size={14} />
        </button>
      )}
    >
      {(close) => (
        <div className="menu" onClick={(e) => e.stopPropagation()}>
          <MenuItem icon={<Plus size={14} />} onClick={() => { close(); onCreateBoard(); }}>New board in folder</MenuItem>
          <MenuItem icon={<FileText size={14} />} onClick={() => { close(); onNewDoc(); }}>New doc in folder</MenuItem>
          <MenuItem icon={<Pencil size={14} />} onClick={async () => { close(); const n = await promptDialog("Rename folder", name); if (n) { await api.patch(`/workspaces/${workspace!.id}/folders/${folderId}`, { name: n }); refreshTree(); } }}>Rename</MenuItem>
          <MenuItem danger icon={<Trash2 size={14} />} onClick={async () => { close(); if (await confirmDialog(`Delete folder “${name}”? Boards inside move to the workspace root.`, { danger: true, ok: "Delete" })) { await api.del(`/workspaces/${workspace!.id}/folders/${folderId}`); refreshTree(); } }}>Delete folder</MenuItem>
        </div>
      )}
    </Dropdown>
  );
}

function TreeEntry({ e }: { e: { kind: "board" | "doc" | "dashboard"; id: string; name: string; icon?: string | null; private: boolean } }) {
  const to = e.kind === "board" ? `/boards/${e.id}` : e.kind === "doc" ? `/docs/${e.id}` : `/dashboards/${e.id}`;
  const icon = e.kind === "dashboard" ? <LayoutDashboard size={15} className="text-fg-2" /> : <span className="w-4 text-center text-[13px]">{e.icon ?? (e.kind === "doc" ? "📄" : "📋")}</span>;
  return (
    <SideLink to={to} icon={icon}>
      {e.name}
      {e.private && <span className="ml-1 text-fg-3 text-[10px]">🔒</span>}
    </SideLink>
  );
}

function SideLink({ to, icon, children, badge, end }: { to: string; icon: React.ReactNode; children: React.ReactNode; badge?: number; end?: boolean }) {
  const loc = useLocation();
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) => cn("flex items-center gap-2.5 px-2.5 h-8 rounded-md text-sm truncate", isActive && loc.pathname === to.split("?")[0] ? "bg-selected text-fg font-medium" : "text-fg-2 hover:bg-hover hover:text-fg")}
    >
      <span className="shrink-0 flex">{icon}</span>
      <span className="flex-1 truncate">{children}</span>
      {!!badge && <span className="bg-danger text-white text-[10px] font-bold rounded-full min-w-[18px] h-[18px] px-1 flex items-center justify-center">{badge > 99 ? "99+" : badge}</span>}
    </NavLink>
  );
}
