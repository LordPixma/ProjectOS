import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import {
  Activity, ArrowUpDown, ChevronDown, Copy, Download, EyeOff, Filter, Info, Lock, MoreHorizontal, Plus, Search, Share2, Sparkles,
  Star, Trash2, Upload, User as UserIcon, Users, Workflow, X, Plug, Archive, Bookmark, Globe, Pencil,
} from "lucide-react";
import type { FilterRule, View, ViewSettings, ViewType } from "../../shared/types";
import { BoardCtx, applyView, useBoard } from "../lib/board";
import { useApp } from "../lib/app";
import { api } from "../lib/api";
import { cn } from "../lib/util";
import { toast, toastError } from "../lib/toast";
import { Avatar, AvatarStack, Dropdown, EmojiGrid, EmptyState, Icon, InlineEdit, MenuDivider, MenuItem, MenuLabel, PageLoader, Popover, confirmDialog, promptDialog } from "../components/ui";
import { VIEW_COMPONENTS, VIEW_TYPES } from "../views";
import { FilterBuilder, SortBuilder } from "../components/board/FilterBuilder";
import { ItemPanel } from "../components/ItemPanel";

const AutomationsPanel = lazy(() => import("../components/board/AutomationsPanel"));
const AIPanel = lazy(() => import("../components/board/AIPanel"));
const ActivityPanel = lazy(() => import("../components/board/ActivityPanel"));
const ImportModal = lazy(() => import("../components/board/ImportModal"));
const BoardSettingsModal = lazy(() => import("../components/board/BoardSettingsModal"));

type Panel = null | "automations" | "ai" | "activity" | "import" | "settings";

