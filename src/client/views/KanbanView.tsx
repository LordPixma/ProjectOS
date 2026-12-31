// Kanban: cards in lanes by a status column (or by board group), drag & drop between/within lanes.
import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  closestCorners,
  pointerWithin,
  rectIntersection,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type CollisionDetection,
  type DragStartEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Check, ChevronDown, ChevronRight, Columns3, GitBranch, LayoutList, MessageCircle, Plus, Settings2, X } from "lucide-react";
import type { Column, Group, Item, StatusLabel } from "../../shared/types";
import { useBoardCtx, between } from "../lib/board";
import { Cell } from "../cells/Cell";
import { useCellEnv } from "../cells/useCellEnv";
import { Dropdown, EmptyState, MenuDivider, MenuLabel } from "../components/ui";
import { cn, textOn } from "../lib/util";
import type { ViewProps } from "./types";

const NONE = "__none__";
const LANE_PREFIX = "lane:";
const EMPTY_COLOR = "#c4c4c4";
const CARD_TYPES = ["people", "status", "date", "timeline"];

interface Lane {
  key: string;
  title: string;
  color: string;
}

type LaneMap = Record<string, string[]>;

const noop = () => undefined;

function laneOf(id: UniqueIdentifier, lanes: LaneMap): string | undefined {
  const s = String(id);
  if (s.startsWith(LANE_PREFIX)) return s.slice(LANE_PREFIX.length);
  return Object.keys(lanes).find((k) => lanes[k]!.includes(s));
}

