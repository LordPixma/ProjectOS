// The main monday-style table: coloured groups, inline-editable cells, column management,
// subitems, per-group summaries, drag & drop reordering and a bulk action bar.
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, GripVertical, MessageCircle, MoreHorizontal, Plus, Copy, Archive, Trash2, Palette, Pencil, X, ArrowRightLeft, Sparkles, CornerDownRight, ExternalLink, FoldVertical } from "lucide-react";
import type { Column, Group, Item } from "../../shared/types";
import type { ViewProps } from "./types";
import { useBoardCtx, between } from "../lib/board";
import { useCellEnv } from "../cells/useCellEnv";
import { Cell, type CellEnv } from "../cells/Cell";
import { ColorGrid, Dropdown, Icon, InlineEdit, MenuDivider, MenuItem, Popover, confirmDialog, promptDialog, AvatarStack } from "../components/ui";
import { ColumnMenu, AddColumnMenu } from "../components/board/ColumnMenu";
import { COLUMN_TYPE_MAP, numericValue, statusLabel, optionLabels } from "../../shared/columns";
import { computedValue } from "../../shared/derived";
import { cn, fmtDate, fmtRange } from "../lib/util";
import { api } from "../lib/api";
import { toast, toastError } from "../lib/toast";

const NAME_W = 360;

export default function TableView({ view, items, openItem, updateSettings }: ViewProps) {
  const b = useBoardCtx();
  const env = useCellEnv();
  const { derived, actions, readOnly, bundle } = b;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [drag, setDrag] = useState<{ id: string; overId?: string; overGroup?: string; after?: boolean } | null>(null);
  const hidden = new Set(view.settings.hiddenColumns ?? []);
  const columns = derived.columns.filter((c) => !hidden.has(c.id));
  const nameW = (bundle.board.settings.nameWidth as number) ?? NAME_W;
  const presenceByItem = useMemo(() => {
    const m = new Map<string, { id: string; name: string; color: string }[]>();
    for (const p of b.presence) if (p.itemId) m.set(p.itemId, [...(m.get(p.itemId) ?? []), { id: p.userId, name: p.name, color: p.color }]);
    return m;
  }, [b.presence]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setSelected(new Set());
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The name column stays put while the rest scrolls, so on a phone it may only take part of the width.
  const template = `6px 40px min(${nameW}px, 48vw) ${columns.map((c) => `${c.width}px`).join(" ")} 48px`;
  const byGroup = (gid: string) => items.filter((i) => i.group_id === gid);
  const sorted = !!view.settings.sort?.length;

  const onDrop = (target: Item | null, groupId: string) => {
    if (!drag || readOnly) return;
    const list = byGroup(groupId).filter((i) => i.id !== drag.id);
    let pos: number;
    if (!target) pos = between(list[list.length - 1]?.position, undefined);
    else {
      const idx = list.findIndex((i) => i.id === target.id);
      pos = drag.after ? between(list[idx]?.position, list[idx + 1]?.position) : between(list[idx - 1]?.position, list[idx]?.position);
    }
    actions.moveItem(drag.id, groupId, pos);
    setDrag(null);
  };

  const toggleSel = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <div className="absolute inset-0 overflow-auto pb-24" onClick={() => undefined}>
      <div className="min-w-max px-6">
        {derived.groups.map((g) => (
          <GroupSection
            key={g.id}
            group={g}
            items={byGroup(g.id)}
            columns={columns}
            template={template}
            env={env}
            selected={selected}
            toggleSel={toggleSel}
            setSelected={setSelected}
            expanded={expanded}
            setExpanded={setExpanded}
            openItem={openItem}
            drag={drag}
            setDrag={setDrag}
            onDrop={onDrop}
            sorted={sorted}
            presenceByItem={presenceByItem}
            onSort={(colId, dir) => updateSettings({ sort: [{ columnId: colId, dir }] })}
            onHide={(colId) => updateSettings({ hiddenColumns: [...(view.settings.hiddenColumns ?? []), colId] })}
            nameW={nameW}
          />
        ))}
        {!readOnly && (
          <button className="btn-outline mt-6 mb-10" onClick={() => actions.addGroup("New group", false)}>
            <Plus size={15} /> Add new group
          </button>
        )}
      </div>
      {selected.size > 0 && <BulkBar ids={[...selected]} clear={() => setSelected(new Set())} />}
    </div>
  );
}