export default function BoardPage() {
  const { id } = useParams();
  const { me, isFavorite, toggleFavorite, refreshTree } = useApp();
  const board = useBoard(id, { meId: me?.id });
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const [search, setSearch] = useState("");
  const [personId, setPersonId] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const itemId = params.get("item");

  const views = board.derived?.views ?? [];
  const viewId = params.get("view") ?? views[0]?.id;
  const view = views.find((v) => v.id === viewId) ?? views[0];

  // presence: announce which item I'm looking at
  useEffect(() => {
    if (board.connected) board.send({ t: "presence", itemId: itemId ?? null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId, board.connected]);

  const items = useMemo(() => {
    if (!board.derived || !view) return [];
    const s: ViewSettings = { ...view.settings, search, personId: personId ?? undefined };
    return applyView(board.derived.topItems, board.derived.columns, s, me?.id, board.derived.ctx);
  }, [board.derived, view, search, personId, me?.id]);

  if (board.error) return <EmptyState icon="🔍" title={navigator.onLine ? "Board not found" : "You're offline"}>{board.error}</EmptyState>;
  if (!board.bundle || !board.derived || !view) return <PageLoader />;

  const b = board.bundle.board;
  const openItem = (iid: string) => setParams((p) => { p.set("item", iid); return p; });
  const closeItem = () => setParams((p) => { p.delete("item"); return p; });
  const setView = (vid: string) => setParams((p) => { p.set("view", vid); return p; });
  const updateSettings = (s: Partial<ViewSettings>) => board.actions.updateView(view.id, { settings: s as ViewSettings });
  const ViewComp = VIEW_COMPONENTS[view.type] ?? VIEW_COMPONENTS.table;
  const others = board.presence.filter((p, i, arr) => p.userId !== me?.id && arr.findIndex((x) => x.userId === p.userId) === i);
  const filterCount = view.settings.filters?.length ?? 0;
  const sortCount = view.settings.sort?.length ?? 0;
  const ro = board.readOnly;
  const manage = board.canManage;
  const guest = !!b.guest;

  const addView = async (type: ViewType) => {
    const def = VIEW_TYPES.find((v) => v.type === type)!;
    const cols = board.derived!.columns;
    const settings: ViewSettings = {};
    if (type === "kanban") settings.groupBy = cols.find((c) => c.type === "status")?.id;
    if (type === "calendar") settings.dateColumnId = cols.find((c) => c.type === "date")?.id ?? cols.find((c) => c.type === "timeline")?.id;
    if (type === "timeline") settings.timelineColumnId = cols.find((c) => c.type === "timeline")?.id ?? cols.find((c) => c.type === "date")?.id;
    if (type === "workload") settings.personColumnId = cols.find((c) => c.type === "people")?.id;
    if (type === "chart") settings.chart = { type: "bar", xColumnId: cols.find((c) => c.type === "status")?.id ?? "group", agg: "count" };
    if (type === "form") settings.form = { title: b.name, description: "", isPublic: true, fields: cols.filter((c) => !["formula", "progress", "mirror", "creation_log", "last_updated", "item_id", "files", "people", "board_relation", "dependency"].includes(c.type)).map((c) => ({ columnId: c.id })) };
    const v = await board.actions.addView({ name: def.label, type, settings });
    setView(v.id);
  };

  return (
    <BoardCtx.Provider value={board}>
      <div className="flex-1 min-h-0 flex flex-col bg-surface">
        {/* Header */}
        <div className="px-4 sm:px-6 pt-4 pb-0 border-b border-line-soft">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <Dropdown trigger={({ toggle, ref }) => <button ref={ref} disabled={!manage} onClick={toggle} className="text-2xl w-9 h-9 rounded-md hover:bg-hover">{b.icon ?? "📋"}</button>}>
              {(close) => <div className="menu"><EmojiGrid onPick={(e) => { board.actions.updateBoard({ icon: e }); close(); refreshTree(); }} /></div>}
            </Dropdown>
            <InlineEdit value={b.name} disabled={!manage} className="text-xl sm:text-2xl font-semibold tracking-tight truncate min-w-0" inputClassName="text-xl sm:text-2xl font-semibold" onSave={(n) => { board.actions.updateBoard({ name: n }); refreshTree(); }} />
            {b.kind === "private" && <Lock size={14} className="text-fg-3" />}
            {b.kind === "shareable" && <Share2 size={14} className="text-fg-3" />}
            <button className={cn("icon-btn", isFavorite("board", b.id) && "text-[#ffcb00]")} onClick={() => toggleFavorite("board", b.id)} title="Favorite">
              <Star size={16} className={isFavorite("board", b.id) ? "fill-current" : ""} />
            </button>
            <BoardInfo />
            <div className="ml-auto flex items-center gap-1 sm:gap-2 shrink-0">
              {others.length > 0 && (
                <div className="flex items-center gap-1.5 mr-1" title={others.map((o) => o.name).join(", ") + " viewing now"}>
                  <span className="w-2 h-2 rounded-full bg-success animate-pulse" />
                  <AvatarStack users={others.map((o) => ({ id: o.userId, name: o.name, color: o.color }))} size={26} max={4} />
                </div>
              )}
              <button className="btn-ghost max-md:!px-2" onClick={() => setPanel("ai")} title="AI"><Sparkles size={15} className="text-brand" /> <span className="hidden md:inline">AI</span></button>
              <button className="btn-ghost max-md:!px-2" onClick={() => setPanel("activity")} title="Activity"><Activity size={15} /> <span className="hidden md:inline">Activity</span></button>
              {manage && <button className="btn-ghost max-md:!px-2" onClick={() => setPanel("automations")} title="Automate"><Workflow size={15} /> <span className="hidden md:inline">Automate</span></button>}
              {!guest && <button className="btn-outline max-md:!px-2" onClick={() => setPanel("settings")} title="Invite"><Users size={15} /> <span className="hidden md:inline">Invite /</span> {board.bundle.members.length}</button>}
              <Dropdown placement="bottom-end" trigger={({ toggle, ref }) => <button ref={ref} onClick={toggle} className="icon-btn"><MoreHorizontal size={18} /></button>}>
                {(close) => (
                  <div className="menu">
                    <MenuItem icon={<Download size={14} />} onClick={() => { close(); window.open(`/api/boards/${b.id}/export.csv`); }}>Export to CSV / Excel</MenuItem>
                    {manage && <MenuItem icon={<Upload size={14} />} onClick={() => { close(); setPanel("import"); }}>Import from CSV</MenuItem>}
                    {!guest && <MenuItem icon={<Copy size={14} />} onClick={async () => { close(); const r = await api.post<{ id: string }>(`/boards/${b.id}/duplicate`, { withItems: true }).catch(toastError); if (r) { await refreshTree(); nav(`/boards/${r.id}`); } }}>Duplicate board</MenuItem>}
                    {manage && <MenuItem icon={<Bookmark size={14} />} onClick={async () => { close(); await api.post(`/boards/${b.id}/duplicate`, { withItems: false, name: `${b.name} template` }).then(async (r) => { await api.patch(`/boards/${(r as { id: string }).id}`, { is_template: 1 }); toast("Saved as template — find it under Create board"); refreshTree(); }).catch(toastError); }}>Save as template</MenuItem>}
                    {manage && <MenuItem icon={<Plug size={14} />} onClick={() => { close(); setPanel("settings"); }}>Integrations & webhooks</MenuItem>}
                    {!guest && <MenuItem icon={<Archive size={14} />} onClick={() => { close(); nav(`/trash?board=${b.id}`); }}>Archived items</MenuItem>}
                    {board.bundle!.board.my_role === "owner" && (
                      <>
                        <MenuDivider />
                        <MenuItem danger icon={<Trash2 size={14} />} onClick={async () => { close(); if (await confirmDialog(`Archive board “${b.name}”? You can restore it from Archive & trash.`, { danger: true, ok: "Archive board" })) { await api.del(`/boards/${b.id}`); await refreshTree(); nav("/"); } }}>Archive board</MenuItem>
                      </>
                    )}
                  </div>
                )}
              </Dropdown>
            </div>
          </div>
          {b.description && <p className="text-fg-2 text-sm mt-1 ml-11 line-clamp-1">{b.description}</p>}

          {/* View tabs */}
          <div className="flex items-center gap-0.5 mt-3 -mb-px overflow-x-auto">
            {views.map((v) => (
              <ViewTab key={v.id} v={v} active={v.id === view.id} onClick={() => setView(v.id)} onRename={manage ? (n) => board.actions.updateView(v.id, { name: n }) : undefined} onDelete={views.length > 1 && manage ? () => board.actions.deleteView(v.id) : undefined} />
            ))}
            {manage && (
              <Dropdown trigger={({ toggle, ref }) => <button ref={ref} onClick={toggle} className="icon-btn w-7 h-7 ml-1" title="Add view"><Plus size={15} /></button>}>
                {(close) => (
                  <div className="menu w-[260px]">
                    <MenuLabel>Board views</MenuLabel>
                    {VIEW_TYPES.map((t) => (
                      <button key={t.type} className="menu-item" onClick={() => { close(); addView(t.type); }}>
                        <Icon name={t.icon} size={15} className="text-fg-2" />
                        <span className="flex-1"><span className="block">{t.label}</span><span className="block text-[11px] text-fg-3">{t.description}</span></span>
                      </button>
                    ))}
                  </div>
                )}
              </Dropdown>
            )}
          </div>
        </div>

        {/* Toolbar */}
        {view.type !== "form" && (
          <div className="px-4 sm:px-6 py-2.5 flex items-center gap-1.5 flex-wrap">
            {!ro && (
              <div className="flex">
                <button className={cn("btn-primary", manage && "rounded-r-none")} onClick={async () => { const it = await board.actions.addItem({ groupId: board.derived!.groups[0]?.id, name: `New ${b.item_noun}`, top: true }); openItem(it.id); }}>
                  New {b.item_noun}
                </button>
                {manage && <Dropdown placement="bottom-end" trigger={({ toggle, ref }) => <button ref={ref} onClick={toggle} className="btn-primary rounded-l-none border-l border-white/30 px-1.5"><ChevronDown size={14} /></button>}>
                  {(close) => (
                    <div className="menu">
                      <MenuItem icon={<Plus size={14} />} onClick={() => { close(); board.actions.addGroup(); }}>New group of {b.item_noun}s</MenuItem>
                      <MenuItem icon={<Sparkles size={14} className="text-brand" />} onClick={() => { close(); setPanel("ai"); }}>Generate {b.item_noun}s with AI</MenuItem>
                      <MenuItem icon={<Upload size={14} />} onClick={() => { close(); setPanel("import"); }}>Import {b.item_noun}s</MenuItem>
                    </div>
                  )}
                </Dropdown>}
              </div>
            )}
            <div className="relative">
              <Search size={14} className="absolute left-2.5 top-2.5 text-fg-3" />
              <input className="input h-8 pl-8 w-[180px] focus:w-[240px] transition-all" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
              {search && <button className="absolute right-2 top-2 text-fg-3" onClick={() => setSearch("")}><X size={14} /></button>}
            </div>
            <Dropdown width={260} trigger={({ toggle, ref }) => (
              <button ref={ref} onClick={toggle} className={cn("btn-ghost", personId && "bg-selected")}>
                {personId ? <Avatar user={board.derived!.users[personId]} size={20} /> : <UserIcon size={15} />} Person
              </button>
            )}>
              {(close) => (
                <div className="menu p-2">
                  <div className="text-xs text-fg-3 px-1 pb-2">Quick person filter</div>
                  <div className="flex flex-wrap gap-1.5">
                    {board.bundle!.members.map((m) => (
                      <button key={m.id} className={cn("rounded-full", personId === m.id && "ring-2 ring-primary")} onClick={() => { setPersonId(personId === m.id ? null : m.id); close(); }}>
                        <Avatar user={m} size={30} />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </Dropdown>
            <Dropdown width={560} trigger={({ toggle, ref }) => <button ref={ref} onClick={toggle} className={cn("btn-ghost", filterCount && "bg-selected")}><Filter size={15} /> Filter{filterCount ? ` / ${filterCount}` : ""}</button>}>
              {() => <FilterBuilder columns={board.derived!.columns} groups={board.derived!.groups} members={board.bundle!.members} rules={view.settings.filters ?? []} mode={view.settings.filterMode ?? "and"} onChange={(filters: FilterRule[], filterMode) => updateSettings({ filters, filterMode })} />}
            </Dropdown>
            <Dropdown width={420} trigger={({ toggle, ref }) => <button ref={ref} onClick={toggle} className={cn("btn-ghost", sortCount && "bg-selected")}><ArrowUpDown size={15} /> Sort{sortCount ? ` / ${sortCount}` : ""}</button>}>
              {() => <SortBuilder columns={board.derived!.columns} sort={view.settings.sort ?? []} onChange={(sort) => updateSettings({ sort })} />}
            </Dropdown>
            {view.type === "table" && (
              <Dropdown width={260} trigger={({ toggle, ref }) => <button ref={ref} onClick={toggle} className={cn("btn-ghost", view.settings.hiddenColumns?.length && "bg-selected")}><EyeOff size={15} /> Hide{view.settings.hiddenColumns?.length ? ` / ${view.settings.hiddenColumns.length}` : ""}</button>}>
                {() => (
                  <div className="menu p-2 max-h-[360px] overflow-y-auto">
                    {board.derived!.columns.map((c) => {
                      const hidden = view.settings.hiddenColumns?.includes(c.id);
                      return (
                        <label key={c.id} className="menu-item rounded">
                          <input type="checkbox" checked={!hidden} onChange={() => updateSettings({ hiddenColumns: hidden ? (view.settings.hiddenColumns ?? []).filter((x) => x !== c.id) : [...(view.settings.hiddenColumns ?? []), c.id] })} />
                          {c.title}
                        </label>
                      );
                    })}
                  </div>
                )}
              </Dropdown>
            )}
            {(filterCount > 0 || sortCount > 0 || personId || search) && (
              <button className="btn-ghost text-fg-2" onClick={() => { setSearch(""); setPersonId(null); updateSettings({ filters: [], sort: [] }); }}>Clear all</button>
            )}
            <span className="ml-auto text-xs text-fg-3 flex items-center gap-1.5">
              <span className={cn("w-1.5 h-1.5 rounded-full", board.connected ? "bg-success" : "bg-warning")} title={board.connected ? "Live" : "Reconnecting…"} />
              {items.length} {b.item_noun}s
            </span>
          </div>
        )}

        <div className="flex-1 min-h-0 relative flex flex-col">
          <Suspense fallback={<PageLoader />}>
            <ViewComp key={view.id} view={view} items={items} openItem={openItem} updateSettings={updateSettings} />
          </Suspense>
        </div>
      </div>

      {itemId && <ItemPanel itemId={itemId} onClose={closeItem} onOpenItem={openItem} />}
      <Suspense fallback={null}>
        {panel === "automations" && <AutomationsPanel onClose={() => setPanel(null)} />}
        {panel === "ai" && <AIPanel onClose={() => setPanel(null)} />}
        {panel === "activity" && <ActivityPanel onClose={() => setPanel(null)} onOpenItem={openItem} />}
        {panel === "import" && <ImportModal onClose={() => setPanel(null)} />}
        {panel === "settings" && <BoardSettingsModal onClose={() => setPanel(null)} />}
      </Suspense>
    </BoardCtx.Provider>
  );
}

function ViewTab({ v, active, onClick, onRename, onDelete }: { v: View; active: boolean; onClick: () => void; onRename?: (n: string) => void; onDelete?: () => void }) {
  const def = VIEW_TYPES.find((t) => t.type === v.type);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  return (
    <>
      <button
        onClick={onClick}
        onContextMenu={(e) => { if (!onRename) return; e.preventDefault(); setMenu(e.currentTarget); }}
        onDoubleClick={async () => { if (!onRename) return; const n = await promptDialog("Rename view", v.name); if (n) onRename(n); }}
        className={cn("flex items-center gap-1.5 px-3 h-9 text-sm border-b-2 whitespace-nowrap", active ? "border-primary text-fg font-medium" : "border-transparent text-fg-2 hover:text-fg hover:bg-hover rounded-t-md")}
      >
        <Icon name={def?.icon ?? "Table2"} size={14} />
        {v.name}
        {v.owner_id && <Lock size={10} className="text-fg-3" />}
      </button>
      <Popover anchor={menu} open={!!menu} onClose={() => setMenu(null)}>
        <div className="menu">
          <MenuItem icon={<Pencil size={14} />} onClick={async () => { setMenu(null); const n = await promptDialog("Rename view", v.name); if (n) onRename?.(n); }}>Rename</MenuItem>
          {onDelete && <MenuItem danger icon={<Trash2 size={14} />} onClick={() => { setMenu(null); onDelete(); }}>Delete view</MenuItem>}
        </div>
      </Popover>
    </>
  );
}

function BoardInfo() {
  const { bundle, actions, canManage } = useBoardRequired();
  const readOnly = !canManage;
  const [desc, setDesc] = useState(bundle.board.description ?? "");
  return (
    <Dropdown width={420} trigger={({ toggle, ref }) => <button ref={ref} onClick={toggle} className="icon-btn" title="Board info"><Info size={16} /></button>}>
      {() => (
        <div className="menu p-4">
          <div className="font-semibold mb-2">Board description</div>
          <textarea disabled={readOnly} rows={4} className="input" placeholder="What is this board for?" value={desc} onChange={(e) => setDesc(e.target.value)} onBlur={() => desc !== (bundle.board.description ?? "") && actions.updateBoard({ description: desc })} />
          <div className="grid grid-cols-2 gap-2 mt-3 text-xs text-fg-2">
            <div>Type: <b className="text-fg">{bundle.board.kind === "public" ? <><Globe size={11} className="inline" /> Main</> : bundle.board.kind}</b></div>
            <div>Your role: <b className="text-fg">{bundle.board.guest ? `guest (${bundle.board.my_role === "viewer" ? "can comment" : "can edit items"})` : bundle.board.my_role}</b></div>
            <div>Created: <b className="text-fg">{new Date(bundle.board.created_at).toLocaleDateString()}</b></div>
            <div>Items: <b className="text-fg">{bundle.items.length}</b></div>
          </div>
          {!readOnly && (
            <label className="label mt-3">Item name (singular)
              <input className="input mt-1" defaultValue={bundle.board.item_noun} onBlur={(e) => e.target.value && actions.updateBoard({ item_noun: e.target.value })} />
            </label>
          )}
        </div>
      )}
    </Dropdown>
  );
}

import { useBoardCtx as useBoardRequired } from "../lib/board";