function useCollapsed(viewId: string) {
  const key = `dw:kanban:collapsed:${viewId}`;
  const [collapsed, setCollapsed] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? "[]") as string[];
    } catch {
      return [];
    }
  });
  const toggle = (lane: string) =>
    setCollapsed((c) => {
      const next = c.includes(lane) ? c.filter((x) => x !== lane) : [...c, lane];
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  return [collapsed, toggle] as const;
}

export default function KanbanView({ view, items, openItem, updateSettings }: ViewProps) {
  const { bundle, derived, actions, readOnly, canManage } = useBoardCtx();
  const env = useCellEnv();
  const { columns, groups } = derived;
  const statusCols = columns.filter((c) => c.type === "status");

  // ---- resolve group-by ----
  const setting = view.settings.groupBy;
  const statusCol: Column | undefined =
    setting === "group" ? undefined : statusCols.find((c) => c.id === setting) ?? statusCols[0];
  const mode: "status" | "group" = statusCol ? "status" : "group";

  const lanes: Lane[] = useMemo(() => {
    if (statusCol) {
      const labels: StatusLabel[] = statusCol.settings.labels ?? [];
      return [...labels.map((l) => ({ key: l.id, title: l.label || "(unnamed)", color: l.color })), { key: NONE, title: "No status", color: EMPTY_COLOR }];
    }
    return groups.map((g: Group) => ({ key: g.id, title: g.name, color: g.color }));
  }, [statusCol, groups]);

  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  const baseLanes: LaneMap = useMemo(() => {
    const m: LaneMap = Object.fromEntries(lanes.map((l) => [l.key, [] as string[]]));
    for (const it of items) {
      let key: string;
      if (statusCol) {
        const lid = (it.vals[statusCol.id] as { label?: string } | null)?.label;
        key = lid && m[lid] ? lid : NONE;
      } else key = it.group_id;
      m[key]?.push(it.id);
    }
    return m;
  }, [items, lanes, statusCol]);

  // ---- card columns ----
  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const cardColIds = Array.isArray(view.settings.cardColumns) ? (view.settings.cardColumns as string[]) : null;
  const cardCols = useMemo(() => {
    const avail = columns.filter((c) => c.id !== statusCol?.id);
    if (cardColIds) return avail.filter((c) => cardColIds.includes(c.id));
    return avail.filter((c) => CARD_TYPES.includes(c.type)).slice(0, 4);
  }, [columns, statusCol, cardColIds]);

  // ---- drag state ----
  const [dragLanes, setDragLanesState] = useState<LaneMap | null>(null);
  const dragRef = useRef<LaneMap | null>(null);
  const setDragLanes = (m: LaneMap | null) => {
    dragRef.current = m;
    setDragLanesState(m);
  };
  const [activeId, setActiveId] = useState<string | null>(null);
  const shown = dragLanes ?? baseLanes;
  const canReorder = !view.settings.sort?.length;

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // On a touch screen, hold a card to pick it up; a plain swipe scrolls.
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const [collapsed, toggleCollapsed] = useCollapsed(view.id);

  // Prefer the card under the pointer; in a lane's empty space snap to its nearest card (or the lane itself if empty).
  const collision: CollisionDetection = (args) => {
    const within = pointerWithin(args);
    const hits = within.length ? within : rectIntersection(args);
    const itemHit = hits.find((h) => !String(h.id).startsWith(LANE_PREFIX));
    if (itemHit) return [itemHit];
    const laneHit = hits.find((h) => String(h.id).startsWith(LANE_PREFIX));
    if (laneHit) {
      const ids = dragRef.current?.[String(laneHit.id).slice(LANE_PREFIX.length)] ?? [];
      if (ids.length) {
        const inner = closestCenter({ ...args, droppableContainers: args.droppableContainers.filter((c) => ids.includes(String(c.id))) });
        if (inner.length) return inner;
      }
      return [laneHit];
    }
    return closestCorners(args);
  };

  const onDragStart = (e: DragStartEvent) => {
    setActiveId(String(e.active.id));
    setDragLanes(Object.fromEntries(Object.entries(baseLanes).map(([k, v]) => [k, [...v]])));
  };

  const onDragOver = (e: DragOverEvent) => {
    const { active, over } = e;
    const cur = dragRef.current;
    if (!over || !cur) return;
    const id = String(active.id);
    const from = laneOf(active.id, cur);
    const to = laneOf(over.id, cur);
    if (!from || !to || from === to) return;
    const toList = cur[to]!.filter((x) => x !== id);
    let idx = String(over.id).startsWith(LANE_PREFIX) ? toList.length : toList.indexOf(String(over.id));
    const translated = active.rect.current.translated;
    if (idx >= 0 && translated && translated.top > over.rect.top + over.rect.height / 2) idx += 1;
    if (idx < 0) idx = toList.length;
    toList.splice(idx, 0, id);
    setDragLanes({ ...cur, [from]: cur[from]!.filter((x) => x !== id), [to]: toList });
  };

  const onDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    const cur = dragRef.current;
    const id = String(active.id);
    setActiveId(null);
    if (!cur || !over || readOnly) {
      setDragLanes(null);
      return;
    }
    const lane = laneOf(active.id, cur);
    if (!lane) {
      setDragLanes(null);
      return;
    }
    let list = cur[lane]!;
    const overLane = laneOf(over.id, cur);
    if (overLane === lane && !String(over.id).startsWith(LANE_PREFIX) && over.id !== active.id) {
      list = arrayMove(list, list.indexOf(id), list.indexOf(String(over.id)));
    }
    const origLane = laneOf(id, baseLanes);
    const item = itemById.get(id);
    setDragLanes(null);
    if (!item || !origLane) return;
    const i = list.indexOf(id);
    const prev = itemById.get(list[i - 1] ?? "");
    const next = itemById.get(list[i + 1] ?? "");
    const origList = baseLanes[origLane] ?? [];
    const oi = origList.indexOf(id);
    const orderChanged = lane !== origLane || origList[oi - 1] !== list[i - 1] || origList[oi + 1] !== list[i + 1];
    const pos = canReorder && orderChanged ? between(prev?.position, next?.position) : item.position;
    if (mode === "status" && statusCol) {
      // reorder first so the status update's server echo already carries the new position
      if (canReorder && orderChanged) actions.moveItem(id, item.group_id, pos).catch(noop);
      if (lane !== origLane) actions.setValue(id, statusCol.id, lane === NONE ? null : { label: lane }).catch(noop);
    } else if (lane !== origLane || (canReorder && orderChanged)) {
      actions.moveItem(id, lane, pos).catch(noop);
    }
  };

  const addItem = async (laneKey: string, name: string) => {
    const vals: Record<string, unknown> = {};
    let groupId = groups[0]?.id;
    if (mode === "status" && statusCol) {
      if (laneKey !== NONE) vals[statusCol.id] = { label: laneKey };
    } else groupId = laneKey;
    await actions.addItem({ groupId, name, vals }).catch(noop);
  };

  if (!groups.length)
    return (
      <EmptyState icon="🗂️" title="No groups yet" action={canManage && <button className="btn-primary" onClick={() => void actions.addGroup("New group").catch(noop)}><Plus size={15} /> Add a group</button>}>
        Kanban lanes are built from your board's groups or a status column. Add a group to get started.
      </EmptyState>
    );

  const activeItem = activeId ? itemById.get(activeId) : undefined;
  const noun = bundle.board.item_noun || "item";

  return (
    <div className="h-full flex flex-col min-h-0">
      {/* toolbar */}
      <div className="px-6 pb-2 flex items-center gap-2 flex-wrap text-[13px]">
        <Dropdown
          width={240}
          trigger={({ toggle, ref }) => (
            <button ref={ref} onClick={toggle} className="btn-outline btn-sm">
              <Columns3 size={14} /> Group by: <b className="font-semibold">{statusCol ? statusCol.title : "Group"}</b> <ChevronDown size={13} />
            </button>
          )}
        >
          {(close) => (
            <div className="menu">
              <MenuLabel>Lanes from</MenuLabel>
              {statusCols.map((c) => (
                <button key={c.id} className="menu-item" onClick={() => { updateSettings({ groupBy: c.id }); close(); }}>
                  <span className="w-3 h-3 rounded-sm shrink-0" style={{ background: c.settings.labels?.[0]?.color ?? EMPTY_COLOR }} />
                  <span className="flex-1 truncate">{c.title}</span>
                  {statusCol?.id === c.id && <Check size={14} className="text-primary" />}
                </button>
              ))}
              {statusCols.length > 0 && <MenuDivider />}
              <button className="menu-item" onClick={() => { updateSettings({ groupBy: "group" }); close(); }}>
                <LayoutList size={14} className="text-fg-2" />
                <span className="flex-1">Board groups</span>
                {mode === "group" && <Check size={14} className="text-primary" />}
              </button>
              {!statusCols.length && canManage && (
                <>
                  <MenuDivider />
                  <button
                    className="menu-item text-primary"
                    onClick={async () => {
                      close();
                      const col = await actions.addColumn({ title: "Status", type: "status" }).catch(() => null);
                      if (col) updateSettings({ groupBy: col.id });
                    }}
                  >
                    <Plus size={14} /> Add a Status column
                  </button>
                </>
              )}
            </div>
          )}
        </Dropdown>
        <Dropdown
          width={260}
          trigger={({ toggle, ref }) => (
            <button ref={ref} onClick={toggle} className="btn-ghost btn-sm">
              <Settings2 size={14} /> Card fields{cardColIds ? ` / ${cardCols.length}` : ""}
            </button>
          )}
        >
          {() => (
            <div className="menu max-h-[360px] overflow-y-auto">
              <MenuLabel>Show on cards</MenuLabel>
              {columns
                .filter((c) => c.id !== statusCol?.id)
                .map((c) => {
                  const on = cardCols.some((x) => x.id === c.id);
                  return (
                    <label key={c.id} className="menu-item">
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={readOnly}
                        onChange={() => {
                          const cur = cardCols.map((x) => x.id);
                          const next = on ? cur.filter((x) => x !== c.id) : [...cur, c.id];
                          updateSettings({ cardColumns: columns.filter((x) => next.includes(x.id)).map((x) => x.id) });
                        }}
                      />
                      <span className="flex-1 truncate">{c.title}</span>
                    </label>
                  );
                })}
              {cardColIds && (
                <>
                  <MenuDivider />
                  <button className="menu-item text-fg-2" onClick={() => updateSettings({ cardColumns: null })}>Reset to default</button>
                </>
              )}
            </div>
          )}
        </Dropdown>
        {!canReorder && <span className="text-xs text-fg-3">Sorted view — drag cards between lanes to change them; clear sort to reorder.</span>}
      </div>

      {/* lanes */}
      <DndContext sensors={sensors} collisionDetection={collision} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => { setActiveId(null); setDragLanes(null); }}>
        <div className="flex-1 min-h-0 overflow-x-auto overflow-y-hidden">
          <div className="h-full flex gap-3 px-6 pb-4 items-stretch w-max">
            {lanes.map((lane) => {
              const ids = shown[lane.key] ?? [];
              return (
                <LaneColumn
                  key={lane.key}
                  lane={lane}
                  ids={ids}
                  collapsed={collapsed.includes(lane.key)}
                  onToggle={() => toggleCollapsed(lane.key)}
                  readOnly={readOnly}
                  noun={noun}
                  onAdd={(name) => addItem(lane.key, name)}
                >
                  {ids.map((iid) => {
                    const it = itemById.get(iid);
                    if (!it) return null;
                    return (
                      <SortableCard key={iid} id={iid} disabled={readOnly}>
                        <CardBody item={it} cols={cardCols} env={env} group={mode === "status" ? groupById.get(it.group_id) : undefined} subCount={derived.subitemsOf(iid).length} onOpen={() => openItem(iid)} />
                      </SortableCard>
                    );
                  })}
                </LaneColumn>
              );
            })}
          </div>
        </div>
        <DragOverlay dropAnimation={null}>
          {activeItem ? (
            <div className="rotate-2 cursor-grabbing">
              <CardBody item={activeItem} cols={cardCols} env={env} group={mode === "status" ? groupById.get(activeItem.group_id) : undefined} subCount={derived.subitemsOf(activeItem.id).length} overlay />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
    </div>
  );
}

// ---- Lane ----
function LaneColumn({ lane, ids, collapsed, onToggle, readOnly, noun, onAdd, children }: { lane: Lane; ids: string[]; collapsed: boolean; onToggle: () => void; readOnly: boolean; noun: string; onAdd: (name: string) => Promise<void>; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: LANE_PREFIX + lane.key });
  const fg = textOn(lane.color);
  if (collapsed)
    return (
      <div ref={setNodeRef} className={cn("w-11 shrink-0 rounded-lg flex flex-col items-center py-2 gap-2 cursor-pointer select-none transition-shadow", isOver && "ring-2 ring-primary")} style={{ background: lane.color, color: fg }} onClick={onToggle} title={`Expand “${lane.title}”`}>
        <ChevronRight size={15} />
        <span className="text-xs font-semibold rounded-full px-1.5" style={{ background: "rgba(0,0,0,0.15)" }}>{ids.length}</span>
        <span className="text-[13px] font-semibold whitespace-nowrap" style={{ writingMode: "vertical-rl" }}>{lane.title}</span>
      </div>
    );
  return (
    <div className="w-[284px] shrink-0 flex flex-col min-h-0 rounded-lg bg-surface-2 border border-line-soft">
      <div className="flex items-center gap-1.5 h-10 px-2.5 rounded-t-lg shrink-0" style={{ background: lane.color, color: fg }}>
        <button className="rounded hover:bg-black/10 p-0.5" onClick={onToggle} title="Collapse lane" style={{ color: fg }}>
          <ChevronDown size={15} />
        </button>
        <span className="font-semibold text-[14px] truncate flex-1" title={lane.title}>{lane.title}</span>
        <span className="text-xs font-semibold rounded-full px-2 py-0.5" style={{ background: "rgba(0,0,0,0.15)" }}>{ids.length}</span>
      </div>
      <SortableContext id={lane.key} items={ids} strategy={verticalListSortingStrategy}>
        <div ref={setNodeRef} className={cn("flex-1 min-h-[80px] overflow-y-auto p-2 flex flex-col gap-2 transition-colors", isOver && "bg-selected/40")}>
          {children}
          {!ids.length && <div className="text-center text-xs text-fg-3 py-6 border border-dashed border-line rounded-lg">{readOnly ? "Nothing here" : "Drop cards here"}</div>}
        </div>
      </SortableContext>
      {!readOnly && <AddCard noun={noun} onAdd={onAdd} />}
    </div>
  );
}