interface GroupProps {
  group: Group;
  items: Item[];
  columns: Column[];
  template: string;
  env: CellEnv;
  selected: Set<string>;
  toggleSel: (id: string) => void;
  setSelected: (s: Set<string>) => void;
  expanded: Set<string>;
  setExpanded: (fn: (s: Set<string>) => Set<string>) => void;
  openItem: (id: string) => void;
  drag: { id: string; overId?: string; overGroup?: string; after?: boolean } | null;
  setDrag: (d: { id: string; overId?: string; overGroup?: string; after?: boolean } | null) => void;
  onDrop: (target: Item | null, groupId: string) => void;
  sorted: boolean;
  presenceByItem: Map<string, { id: string; name: string; color: string }[]>;
  onSort: (colId: string, dir: "asc" | "desc") => void;
  onHide: (colId: string) => void;
  nameW: number;
}

function GroupSection(p: GroupProps) {
  const { group: g, items, columns, template } = p;
  const { actions, readOnly, canManage, bundle, derived } = useBoardCtx();
  const collapsed = !!g.collapsed;
  const allSel = items.length > 0 && items.every((i) => p.selected.has(i.id));
  const [colorAnchor, setColorAnchor] = useState<HTMLElement | null>(null);

  if (collapsed)
    return (
      <div className="mt-6 flex items-stretch rounded-md border border-line-soft overflow-hidden bg-surface" style={{ width: "fit-content", minWidth: 600 }}>
        <div className="w-1.5" style={{ background: g.color }} />
        <button className="flex items-center gap-2 px-3 py-2.5" onClick={() => actions.updateGroup(g.id, { collapsed: 0 })}>
          <ChevronRight size={16} style={{ color: g.color }} />
          <span className="font-semibold" style={{ color: g.color }}>{g.name}</span>
          <span className="text-fg-3 text-sm">{items.length} {bundle.board.item_noun}s</span>
        </button>
        <div className="flex-1" />
        {columns.filter((c) => c.type === "status").slice(0, 1).map((c) => <div key={c.id} className="w-[200px] px-3 flex items-center"><Summary column={c} items={items} env={p.env} /></div>)}
      </div>
    );

  return (
    <div className="mt-6">
      {/* Group title */}
      <div className="flex items-center gap-1 mb-1 sticky left-6 w-fit group/gh">
        {canManage && (
          <Dropdown trigger={({ toggle, ref }) => <button ref={ref} onClick={toggle} className="icon-btn w-6 h-6 opacity-0 group-hover/gh:opacity-100"><MoreHorizontal size={15} /></button>}>
            {(close) => (
              <div className="menu">
                <MenuItem icon={<FoldVertical size={14} />} onClick={() => { close(); actions.updateGroup(g.id, { collapsed: 1 }); }}>Collapse group</MenuItem>
                <MenuItem icon={<FoldVertical size={14} />} onClick={() => { close(); derived.groups.forEach((x) => actions.updateGroup(x.id, { collapsed: 1 })); }}>Collapse all groups</MenuItem>
                <MenuItem icon={<Plus size={14} />} onClick={() => { close(); actions.addGroup("New group", false); }}>Add group</MenuItem>
                <MenuItem icon={<Pencil size={14} />} onClick={async () => { close(); const n = await promptDialog("Rename group", g.name); if (n) actions.updateGroup(g.id, { name: n }); }}>Rename group</MenuItem>
                <MenuItem icon={<Palette size={14} />} onClick={(e?: unknown) => { void e; close(); setColorAnchor(document.getElementById(`g-${g.id}`)); }}>Change group colour</MenuItem>
                <MenuItem icon={<Copy size={14} />} onClick={() => { close(); actions.duplicateGroup(g.id); }}>Duplicate group</MenuItem>
                <MenuDivider />
                <MenuItem icon={<Archive size={14} />} onClick={async () => { close(); await api.del(`/boards/${bundle.board.id}/groups/${g.id}?archive=1`).catch(toastError); actions.reload(); }}>Archive group</MenuItem>
                <MenuItem danger icon={<Trash2 size={14} />} onClick={async () => { close(); if (await confirmDialog(`Delete group “${g.name}” and its ${items.length} items?`, { danger: true, ok: "Delete" })) actions.deleteGroup(g.id); }}>Delete group</MenuItem>
              </div>
            )}
          </Dropdown>
        )}
        <button className="flex" onClick={() => actions.updateGroup(g.id, { collapsed: 1 })}><ChevronDown size={18} style={{ color: g.color }} /></button>
        <span id={`g-${g.id}`}>
          <InlineEdit value={g.name} disabled={!canManage} onSave={(n) => actions.updateGroup(g.id, { name: n })} className="font-semibold text-[17px]" inputClassName="font-semibold text-[17px]" />
        </span>
        <style>{`#g-${g.id} span{color:${g.color}}`}</style>
        <span className="text-fg-3 text-sm ml-2 opacity-0 group-hover/gh:opacity-100">{items.length} {bundle.board.item_noun}s</span>
        <Popover anchor={colorAnchor} open={!!colorAnchor} onClose={() => setColorAnchor(null)}>
          <div className="menu"><ColorGrid value={g.color} onChange={(c) => { actions.updateGroup(g.id, { color: c }); setColorAnchor(null); }} /></div>
        </Popover>
      </div>

      <div className="rounded-md border-l-0 bg-surface" style={{ width: "fit-content" }}>
        {/* Header */}
        <div className="grid sticky top-0 z-20 bg-surface" style={{ gridTemplateColumns: template }}>
          <div className="rounded-tl-md sticky left-0 z-10" style={{ background: g.color }} />
          <div className="cell border-t sticky left-[6px] z-10 bg-surface">
            <input type="checkbox" className="accent-[var(--primary)]" checked={allSel} onChange={() => { const n = new Set(p.selected); items.forEach((i) => (allSel ? n.delete(i.id) : n.add(i.id))); p.setSelected(n); }} />
          </div>
          <div className="cell border-t justify-start px-3 text-fg-2 sticky z-10 bg-surface" style={{ left: 46 }}>
            {bundle.board.item_noun[0].toUpperCase() + bundle.board.item_noun.slice(1)}
          </div>
          {columns.map((c) => <HeaderCell key={c.id} column={c} onSort={p.onSort} onHide={p.onHide} />)}
          <div className="cell border-t border-r-0">
            {canManage && (
              <Dropdown placement="bottom-end" trigger={({ toggle, ref }) => <button ref={ref} onClick={toggle} className="icon-btn w-7 h-7" title="Add column"><Plus size={16} /></button>}>
                {(close) => <AddColumnMenu close={close} />}
              </Dropdown>
            )}
          </div>
        </div>

        {/* Rows */}
        {items.map((it) => (
          <Fragment key={it.id}>
            <Row {...p} item={it} color={g.color} />
            {p.expanded.has(it.id) && <Subitems parent={it} {...p} color={g.color} />}
          </Fragment>
        ))}

        {/* Add item */}
        {!readOnly && <AddRow group={g} template={template} onDragOver={() => p.drag && p.setDrag({ ...p.drag, overGroup: g.id, overId: undefined })} onDrop={() => p.onDrop(null, g.id)} />}

        {/* Summary */}
        <div className="grid" style={{ gridTemplateColumns: template }}>
          <div />
          <div className="sticky left-[6px] bg-bg" />
          <div className="sticky bg-bg" style={{ left: 46 }} />
          {columns.map((c) => (
            <div key={c.id} className="h-9 border-r border-b border-line-soft flex items-center justify-center px-2 bg-surface">
              <Summary column={c} items={items} env={p.env} />
            </div>
          ))}
          <div />
        </div>
      </div>
    </div>
  );
}

