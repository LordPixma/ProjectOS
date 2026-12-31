// App shell: icon sidebar (nav, favourites, workspace tree, AI Copilot, workspace switcher)
// and a global top bar (breadcrumbs, search, live-sync status, notifications, create, profile).
import { useEffect, useState } from "react";
import { NavLink, Outlet, useNavigate, useLocation, Link } from "react-router";
import {
  Bell, ChevronDown, ChevronRight, FileText, Folder, LayoutDashboard, LogOut, Moon, MoreHorizontal, Plus, Search,
  Settings, Star, Sun, Target, Trash2, User as UserIcon, PanelLeftClose, PanelLeft, Sparkles, FolderPlus, Pencil, Monitor,
  ListChecks, Inbox, ArrowUpRight, Download, Folders, ChevronsUpDown, Radio, Menu, X, Timer,
} from "lucide-react";
import { useApp } from "../lib/app";
import { api } from "../lib/api";
import { cn } from "../lib/util";
import { Avatar, Dropdown, MenuDivider, MenuItem, MenuLabel, confirmDialog, promptDialog } from "./ui";
import { CommandPalette } from "./CommandPalette";
import { CreateBoardModal } from "./CreateBoardModal";
import { InstallBanner, OfflineBanner, PageBoundary, useInstall } from "./Pwa";
import { unsent } from "../lib/offline";
import { toastError } from "../lib/toast";

/** true at ≥1024px: the sidebar is docked; below that it becomes a slide-out drawer. */
function useWide() {
  const q = "(min-width: 1024px)";
  const [wide, setWide] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const m = matchMedia(q);
    const on = () => setWide(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}

export function Layout() {
  const wide = useWide();
  const loc = useLocation();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("dw:sidebar") === "1");
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  const { way: installWay, install, dialog: installDialog } = useInstall();
  const [createBoard, setCreateBoard] = useState<{ folderId?: string | null; ai?: boolean } | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      }
      if (e.key === "Escape") setDrawer(false);
    };
    const onCreate = (e: Event) => setCreateBoard({ folderId: (e as CustomEvent).detail?.folderId ?? null, ai: !!(e as CustomEvent).detail?.ai });
    window.addEventListener("keydown", onKey);
    window.addEventListener("dw:create-board", onCreate);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("dw:create-board", onCreate);
    };
  }, []);
  // close the drawer after navigating, and when the screen widens
  useEffect(() => setDrawer(false), [loc.pathname, loc.search, wide]);
  const setSidebar = (c: boolean) => {
    setCollapsed(c);
    localStorage.setItem("dw:sidebar", c ? "1" : "0");
  };
  const sidebar = (
    <Sidebar
      onCollapse={() => (wide ? setSidebar(true) : setDrawer(false))}
      collapseIcon={wide ? <PanelLeftClose size={16} /> : <X size={18} />}
      onCreateBoard={(folderId) => setCreateBoard({ folderId })}
    />
  );
  return (
    <div className="h-full flex">
      {wide && !collapsed && sidebar}
      {!wide && (
        <div className={cn("fixed inset-0 z-40 transition-[visibility] duration-200", drawer ? "visible" : "invisible")} aria-hidden={!drawer}>
          <div className={cn("absolute inset-0 bg-black/50 backdrop-blur-sm transition-opacity duration-200", drawer ? "opacity-100" : "opacity-0")} onClick={() => setDrawer(false)} />
          <div className={cn("safe-left absolute inset-y-0 left-0 max-w-[86vw] flex bg-bg shadow-pop transition-transform duration-200", drawer ? "translate-x-0" : "-translate-x-full")}>{sidebar}</div>
        </div>
      )}
      <main className="flex-1 min-w-0 flex flex-col">
        <OfflineBanner />
        <InstallBanner onInstall={install} />
        <TopBar
          menuButton={!wide || collapsed}
          onMenu={() => (wide ? setSidebar(false) : setDrawer(true))}
          onSearch={() => setPalette(true)}
          onCreateBoard={(ai) => setCreateBoard({ ai })}
          onInstall={installWay ? install : undefined}
        />
        <div className="flex-1 min-h-0 flex flex-col relative">
          <PageBoundary path={loc.pathname}>
            <Outlet />
          </PageBoundary>
        </div>
        <TabBar onBoards={() => setDrawer(true)} />
      </main>
      {installDialog}
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
      <CreateBoardModal open={!!createBoard} folderId={createBoard?.folderId ?? null} ai={!!createBoard?.ai} onClose={() => setCreateBoard(null)} />
    </div>
  );
}