function AddCard({ noun, onAdd }: { noun: string; onAdd: (name: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const n = name.trim();
    if (!n) return setOpen(false);
    setBusy(true);
    await onAdd(n);
    setBusy(false);
    setName("");
  };
  if (!open)
    return (
      <button className="m-2 mt-0 h-8 rounded-md text-[13px] text-fg-2 hover:bg-hover hover:text-fg flex items-center gap-1.5 px-2 shrink-0" onClick={() => setOpen(true)}>
        <Plus size={14} /> Add {noun}
      </button>
    );
  return (
    <form className="m-2 mt-0 shrink-0" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <input
        autoFocus
        className="input h-8 text-[13px]"
        placeholder={`${noun[0]?.toUpperCase() ?? ""}${noun.slice(1)} name`}
        value={name}
        disabled={busy}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") { setName(""); setOpen(false); } }}
        onBlur={() => { if (!name.trim()) setOpen(false); }}
      />
      <div className="flex gap-1.5 mt-1.5">
        <button className="btn-primary btn-sm" disabled={busy || !name.trim()}>Add</button>
        <button type="button" className="icon-btn w-7 h-7" onClick={() => { setName(""); setOpen(false); }}><X size={14} /></button>
      </div>
    </form>
  );
}

// ---- Card ----
function SortableCard({ id, disabled, children }: { id: string; disabled: boolean; children: ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled });
  const style: CSSProperties = { transform: CSS.Translate.toString(transform), transition };
  return (
    <div ref={setNodeRef} style={style} {...attributes} {...listeners} className={cn("outline-none rounded-lg focus-visible:ring-2 focus-visible:ring-primary", isDragging && "opacity-40")}>
      {children}
    </div>
  );
}