function HeaderCell({ column, onSort, onHide }: { column: Column; onSort: (colId: string, dir: "asc" | "desc") => void; onHide: (colId: string) => void }) {
  const { actions, canManage } = useBoardCtx();
  const startW = useRef(0);
  const startX = useRef(0);
  const [w, setW] = useState<number | null>(null);
  const onResize = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    startW.current = column.width;
    startX.current = e.clientX;
    const move = (ev: MouseEvent) => setW(Math.max(70, startW.current + ev.clientX - startX.current));
    const up = (ev: MouseEvent) => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      const nw = Math.max(70, startW.current + ev.clientX - startX.current);
      setW(null);
      if (nw !== column.width) actions.updateColumn(column.id, { width: nw });
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const def = COLUMN_TYPE_MAP[column.type];
  return (
    <div className="cell border-t group/h px-1 text-fg-2 font-normal" style={w ? { width: w } : undefined} title={column.description ?? def?.label}>
      <Dropdown placement="bottom" trigger={({ toggle, ref }) => (
        <button ref={ref} onClick={toggle} className="flex items-center gap-1 min-w-0 px-1 rounded hover:bg-hover h-7 max-w-full">
          <Icon name={def?.icon ?? "Square"} size={12} className="shrink-0 opacity-60" />
          <span className="truncate">{column.title}</span>
          <ChevronDown size={12} className="opacity-0 group-hover/h:opacity-60 shrink-0" />
        </button>
      )}>
        {(close) => <ColumnMenu column={column} close={close} onSort={(d) => onSort(column.id, d)} onHide={() => onHide(column.id)} />}
      </Dropdown>
      {canManage && <div className="absolute right-0 top-0 bottom-0 w-1.5 cursor-col-resize hover:bg-primary/40" onMouseDown={onResize} />}
    </div>
  );
}