/* ------------------------------------------------------------------ top bar */

const PAGE_NAMES: Record<string, string> = {
  "/": "Dashboard",
  "/my-work": "My work",
  "/inbox": "Inbox",
  "/goals": "Goals",
  "/time": "Timesheets",
  "/workspace": "Workspace settings",
  "/account": "My profile",
  "/trash": "Archive & trash",
};

function useCrumbs() {
  const { tree } = useApp();
  const loc = useLocation();
  const [, kind, id] = loc.pathname.split("/");
  if (PAGE_NAMES[loc.pathname]) return [PAGE_NAMES[loc.pathname]];
  if (kind === "boards") {
    const b = tree?.boards.find((x) => x.id === id);
    const f = b?.folder_id ? tree?.folders.find((x) => x.id === b.folder_id) : null;
    return [...(f ? [f.name] : ["Boards"]), b?.name ?? "Board"];
  }
  if (kind === "docs") return ["Docs", tree?.docs.find((x) => x.id === id)?.title ?? "Doc"];
  if (kind === "dashboards") return ["Dashboards", tree?.dashboards.find((x) => x.id === id)?.name ?? "Dashboard"];
  return [];
}

function TopBar({ menuButton, onMenu, onSearch, onCreateBoard, onInstall }: { menuButton: boolean; onMenu: () => void; onSearch: () => void; onCreateBoard: (ai: boolean) => void; onInstall?: () => void }) {
  const { me, workspace, unread, live, logout, refreshTree, tree, guest } = useApp();
  const updateMe = useUpdateMe();
  const nav = useNavigate();
  const crumbs = useCrumbs();
  const newDoc = async () => {
    if (!workspace) return;
    const r = await api.post<{ id: string }>("/docs", { workspaceId: workspace.id, title: "Untitled doc" }).catch(toastError);
    if (!r) return;
    await refreshTree();
    nav(`/docs/${r.id}`);
  };
  const newDashboard = async () => {
    if (!workspace) return;
    const name = await promptDialog("Dashboard name", "New dashboard");
    if (!name) return;
    const r = await api.post<{ id: string }>("/dashboards", { workspaceId: workspace.id, name, boardIds: tree?.boards.slice(0, 5).map((b) => b.id) ?? [] }).catch(toastError);
    if (!r) return;
    await refreshTree();
    nav(`/dashboards/${r.id}`);
  };
  return (
    <header className="h-14 sm:h-16 shrink-0 flex items-center gap-2 sm:gap-4 px-3 sm:px-5 border-b border-line-soft bg-bg/70 backdrop-blur-xl z-20">
      {menuButton && (
        <button className="icon-btn shrink-0" onClick={onMenu} title="Show sidebar" aria-label="Open navigation">
          <span className="lg:hidden"><Menu size={19} /></span>
          <span className="hidden lg:inline"><PanelLeft size={17} /></span>
        </button>
      )}
      <nav className="flex items-center gap-1.5 text-[13px] min-w-0 flex-1 md:flex-none md:shrink" aria-label="Breadcrumb">
        <span className="hidden sm:inline text-fg-3 truncate max-w-[160px]">{workspace?.name ?? "Workspace"}</span>
        {crumbs.map((c, i) => (
          <span key={i} className={cn("flex items-center gap-1.5 min-w-0", i < crumbs.length - 1 && "hidden md:flex")}>
            <ChevronRight size={13} className="text-fg-3 shrink-0 hidden sm:block" />
            <span className={cn("truncate max-w-[220px]", i === crumbs.length - 1 ? "text-fg font-medium" : "text-fg-3")}>{c}</span>
          </span>
        ))}
      </nav>

      <button onClick={onSearch} className="hidden md:flex items-center gap-2.5 h-9 flex-1 max-w-[440px] mx-auto px-3 rounded-xl border border-line bg-surface-2/70 text-fg-3 text-[13px] hover:border-primary/40 transition-colors">
        <Search size={15} />
        <span className="flex-1 text-left truncate">{guest ? "Search boards and items…" : "Search boards, items, or ask AI…"}</span>
        <span className="kbd">⌘K</span>
      </button>

      <div className="ml-auto flex items-center gap-1 sm:gap-2.5 shrink-0">
        <button className="icon-btn md:hidden" onClick={onSearch} title="Search" aria-label="Search"><Search size={17} /></button>
        <span className="pill hidden lg:inline-flex" style={{ ["--pill" as string]: live ? "var(--success)" : "var(--warning)" }} title={live ? "Realtime updates are connected" : "Reconnecting to realtime updates…"}>
          <Radio size={12} className={live ? "" : "animate-pulse"} /> {live ? "Live sync" : "Reconnecting"}
        </span>
        <Link to="/inbox" className="icon-btn relative" title="Inbox">
          <Bell size={17} />
          {unread > 0 && <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-accent shadow-[0_0_8px_var(--accent)]" />}
        </Link>
        {!guest && <Dropdown
          placement="bottom-end"
          trigger={({ toggle, ref }) => (
            <button ref={ref} onClick={toggle} className="btn-primary h-9 px-2.5 sm:px-3.5" aria-label="Create"><Plus size={16} /> <span className="hidden sm:inline">New board</span></button>
          )}
        >
          {(close) => (
            <div className="menu w-[220px]">
              <MenuItem icon={<LayoutDashboard size={14} />} onClick={() => { close(); onCreateBoard(false); }}>New board</MenuItem>
              <MenuItem icon={<Sparkles size={14} className="text-brand" />} onClick={() => { close(); onCreateBoard(true); }}>Build board with AI</MenuItem>
              <MenuItem icon={<FileText size={14} />} onClick={() => { close(); newDoc(); }}>New doc</MenuItem>
              <MenuItem icon={<LayoutDashboard size={14} />} onClick={() => { close(); newDashboard(); }}>New dashboard</MenuItem>
            </div>
          )}
        </Dropdown>}
        <Dropdown
          placement="bottom-end"
          trigger={({ toggle, ref }) => (
            <button ref={ref} onClick={toggle} className="flex items-center gap-2.5 rounded-xl hover:bg-hover pl-1 pr-2 py-1 transition-colors">
              <Avatar user={me} size={32} ring />
              <span className="hidden xl:block text-left leading-tight">
                <span className="block text-[13px] font-semibold text-fg truncate max-w-[140px]">{me?.name}</span>
                <span className="block text-[11px] text-fg-3 truncate max-w-[140px]">{me?.title || me?.email}</span>
              </span>
            </button>
          )}
        >
          {(close) => (
            <div className="menu w-[220px]">
              <MenuItem icon={<UserIcon size={14} />} onClick={() => { close(); nav("/account"); }}>My profile</MenuItem>
              <MenuItem icon={<Settings size={14} />} onClick={() => { close(); nav("/workspace"); }}>{guest ? "Workspace" : "Workspace & members"}</MenuItem>
              {!guest && <MenuItem icon={<Trash2 size={14} />} onClick={() => { close(); nav("/trash"); }}>Archive & trash</MenuItem>}
              {onInstall && <MenuItem icon={<Download size={14} />} onClick={() => { close(); onInstall(); }}>Install app</MenuItem>}
              <MenuDivider />
              <MenuLabel>Theme</MenuLabel>
              {(["dark", "light", "system"] as const).map((t) => (
                <MenuItem key={t} active={(me?.settings.theme ?? "dark") === t} icon={t === "light" ? <Sun size={14} /> : t === "dark" ? <Moon size={14} /> : <Monitor size={14} />} onClick={() => updateMe({ settings: { theme: t } })}>
                  {t[0].toUpperCase() + t.slice(1)}
                </MenuItem>
              ))}
              <MenuDivider />
              <MenuItem icon={<LogOut size={14} />} onClick={async () => {
                close();
                const n = unsent();
                if (n && !(await confirmDialog(`${n} change${n === 1 ? " hasn't" : "s haven't"} been sent yet. Logging out deletes ${n === 1 ? "it" : "them"}.`, { danger: true, ok: "Log out" }))) return;
                logout().catch(toastError);
              }}>Log out</MenuItem>
            </div>
          )}
        </Dropdown>
      </div>
    </header>
  );
}

/* ------------------------------------------------------------------ phone tab bar */

function TabBar({ onBoards }: { onBoards: () => void }) {
  const { unread } = useApp();
  const loc = useLocation();
  const inBoards = /^\/(boards|docs|dashboards)\//.test(loc.pathname);
  const tab = (active: boolean) => cn("flex-1 h-14 flex flex-col items-center justify-center gap-1 text-[11px] font-medium", active ? "text-primary" : "text-fg-3");
  return (
    <nav className="phone-only shrink-0 border-t border-line-soft bg-bg z-20 pb-[env(safe-area-inset-bottom)]" aria-label="Main">
      <NavLink to="/" end className={({ isActive }) => tab(isActive)}><LayoutDashboard size={20} />Dashboard</NavLink>
      <NavLink to="/my-work" className={({ isActive }) => tab(isActive)}><ListChecks size={20} />My work</NavLink>
      <button className={tab(inBoards)} onClick={onBoards}><Folders size={20} />Boards</button>
      <NavLink to="/inbox" className={({ isActive }) => tab(isActive)} aria-label={unread ? `Inbox, ${unread} unread` : "Inbox"}>
        <span className="relative">
          <Inbox size={20} />
          {unread > 0 && <span className="absolute -top-1.5 left-3 min-w-4 h-4 px-1 rounded-full bg-danger text-white text-[10px] leading-4 text-center">{unread > 99 ? "99+" : unread}</span>}
        </span>
        Inbox
      </NavLink>
    </nav>
  );
}

/* ------------------------------------------------------------------ sidebar */

function Sidebar({ onCollapse, collapseIcon, onCreateBoard }: { onCollapse: () => void; collapseIcon: React.ReactNode; onCreateBoard: (folderId?: string | null) => void }) {
  const { workspace, tree, guest, unread, refreshTree, isFavorite } = useApp();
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
    <aside className="w-[256px] shrink-0 border-r border-line-soft bg-surface/60 backdrop-blur-xl flex flex-col h-full max-w-full">
      <div className="flex items-center gap-2.5 px-4 h-16 shrink-0">
        <NavLink to="/" className="flex items-center gap-2.5 min-w-0">
          <img src="/favicon.svg" width={30} height={30} alt="" className="drop-shadow-[0_0_10px_rgba(34,211,238,0.35)]" />
          <span className="leading-tight min-w-0">
            <span className="block font-bold tracking-tight text-[17px]">Project<span className="grad-text">OS</span></span>
            <span className="tag mt-0.5" style={{ ["--tag" as string]: "var(--text-3)" }}>Work management</span>
          </span>
        </NavLink>
        <button className="icon-btn ml-auto" onClick={onCollapse} title="Close sidebar">{collapseIcon}</button>
      </div>

      <nav className="px-3 grid gap-0.5 mt-1">
        <SideLink to="/" icon={<LayoutDashboard size={17} />} end>Dashboard</SideLink>
        <SideLink to="/my-work" icon={<ListChecks size={17} />}>My work</SideLink>
        <SideLink to="/inbox" icon={<Inbox size={17} />} badge={unread}>Inbox</SideLink>
        {!guest && (
          <>
            <SideLink to="/time" icon={<Timer size={17} />}>Timesheets</SideLink>
            <SideLink to="/goals" icon={<Target size={17} />}>Goals</SideLink>
            <SideLink to="/trash" icon={<Trash2 size={17} />}>Archive</SideLink>
            <SideLink to="/workspace" icon={<Settings size={17} />}>Settings</SideLink>
          </>
        )}
      </nav>

      <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-3 mt-4">
        {(favBoards.length > 0 || favDocs.length > 0 || favDash.length > 0) && (
          <div className="mb-4">
            <SectionLabel icon={<Star size={11} />}>Favorites</SectionLabel>
            {favBoards.map((b) => <SideLink key={b.id} to={`/boards/${b.id}`} icon={<span className="w-[17px] text-center">{b.icon ?? "📋"}</span>}>{b.name}</SideLink>)}
            {favDocs.map((d) => <SideLink key={d.id} to={`/docs/${d.id}`} icon={<span className="w-[17px] text-center">{d.icon ?? "📄"}</span>}>{d.title}</SideLink>)}
            {favDash.map((d) => <SideLink key={d.id} to={`/dashboards/${d.id}`} icon={<LayoutDashboard size={16} />}>{d.name}</SideLink>)}
          </div>
        )}

        <div className="flex items-center justify-between pr-1">
          <SectionLabel>{guest ? "Shared with you" : "Boards & docs"}</SectionLabel>
          {!guest && <Dropdown
            placement="bottom-end"
            trigger={({ toggle, ref }) => (
              <button ref={ref} onClick={toggle} className="icon-btn w-6 h-6 -mt-1" title="Add">
                <Plus size={15} />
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
          </Dropdown>}
        </div>
        {rootFolders.map((f) => (
          <div key={f.id}>
            <div className="group flex items-center gap-1.5 px-2 h-8 rounded-lg hover:bg-hover cursor-pointer text-[13px] text-fg-2" onClick={() => toggleFolder(f.id)}>
              {openFolders[f.id] ? <ChevronDown size={13} className="text-fg-3" /> : <ChevronRight size={13} className="text-fg-3" />}
              <Folder size={15} style={{ color: f.color ?? undefined }} />
              <span className="flex-1 truncate">{f.name}</span>
              {!guest && <FolderMenu folderId={f.id} name={f.name} onCreateBoard={() => onCreateBoard(f.id)} onNewDoc={() => newDoc(f.id)} />}
            </div>
            {openFolders[f.id] && <div className="pl-4">{entries(f.id).map((e) => <TreeEntry key={e.id} e={e} />)}</div>}
          </div>
        ))}
        {entries(null).map((e) => <TreeEntry key={e.kind + e.id} e={e} />)}
        {tree && !guest && !tree.boards.length && !tree.docs.length && (
          <button className="w-full mt-2 text-left text-[13px] text-fg-2 p-3 rounded-xl border border-dashed border-line hover:bg-hover" onClick={() => onCreateBoard(null)}>
            ✨ Create your first board
          </button>
        )}
      </div>

      <div className="p-3 grid gap-2.5 border-t border-line-soft">
        {!guest && <CopilotCard />}
        <WorkspaceSwitcher />
      </div>
    </aside>
  );
}

function SectionLabel({ children, icon }: { children: React.ReactNode; icon?: React.ReactNode }) {
  return <div className="px-2 mb-1.5 text-[10.5px] uppercase tracking-[0.12em] font-semibold text-fg-3 flex items-center gap-1">{icon}{children}</div>;
}

/** Sidebar entry point to the workspace AI (semantic search + Workers AI answers). */
function CopilotCard() {
  const { tree } = useApp();
  const nav = useNavigate();
  const boards = tree?.boards.filter((b) => !b.is_template).length ?? 0;
  return (
    <button
      onClick={() => nav("/?ask=1")}
      className="group relative text-left rounded-xl border border-accent/25 p-3 overflow-hidden transition-colors hover:border-accent/50"
      style={{ background: "linear-gradient(160deg, color-mix(in srgb, var(--accent) 10%, var(--surface)), color-mix(in srgb, var(--brand) 8%, var(--surface)))" }}
    >
      <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-accent">
        <Sparkles size={13} /> AI COPILOT
        <ArrowUpRight size={14} className="ml-auto text-fg-3 group-hover:text-accent transition-colors" />
      </div>
      <Waveform />
      <div className="text-[11px] text-fg-3 flex items-center gap-1.5">
        <span className="w-1.5 h-1.5 rounded-full bg-success shadow-[0_0_6px_var(--success)]" />
        Ready · {boards} {boards === 1 ? "board" : "boards"} searchable
      </div>
    </button>
  );
}

function Waveform() {
  const bars = [5, 9, 14, 10, 18, 24, 16, 26, 20, 12, 22, 28, 18, 10, 16, 22, 14, 8, 12, 6];
  return (
    <div className="flex items-center justify-center gap-[3px] h-9 my-1.5 animate-wave" aria-hidden>
      {bars.map((h, i) => (
        <span key={i} className="w-[3px] rounded-full" style={{ height: h, animationDelay: `${(i % 7) * 0.12}s`, background: "var(--grad)", opacity: 0.85 }} />
      ))}
    </div>
  );
}

function WorkspaceSwitcher() {
  const { workspaces, workspace, setWorkspaceId, refreshWorkspaces } = useApp();
  const nav = useNavigate();
  return (
    <Dropdown
      width={232}
      trigger={({ toggle, ref }) => (
        <button ref={ref} onClick={toggle} className="flex items-center gap-2.5 px-2.5 h-11 rounded-xl border border-line-soft bg-surface-2/70 hover:bg-hover min-w-0 transition-colors">
          <span className="w-6 h-6 rounded-md text-white text-xs font-bold flex items-center justify-center shrink-0" style={{ background: workspace?.color ?? "#6161ff" }}>{workspace?.icon ?? workspace?.name?.[0]?.toUpperCase()}</span>
          <span className="flex-1 text-left font-semibold text-[13px] truncate">{workspace?.name ?? "Workspace"}</span>
          <ChevronsUpDown size={14} className="text-fg-3 shrink-0" />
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
  );
}

function useUpdateMe() {
  const { refreshMe } = useApp();
  return async (p: { settings?: Record<string, unknown> }) => {
    await api.patch("/auth/me", p).catch(toastError);
    if (p.settings?.theme) localStorage.setItem("dw:theme", JSON.stringify(p.settings.theme));
    await refreshMe();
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
  const icon = e.kind === "dashboard" ? <LayoutDashboard size={15} /> : <span className="w-[17px] text-center text-[13px]">{e.icon ?? (e.kind === "doc" ? "📄" : "📋")}</span>;
  return (
    <SideLink to={to} icon={icon} small>
      {e.name}
      {e.private && <span className="ml-1 text-fg-3 text-[10px]">🔒</span>}
    </SideLink>
  );
}

function SideLink({ to, icon, children, badge, end, small }: { to: string; icon: React.ReactNode; children: React.ReactNode; badge?: number; end?: boolean; small?: boolean }) {
  const loc = useLocation();
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) => {
        const active = isActive && loc.pathname === to.split("?")[0];
        return cn(
          "relative flex items-center gap-3 px-2.5 rounded-lg truncate transition-colors",
          small ? "h-8 text-[13px]" : "h-9 text-sm",
          active
            ? "text-fg font-medium bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-[3px] before:rounded-full before:bg-accent before:shadow-[0_0_10px_var(--accent)] [&_svg]:text-accent"
            : "text-fg-2 hover:bg-hover hover:text-fg",
        );
      }}
    >
      <span className="shrink-0 flex">{icon}</span>
      <span className="flex-1 truncate">{children}</span>
      {!!badge && <span className="bg-accent text-[#04121a] text-[10px] font-bold rounded-full min-w-[18px] h-[18px] px-1 flex items-center justify-center">{badge > 99 ? "99+" : badge}</span>}
    </NavLink>
  );
}