function CardBody({ item, cols, env, group, subCount, onOpen, overlay }: { item: Item; cols: Column[]; env: ReturnType<typeof useCellEnv>; group?: Group; subCount: number; onOpen?: () => void; overlay?: boolean }) {
  const updates = item.update_count ?? 0;
  // Keep interactions inside cells (and their portaled popovers) from starting a card drag.
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <div
      className={cn("group/card card relative overflow-hidden px-3 py-2.5 text-[13px] cursor-pointer hover:shadow-pop transition-shadow", overlay && "shadow-pop")}
      onClick={onOpen}
    >
      {group && <span className="absolute left-0 top-0 bottom-0 w-1" style={{ background: group.color }} title={group.name} />}
      <div className={"font-medium text-[14px] leading-snug break-words group-hover/card:text-primary"}>{item.name || <span className="text-fg-3">Untitled</span>}</div>
      {cols.length > 0 && (
        <div className="mt-2 flex flex-col gap-1" onPointerDown={stop} onKeyDown={stop}>
          {cols.map((c) => (
            <div key={c.id} className="flex items-center gap-2 min-w-0">
              <span className="text-[11px] text-fg-3 w-[72px] shrink-0 truncate" title={c.title}>{c.title}</span>
              <div className="flex-1 min-w-0 h-7 flex items-center rounded overflow-hidden">
                <Cell item={item} column={c} env={env} compact />
              </div>
            </div>
          ))}
        </div>
      )}
      {(subCount > 0 || updates > 0 || group) && (
        <div className="flex items-center gap-3 mt-2 text-[11px] text-fg-3">
          {group && <span className="truncate max-w-[140px]" style={{ color: group.color }}>{group.name}</span>}
          <span className="flex-1" />
          {subCount > 0 && <span className="flex items-center gap-1" title={`${subCount} subitem${subCount === 1 ? "" : "s"}`}><GitBranch size={12} /> {subCount}</span>}
          {updates > 0 && <span className="flex items-center gap-1" title={`${updates} update${updates === 1 ? "" : "s"}`}><MessageCircle size={12} /> {updates}</span>}
        </div>
      )}
    </div>
  );
}