function Row(p: GroupProps & { item: Item; color: string; isSub?: boolean }) {
  const { item, columns, template, env, color, isSub } = p;
  const { actions, readOnly, derived, bundle } = useBoardCtx();
  const subs = derived.subitemsOf(item.id);
  const sel = p.selected.has(item.id);
  const viewers = p.presenceByItem.get(item.id) ?? [];
  const isOver = p.drag?.overId === item.id;
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  return (
    <div
      className={cn("grid group/row relative", sel ? "bg-selected" : "bg-surface hover:bg-surface-2")}
      style={{ gridTemplateColumns: template }}
      onDragOver={(e) => {
        if (!p.drag || isSub) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        p.setDrag({ ...p.drag, overId: item.id, overGroup: item.group_id, after: e.clientY > r.top + r.height / 2 });
      }}
      onDrop={(e) => { e.preventDefault(); if (!isSub) p.onDrop(item, item.group_id); }}
      onContextMenu={(e) => { e.preventDefault(); setMenu(e.currentTarget); }}
    >
      {isOver && <div className={cn("absolute left-0 right-0 h-0.5 bg-primary z-30", p.drag?.after ? "bottom-0" : "top-0")} />}
      <div className="sticky left-0 z-10" style={{ background: color, opacity: isSub ? 0.5 : 1 }} />
      <div className={cn("cell sticky left-[6px] z-10", sel ? "bg-selected" : "bg-surface group-hover/row:bg-surface-2")}>
        <input type="checkbox" className="accent-[var(--primary)]" checked={sel} onChange={() => p.toggleSel(item.id)} />
      </div>
      <div className={cn("cell justify-start sticky z-10 pr-1", sel ? "bg-selected" : "bg-surface group-hover/row:bg-surface-2")} style={{ left: 46, paddingLeft: isSub ? 28 : 4 }}>
        {!readOnly && !isSub && !p.sorted && (
          <span draggable onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; p.setDrag({ id: item.id }); }} onDragEnd={() => p.setDrag(null)} className="cursor-grab text-fg-3 opacity-0 group-hover/row:opacity-100 shrink-0">
            <GripVertical size={14} />
          </span>
        )}
        {isSub && <CornerDownRight size={13} className="text-fg-3 shrink-0 mr-1" />}
        {!isSub && (
          <button className={cn("shrink-0 w-5 h-5 flex items-center justify-center rounded hover:bg-hover text-fg-3", !subs.length && "opacity-0 group-hover/row:opacity-100")} onClick={() => p.setExpanded((s) => { const n = new Set(s); if (n.has(item.id)) n.delete(item.id); else n.add(item.id); return n; })} title="Subitems">
            {p.expanded.has(item.id) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        )}
        <div className="flex-1 min-w-0 flex items-center gap-1 pl-1">
          <InlineEdit value={item.name} disabled={readOnly} onSave={(n) => actions.renameItem(item.id, n)} className="text-[13.5px]" inputClassName="text-[13.5px] w-full" />
          {!isSub && subs.length > 0 && <span className="chip bg-surface-3 text-fg-2 h-5 text-[11px] shrink-0">{subs.length}</span>}
        </div>
        {viewers.length > 0 && <AvatarStack users={viewers} size={18} max={2} />}
        <button className="flex items-center gap-0.5 px-1.5 h-7 rounded hover:bg-hover text-fg-3 shrink-0 opacity-0 group-hover/row:opacity-100 aria-[pressed=true]:opacity-100" aria-pressed={!!item.update_count} onClick={() => p.openItem(item.id)} title="Open item">
          {item.update_count ? (
            <span className="relative text-primary"><MessageCircle size={18} /><span className="absolute -top-1 -right-1.5 bg-primary text-white text-[9px] rounded-full min-w-[14px] h-[14px] flex items-center justify-center px-0.5">{item.update_count}</span></span>
          ) : (
            <ExternalLink size={15} />
          )}
        </button>
      </div>
      {columns.map((c) => (
        <div key={c.id} className="cell">
          <Cell item={item} column={c} env={env} />
        </div>
      ))}
      <div className="cell border-r-0" />
      <Popover anchor={menu} open={!!menu} onClose={() => setMenu(null)}>
        <div className="menu">
          <MenuItem icon={<ExternalLink size={14} />} onClick={() => { setMenu(null); p.openItem(item.id); }}>Open {bundle.board.item_noun}</MenuItem>
          {!readOnly && (
            <>
              {!isSub && <MenuItem icon={<Plus size={14} />} onClick={async () => { setMenu(null); await actions.addItem({ parentId: item.id, name: "Subitem" }); p.setExpanded((s) => new Set(s).add(item.id)); }}>Add subitem</MenuItem>}
              <MenuItem icon={<Copy size={14} />} onClick={() => { setMenu(null); actions.duplicateItem(item.id); }}>Duplicate</MenuItem>
              <MenuItem icon={<Archive size={14} />} onClick={() => { setMenu(null); actions.archiveItem(item.id); }}>Archive</MenuItem>
              <MenuItem danger icon={<Trash2 size={14} />} onClick={() => { setMenu(null); actions.deleteItem(item.id); toast("Item deleted", { icon: "🗑️", action: { label: "Undo", run: () => api.post(`/items/${item.id}/restore`).then(() => actions.reload()) } }); }}>Delete</MenuItem>
            </>
          )}
        </div>
      </Popover>
    </div>
  );
}

function Subitems(p: GroupProps & { parent: Item; color: string }) {
  const { derived, actions, readOnly } = useBoardCtx();
  const subs = derived.subitemsOf(p.parent.id);
  const [name, setName] = useState("");
  return (
    <>
      {subs.map((s) => <Row key={s.id} {...p} item={s} isSub />)}
      {!readOnly && (
        <div className="grid" style={{ gridTemplateColumns: p.template }}>
          <div className="sticky left-0" style={{ background: p.color, opacity: 0.5 }} />
          <div className="cell sticky left-[6px] bg-surface" />
          <div className="cell justify-start sticky bg-surface" style={{ left: 46, paddingLeft: 48 }}>
            <input className="w-full bg-transparent outline-none text-[13px] placeholder:text-fg-3" placeholder="+ Add subitem" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={async (e) => { if (e.key === "Enter" && name.trim()) { await actions.addItem({ parentId: p.parent.id, name: name.trim() }); setName(""); } }} />
          </div>
          <div className="col-span-full" />
        </div>
      )}
    </>
  );
}

function AddRow({ group, template, onDragOver, onDrop }: { group: Group; template: string; onDragOver: () => void; onDrop: () => void }) {
  const { actions, bundle } = useBoardCtx();
  const [name, setName] = useState("");
  const submit = async () => {
    if (!name.trim()) return;
    await actions.addItem({ groupId: group.id, name: name.trim() });
    setName("");
  };
  return (
    <div className="grid" style={{ gridTemplateColumns: template }} onDragOver={(e) => { e.preventDefault(); onDragOver(); }} onDrop={(e) => { e.preventDefault(); onDrop(); }}>
      <div className="sticky left-0 rounded-bl-md" style={{ background: group.color, opacity: 0.5 }} />
      <div className="cell sticky left-[6px] bg-surface"><input type="checkbox" disabled className="opacity-30" /></div>
      <div className="cell justify-start px-3 sticky bg-surface" style={{ left: 46 }}>
        <input className="w-full bg-transparent outline-none text-[13px] placeholder:text-fg-3 focus:placeholder:text-fg-2" placeholder={`+ Add ${bundle.board.item_noun}`} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submit()} onBlur={submit} />
      </div>
      <div className="col-span-full border-b border-line-soft" />
    </div>
  );
}

/** Per-group footer summary for a column (monday "battery" for status, sum for numbers, …). */
function Summary({ column, items, env }: { column: Column; items: Item[]; env: CellEnv }) {
  if (!items.length) return null;
  switch (column.type) {
    case "status": {
      const counts = new Map<string, { color: string; n: number; label: string }>();
      for (const it of items) {
        const l = statusLabel(column, it.vals[column.id]);
        const key = l?.id ?? "_";
        const cur = counts.get(key) ?? { color: l?.color ?? "#c4c4c4", n: 0, label: l?.label ?? "Empty" };
        cur.n++;
        counts.set(key, cur);
      }
      return (
        <div className="flex w-full h-6 rounded overflow-hidden">
          {[...counts.values()].map((c, i) => <div key={i} title={`${c.label}: ${c.n} (${Math.round((c.n / items.length) * 100)}%)`} style={{ width: `${(c.n / items.length) * 100}%`, background: c.color }} />)}
        </div>
      );
    }
    case "numbers":
    case "formula":
    case "time_tracking":
    case "rating": {
      const nums = items.map((i) => (column.type === "formula" ? computedValue(column, i, env.columns, env.ctx) : numericValue(column, i.vals[column.id], i))).filter((n): n is number => typeof n === "number" && isFinite(n));
      if (!nums.length) return null;
      const mode = column.type === "rating" ? "avg" : column.settings.summary ?? "sum";
      if (mode === "none") return null;
      const v = mode === "avg" ? nums.reduce((a, b) => a + b, 0) / nums.length : mode === "min" ? Math.min(...nums) : mode === "max" ? Math.max(...nums) : mode === "count" ? nums.length : nums.reduce((a, b) => a + b, 0);
      const s = column.type === "time_tracking" ? `${Math.floor(v / 3600)}h ${Math.floor((v % 3600) / 60)}m` : v.toLocaleString(undefined, { maximumFractionDigits: column.settings.decimals ?? 2 });
      return <div className="text-center leading-tight"><div className="text-[13px] font-semibold">{column.settings.unitPosition === "left" ? column.settings.unit ?? "" : ""}{s}{column.settings.unitPosition !== "left" && column.settings.unit ? ` ${column.settings.unit}` : ""}</div><div className="text-[10px] text-fg-3">{mode}</div></div>;
    }
    case "date":
    case "timeline": {
      const ds = items.flatMap((i) => { const v = i.vals[column.id] as { date?: string; from?: string; to?: string } | null; return column.type === "date" ? (v?.date ? [v.date] : []) : v?.from ? [v.from, v.to ?? v.from] : []; }).sort();
      if (!ds.length) return null;
      return <span className="chip bg-surface-3 text-[11px]">{fmtRange(ds[0], ds[ds.length - 1])}</span>;
    }
    case "checkbox": {
      const n = items.filter((i) => (i.vals[column.id] as { checked?: boolean } | null)?.checked).length;
      return <span className="text-xs text-fg-2">{n} / {items.length}</span>;
    }
    case "people": {
      const ids = [...new Set(items.flatMap((i) => (i.vals[column.id] as { ids?: string[] } | null)?.ids ?? []))];
      return ids.length ? <AvatarStack users={ids.map((id) => env.users[id]).filter(Boolean)} size={20} max={4} /> : null;
    }
    case "dropdown":
    case "tags": {
      const counts = new Map<string, number>();
      items.forEach((i) => optionLabels(column, i.vals[column.id]).forEach((o) => counts.set(o.label, (counts.get(o.label) ?? 0) + 1)));
      const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
      return top ? <span className="text-[11px] text-fg-2 truncate">{top[0]} ×{top[1]}</span> : null;
    }
    case "progress": {
      const avg = items.reduce((s, i) => s + ((computedValue(column, i, env.columns, env.ctx) as number) ?? 0), 0) / items.length;
      return <div className="w-full px-1"><div className="h-2 rounded-full bg-surface-3 overflow-hidden"><div className="h-full bg-success" style={{ width: `${avg}%` }} /></div></div>;
    }
    default:
      return null;
  }
}

function BulkBar({ ids, clear }: { ids: string[]; clear: () => void }) {
  const { actions, derived, bundle } = useBoardCtx();
  const statusCols = derived.columns.filter((c) => c.type === "status");
  const [aiOpen, setAiOpen] = useState<HTMLElement | null>(null);
  const [aiCol, setAiCol] = useState("");
  const [aiPrompt, setAiPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="above-tabs fixed left-1/2 -translate-x-1/2 z-30 w-max max-w-[calc(100vw-1rem)] overflow-x-auto card shadow-pop flex items-center gap-1 pl-0 pr-2 h-14 animate-pop">
      <div className="bg-primary text-white h-full px-4 flex items-center text-lg font-semibold rounded-l-xl">{ids.length}</div>
      <div className="hidden sm:block px-3 text-sm font-medium">{bundle.board.item_noun}{ids.length > 1 ? "s" : ""} selected</div>
      <Dropdown placement="bottom" trigger={({ toggle, ref }) => <button ref={ref} onClick={toggle} className="btn-ghost flex-col h-12 gap-0 text-xs"><Pencil size={16} />Set status</button>}>
        {(close) => (
          <div className="menu w-[220px] max-h-[320px] overflow-y-auto">
            {statusCols.map((c) => (
              <div key={c.id}>
                <div className="px-3 pt-2 text-[11px] text-fg-3 uppercase">{c.title}</div>
                {c.settings.labels?.map((l) => (
                  <MenuItem key={l.id} icon={<span className="w-3 h-3 rounded-full" style={{ background: l.color }} />} onClick={() => { close(); actions.bulk(ids, "set", { columnId: c.id, value: { label: l.id } }); }}>{l.label}</MenuItem>
                ))}
              </div>
            ))}
          </div>
        )}
      </Dropdown>
      <Dropdown placement="bottom" trigger={({ toggle, ref }) => <button ref={ref} onClick={toggle} className="btn-ghost flex-col h-12 gap-0 text-xs"><ArrowRightLeft size={16} />Move to</button>}>
        {(close) => (
          <div className="menu">
            {derived.groups.map((g) => <MenuItem key={g.id} icon={<span className="w-3 h-3 rounded-full" style={{ background: g.color }} />} onClick={() => { close(); actions.bulk(ids, "move", { groupId: g.id }); clear(); }}>{g.name}</MenuItem>)}
          </div>
        )}
      </Dropdown>
      <button className="btn-ghost flex-col h-12 gap-0 text-xs" onClick={(e) => setAiOpen(e.currentTarget)}><Sparkles size={16} className="text-brand" />AI fill</button>
      <button className="btn-ghost flex-col h-12 gap-0 text-xs" onClick={() => { actions.bulk(ids, "duplicate"); clear(); }}><Copy size={16} />Duplicate</button>
      <button className="btn-ghost flex-col h-12 gap-0 text-xs" onClick={() => { actions.bulk(ids, "archive"); clear(); toast(`${ids.length} archived`, { icon: "🗄️", action: { label: "Undo", run: () => actions.bulk(ids, "restore").then(actions.reload) } }); }}><Archive size={16} />Archive</button>
      <button className="btn-ghost flex-col h-12 gap-0 text-xs text-danger" onClick={async () => { if (await confirmDialog(`Delete ${ids.length} items?`, { danger: true, ok: "Delete" })) { actions.bulk(ids, "delete"); clear(); } }}><Trash2 size={16} />Delete</button>
      <button className="icon-btn ml-1" onClick={clear}><X size={18} /></button>
      <Popover anchor={aiOpen} open={!!aiOpen} onClose={() => setAiOpen(null)} placement="bottom">
        <div className="menu p-3 w-[340px]">
          <div className="font-semibold mb-2 flex items-center gap-1.5"><Sparkles size={14} className="text-brand" /> Fill a column with AI</div>
          <select className="input mb-2" value={aiCol} onChange={(e) => setAiCol(e.target.value)}>
            <option value="">Choose column…</option>
            {derived.columns.filter((c) => ["status", "dropdown", "tags", "text", "long_text", "numbers", "rating", "date"].includes(c.type)).map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>
          <textarea className="input" rows={3} placeholder="e.g. Classify the urgency based on the item name and notes" value={aiPrompt} onChange={(e) => setAiPrompt(e.target.value)} />
          <button className="btn-primary w-full mt-2" disabled={!aiCol || aiPrompt.length < 3 || busy} onClick={async () => {
            setBusy(true);
            try {
              const r = await api.post<{ filled: number }>("/ai/fill-column", { boardId: bundle.board.id, columnId: aiCol, itemIds: ids.slice(0, 50), prompt: aiPrompt });
              toast(`AI filled ${r.filled} item(s)`, { icon: "✨" });
              setAiOpen(null);
            } catch (e) { toastError(e); } finally { setBusy(false); }
          }}>{busy ? "Thinking…" : `Run on ${Math.min(ids.length, 50)} items`}</button>
        </div>
      </Popover>
    </div>
  );
}
