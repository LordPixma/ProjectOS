// Timeline: Gantt chart of a timeline (or date) column, rows grouped by board group.
// Drag bars to move them, drag their edges to resize; commits on pointer-up.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { addDays, differenceInCalendarDays, format, parseISO, startOfMonth, startOfWeek } from "date-fns";
import { CalendarPlus, Check, ChevronDown, ChevronRight, GanttChart, Plus } from "lucide-react";
import type { Column, Group, Item, Member } from "../../shared/types";
import { statusLabel } from "../../shared/columns";
import { useBoardCtx } from "../lib/board";
import { Avatar, Dropdown, EmptyState, MenuLabel } from "../components/ui";
import { cn, fmtDate, textOn, todayISO, toISO } from "../lib/util";
import type { ViewProps } from "./types";

type Zoom = "days" | "weeks" | "months";
const DAY_W: Record<Zoom, number> = { days: 36, weeks: 16, months: 5 };
const LEFT_W = window.innerWidth < 768 ? 150 : 280;
const ROW_H = 36;
const GROUP_H = 40;
const HEAD_ROW = 26;
const BAR_H = 24;
const FALLBACK_COLOR = "#579bfc";

interface Span {
  from: string;
  to: string;
}
type DragMode = "move" | "start" | "end";
interface DragState {
  id: string;
  mode: DragMode;
  startX: number;
  span: Span;
}
type Row = { kind: "group"; group: Group; items: Item[]; top: number } | { kind: "item"; item: Item; group: Group; top: number };

const noop = () => undefined;
const shiftISO = (iso: string, days: number) => toISO(addDays(parseISO(iso), days));
const diffDays = (a: string, b: string) => differenceInCalendarDays(parseISO(a), parseISO(b));

function spanOf(item: Item, col: Column): Span | null {
  const v = item.vals[col.id];
  if (!v || typeof v !== "object") return null;
  if (col.type === "date") {
    const d = (v as { date?: string }).date;
    return d ? { from: d, to: d } : null;
  }
  const t = v as { from?: string; to?: string };
  if (!t.from) return null;
  return { from: t.from, to: t.to && t.to >= t.from ? t.to : t.from };
}

function applyDrag(span: Span, mode: DragMode, delta: number): Span {
  if (mode === "move") return { from: shiftISO(span.from, delta), to: shiftISO(span.to, delta) };
  if (mode === "start") {
    const from = shiftISO(span.from, delta);
    return { from: from > span.to ? span.to : from, to: span.to };
  }
  const to = shiftISO(span.to, delta);
  return { from: span.from, to: to < span.from ? span.from : to };
}

export default function TimelineView({ view, items, openItem, updateSettings }: ViewProps) {
  const { bundle, derived, actions, readOnly } = useBoardCtx();
  const { columns, groups, users } = derived;
  const timeCols = columns.filter((c) => c.type === "timeline" || c.type === "date");
  const col = timeCols.find((c) => c.id === view.settings.timelineColumnId) ?? timeCols.find((c) => c.type === "timeline") ?? timeCols[0];
  const statusCol = columns.find((c) => c.type === "status");
  const peopleCol = columns.find((c) => c.type === "people");
  const depCols = columns.filter((c) => c.type === "dependency");
  const isDate = col?.type === "date";
  const zoom: Zoom = view.settings.timelineZoom === "days" || view.settings.timelineZoom === "months" ? view.settings.timelineZoom : "weeks";
  const dayW = DAY_W[zoom];
  const today = todayISO();
  const noun = bundle.board.item_noun || "item";

  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [drag, setDrag] = useState<DragState | null>(null);
  const [delta, setDelta] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  // ---- time range ----
  const { start, nDays } = useMemo(() => {
    let min = shiftISO(today, -14);
    let max = shiftISO(today, 30);
    if (col)
      for (const it of items) {
        const s = spanOf(it, col);
        if (!s) continue;
        if (s.from < min) min = s.from;
        if (s.to > max) max = s.to;
      }
    const startD = zoom === "months" ? startOfMonth(addDays(parseISO(min), -30)) : startOfWeek(addDays(parseISO(min), -7), { weekStartsOn: 1 });
    const pad = zoom === "months" ? 120 : zoom === "weeks" ? 56 : 21;
    const minDays = zoom === "months" ? 365 : zoom === "weeks" ? 140 : 60;
    const s = toISO(startD);
    return { start: s, nDays: Math.max(minDays, diffDays(max, s) + pad) };
  }, [items, col, zoom, today]);
  const totalW = nDays * dayW;
  const xOf = (iso: string) => diffDays(iso, start) * dayW;

  // ---- rows ----
  const { rows, bodyH, rowTop } = useMemo(() => {
    const byGroup = new Map<string, Item[]>();
    for (const it of items) {
      const l = byGroup.get(it.group_id);
      if (l) l.push(it);
      else byGroup.set(it.group_id, [it]);
    }
    const out: Row[] = [];
    const tops = new Map<string, number>();
    let y = 0;
    for (const g of groups) {
      const gi = byGroup.get(g.id) ?? [];
      out.push({ kind: "group", group: g, items: gi, top: y });
      y += GROUP_H;
      if (collapsed.has(g.id)) continue;
      for (const it of gi) {
        out.push({ kind: "item", item: it, group: g, top: y });
        tops.set(it.id, y);
        y += ROW_H;
      }
    }
    return { rows: out, bodyH: y, rowTop: tops };
  }, [items, groups, collapsed]);

  // ---- live span (with drag preview) ----
  const liveSpan = (it: Item): Span | null => {
    if (!col) return null;
    const s = spanOf(it, col);
    if (!s) return null;
    if (drag && drag.id === it.id) return applyDrag(drag.span, isDate ? "move" : drag.mode, delta);
    return s;
  };

  // ---- drag handling ----
  const dragRef = useRef<{ drag: DragState | null; delta: number; moved: boolean }>({ drag: null, delta: 0, moved: false });
  useEffect(() => {
    if (!drag || !col) return;
    const onMove = (e: PointerEvent) => {
      const dx = e.clientX - drag.startX;
      if (Math.abs(dx) > 3) dragRef.current.moved = true;
      const d = Math.round(dx / dayW);
      if (d !== dragRef.current.delta) {
        dragRef.current.delta = d;
        setDelta(d);
      }
    };
    const onUp = () => {
      const { delta: d, moved } = dragRef.current;
      const it = items.find((i) => i.id === drag.id);
      setDrag(null);
      setDelta(0);
      dragRef.current = { drag: null, delta: 0, moved: false };
      if (!moved) {
        openItem(drag.id);
        return;
      }
      if (!it || d === 0) return;
      const next = applyDrag(drag.span, isDate ? "move" : drag.mode, d);
      if (isDate) {
        const old = (it.vals[col.id] ?? {}) as { date?: string; time?: string };
        actions.setValue(it.id, col.id, { ...old, date: next.from }).catch(noop);
      } else actions.setValue(it.id, col.id, next).catch(noop);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    document.body.style.userSelect = "none";
    document.body.style.cursor = drag.mode === "move" ? "grabbing" : "ew-resize";
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag]);

  const startDrag = (e: ReactPointerEvent, it: Item, mode: DragMode) => {
    if (e.button !== 0 || !col) return;
    e.stopPropagation();
    e.preventDefault();
    if (readOnly) {
      openItem(it.id);
      return;
    }
    const s = spanOf(it, col);
    if (!s) return;
    const d: DragState = { id: it.id, mode, startX: e.clientX, span: s };
    dragRef.current = { drag: d, delta: 0, moved: false };
    setDelta(0);
    setDrag(d);
  };

  // ---- scroll to today ----
  const scrollToToday = () => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollLeft = Math.max(0, xOf(today) - (el.clientWidth - LEFT_W) / 3);
  };
  // Jump to today when the view/zoom/column changes; otherwise keep the viewport steady if the range start shifts.
  const scrollKey = useRef("");
  const prevStart = useRef(start);
  useLayoutEffect(() => {
    const key = `${zoom}|${col?.id ?? ""}`;
    const el = scrollRef.current;
    if (el && scrollKey.current !== key) {
      scrollKey.current = key;
      scrollToToday();
    } else if (el && prevStart.current !== start) el.scrollLeft += diffDays(prevStart.current, start) * dayW;
    prevStart.current = start;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, start, col?.id]);

  // ---- header segments ----
  const header = useMemo(() => {
    const top: { label: string; x: number; w: number }[] = [];
    const bottom: { label: string; x: number; w: number; weekend?: boolean; today?: boolean }[] = [];
    const s = parseISO(start);
    let curKey = "";
    for (let i = 0; i < nDays; i++) {
      const d = addDays(s, i);
      const key = zoom === "months" ? format(d, "yyyy") : format(d, "yyyy-MM");
      if (key !== curKey) {
        top.push({ label: zoom === "months" ? format(d, "yyyy") : format(d, "MMMM yyyy"), x: i * dayW, w: 0 });
        curKey = key;
      }
      top[top.length - 1]!.w += dayW;
      if (zoom === "days") bottom.push({ label: String(d.getDate()), x: i * dayW, w: dayW, weekend: d.getDay() === 0 || d.getDay() === 6, today: toISO(d) === today });
      else if (zoom === "weeks" && d.getDay() === 1) bottom.push({ label: format(d, "MMM d"), x: i * dayW, w: 7 * dayW });
      else if (zoom === "months" && d.getDate() === 1) bottom.push({ label: format(d, "MMM"), x: i * dayW, w: 0 });
      const last = bottom[bottom.length - 1];
      if (zoom === "months" && last) last.w += dayW;
    }
    return { top, bottom };
  }, [start, nDays, zoom, dayW, today]);

  // ---- dependency connectors ----
  const connectors = useMemo(() => {
    if (!col || !depCols.length) return [];
    const out: { key: string; d: string; late: boolean }[] = [];
    const byId = new Map(items.map((i) => [i.id, i]));
    for (const it of items) {
      const y2t = rowTop.get(it.id);
      const s2 = liveSpan(it);
      if (y2t === undefined || !s2) continue;
      for (const dc of depCols) {
        const ids = (it.vals[dc.id] as { ids?: string[] } | null)?.ids ?? [];
        for (const depId of ids) {
          const dep = byId.get(depId);
          const y1t = rowTop.get(depId);
          const s1 = dep ? liveSpan(dep) : null;
          if (!dep || y1t === undefined || !s1) continue;
          const x1 = xOf(s1.to) + dayW;
          const x2 = xOf(s2.from);
          const y1 = y1t + ROW_H / 2;
          const y2 = y2t + ROW_H / 2;
          const d = x2 - x1 >= 16 ? `M${x1},${y1} H${x1 + 8} V${y2} H${x2 - 2}` : `M${x1},${y1} H${x1 + 8} V${(y1 + y2) / 2} H${x2 - 10} V${y2} H${x2 - 2}`;
          out.push({ key: `${depId}-${it.id}-${dc.id}`, d, late: s2.from <= s1.to });
        }
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, col, depCols.length, rowTop, start, dayW, drag, delta]);

  if (!col)
    return (
      <EmptyState
        icon="📊"
        title="Add a Timeline column to use this view"
        action={
          !readOnly && (
            <button
              className="btn-primary"
              onClick={async () => {
                const c = await actions.addColumn({ title: "Timeline", type: "timeline" }).catch(() => null);
                if (c) updateSettings({ timelineColumnId: c.id });
              }}
            >
              <Plus size={15} /> Add Timeline column
            </button>
          )
        }
      >
        The Gantt chart draws a bar for each {noun} from a Timeline column (or a milestone from a Date column).
      </EmptyState>
    );

  const colorOf = (it: Item, g: Group) => {
    const l = statusCol ? statusLabel(statusCol, it.vals[statusCol.id]) : undefined;
    return l?.color ?? g.color ?? FALLBACK_COLOR;
  };
  const assignee = (it: Item): Member | undefined => {
    if (!peopleCol) return undefined;
    const id = (it.vals[peopleCol.id] as { ids?: string[] } | null)?.ids?.[0];
    return id ? users[id] : undefined;
  };
  const setDates = (it: Item) => {
    const from = today;
    if (isDate) actions.setValue(it.id, col.id, { date: from }).catch(noop);
    else actions.setValue(it.id, col.id, { from, to: shiftISO(from, 3) }).catch(noop);
  };
  const toggleGroup = (id: string) =>
    setCollapsed((c) => {
      const n = new Set(c);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const todayX = xOf(today);
  const bg =
    zoom === "months"
      ? undefined
      : [
          `repeating-linear-gradient(to right, transparent 0 ${5 * dayW}px, var(--surface-2) ${5 * dayW}px ${7 * dayW}px)`,
          zoom === "days" ? `repeating-linear-gradient(to right, transparent 0 ${dayW - 1}px, var(--border-soft) ${dayW - 1}px ${dayW}px)` : `repeating-linear-gradient(to right, transparent 0 ${7 * dayW - 1}px, var(--border-soft) ${7 * dayW - 1}px ${7 * dayW}px)`,
        ].join(", ");

  return (
    <div className="h-full flex flex-col min-h-0">
      {/* toolbar */}
      <div className="px-6 pb-2 flex items-center gap-2 flex-wrap">
        <button className="btn-outline btn-sm" onClick={scrollToToday}>Today</button>
        <div className="flex rounded-md border border-line overflow-hidden">
          {(["days", "weeks", "months"] as const).map((z) => (
            <button key={z} className={cn("px-3 h-7 text-xs font-medium capitalize", zoom === z ? "bg-primary text-white" : "text-fg-2 hover:bg-hover")} onClick={() => updateSettings({ timelineZoom: z })}>
              {z}
            </button>
          ))}
        </div>
        <Dropdown
          width={230}
          trigger={({ toggle, ref }) => (
            <button ref={ref} onClick={toggle} className="btn-ghost btn-sm">
              <GanttChart size={14} /> {col.title} <ChevronDown size={13} />
            </button>
          )}
        >
          {(close) => (
            <div className="menu">
              <MenuLabel>Bars from</MenuLabel>
              {timeCols.map((c) => (
                <button key={c.id} className="menu-item" onClick={() => { updateSettings({ timelineColumnId: c.id }); close(); }}>
                  <span className="flex-1 truncate">{c.title}</span>
                  <span className="text-[11px] text-fg-3">{c.type === "date" ? "Milestone" : "Timeline"}</span>
                  {c.id === col.id && <Check size={14} className="text-primary" />}
                </button>
              ))}
              {!readOnly && !timeCols.some((c) => c.type === "timeline") && (
                <button
                  className="menu-item text-primary"
                  onClick={async () => {
                    close();
                    const c = await actions.addColumn({ title: "Timeline", type: "timeline" }).catch(() => null);
                    if (c) updateSettings({ timelineColumnId: c.id });
                  }}
                >
                  <Plus size={14} /> Add Timeline column
                </button>
              )}
            </div>
          )}
        </Dropdown>
        {isDate && <span className="text-xs text-fg-3">Date columns show as milestones — switch to a Timeline column for ranges.</span>}
      </div>

      {/* chart */}
      <div ref={scrollRef} className="flex-1 min-h-0 overflow-auto border-t border-line-soft relative">
        <div className="relative" style={{ width: LEFT_W + totalW, minHeight: "100%" }}>
          {/* header */}
          <div className="sticky top-0 z-20 flex bg-surface border-b border-line-soft" style={{ height: HEAD_ROW * 2 }}>
            <div className="sticky left-0 z-30 bg-surface border-r border-line-soft flex items-end px-4 pb-1.5 text-xs font-semibold text-fg-3 uppercase tracking-wide shrink-0" style={{ width: LEFT_W }}>
              {noun}
            </div>
            <div className="relative shrink-0" style={{ width: totalW }}>
              {header.top.map((s) => (
                <div key={s.x} className="absolute top-0 border-l border-line-soft text-[12px] font-semibold text-fg-2 px-2 flex items-center overflow-hidden whitespace-nowrap" style={{ left: s.x, width: s.w, height: HEAD_ROW }}>
                  {s.label}
                </div>
              ))}
              {header.bottom.map((s) => (
                <div
                  key={s.x}
                  className={cn("absolute border-l border-line-soft text-[11px] flex items-center overflow-hidden whitespace-nowrap", zoom === "days" ? "justify-center" : "px-1.5", s.weekend ? "text-fg-3 bg-surface-2" : "text-fg-2")}
                  style={{ left: s.x, width: s.w, top: HEAD_ROW, height: HEAD_ROW }}
                >
                  {s.today ? <span className="w-5 h-5 rounded-full bg-primary text-white inline-flex items-center justify-center font-semibold">{s.label}</span> : s.label}
                </div>
              ))}
              <div className="absolute bottom-0 w-0.5 bg-primary" style={{ left: todayX + dayW / 2 - 1, height: 6 }} />
            </div>
          </div>

          {/* body */}
          <div className="relative" style={{ height: Math.max(bodyH, 120) }}>
            <div className="absolute top-0 bottom-0 pointer-events-none" style={{ left: LEFT_W, width: totalW, background: bg }}>
              {zoom === "months" && header.bottom.map((s) => <div key={s.x} className="absolute top-0 bottom-0 border-l border-line-soft" style={{ left: s.x }} />)}
              <div className="absolute top-0 bottom-0 w-0.5 bg-primary/70" style={{ left: todayX + dayW / 2 - 1 }} />
            </div>

            {connectors.length > 0 && (
              <svg className="absolute top-0 pointer-events-none overflow-visible" style={{ left: LEFT_W }} width={totalW} height={bodyH}>
                <defs>
                  <marker id="dw-tl-arrow" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                    <path d="M0,0 L8,4 L0,8 z" fill="var(--text-3)" />
                  </marker>
                  <marker id="dw-tl-arrow-late" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                    <path d="M0,0 L8,4 L0,8 z" fill="var(--danger)" />
                  </marker>
                </defs>
                {connectors.map((c) => (
                  <path key={c.key} d={c.d} fill="none" stroke={c.late ? "var(--danger)" : "var(--text-3)"} strokeWidth={1.5} strokeDasharray={c.late ? "4 3" : undefined} markerEnd={`url(#${c.late ? "dw-tl-arrow-late" : "dw-tl-arrow"})`} />
                ))}
              </svg>
            )}

            {rows.map((r) => {
              if (r.kind === "group") {
                const open = !collapsed.has(r.group.id);
                const spans = r.items.map((i) => liveSpan(i)).filter((s): s is Span => !!s);
                const gFrom = spans.reduce<string | null>((m, s) => (!m || s.from < m ? s.from : m), null);
                const gTo = spans.reduce<string | null>((m, s) => (!m || s.to > m ? s.to : m), null);
                return (
                  <div key={"g" + r.group.id} className="absolute left-0 flex" style={{ top: r.top, height: GROUP_H, width: LEFT_W + totalW }}>
                    <button
                      className="sticky left-0 z-10 bg-surface border-r border-b border-line-soft flex items-center gap-1.5 px-2 text-left shrink-0 hover:bg-surface-2"
                      style={{ width: LEFT_W }}
                      onClick={() => toggleGroup(r.group.id)}
                    >
                      <span style={{ color: r.group.color }}>{open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</span>
                      <span className="font-semibold text-[14px] truncate" style={{ color: r.group.color }}>{r.group.name}</span>
                      <span className="text-xs text-fg-3 ml-auto shrink-0">{r.items.length}</span>
                    </button>
                    <div className="relative border-b border-line-soft shrink-0" style={{ width: totalW }}>
                      {gFrom && gTo && (
                        <div
                          className="absolute rounded-full opacity-60"
                          title={`${r.group.name}: ${fmtDate(gFrom)} – ${fmtDate(gTo)}`}
                          style={{ left: xOf(gFrom), width: (diffDays(gTo, gFrom) + 1) * dayW, top: GROUP_H / 2 - 4, height: 8, background: r.group.color }}
                        />
                      )}
                    </div>
                  </div>
                );
              }
              const it = r.item;
              const s = liveSpan(it);
              const color = colorOf(it, r.group);
              const person = assignee(it);
              const dragging = drag?.id === it.id;
              return (
                <div key={it.id} className="group/row absolute left-0 flex" style={{ top: r.top, height: ROW_H, width: LEFT_W + totalW }}>
                  <div className="sticky left-0 z-10 bg-surface border-r border-b border-line-soft flex items-center shrink-0 group-hover/row:bg-surface-2" style={{ width: LEFT_W }}>
                    <span className="self-stretch w-1 shrink-0" style={{ background: r.group.color }} />
                    <button className="flex-1 min-w-0 text-left px-3 text-[13px] truncate hover:text-primary" onClick={() => openItem(it.id)} title={it.name}>
                      {it.name || <span className="text-fg-3">Untitled</span>}
                    </button>
                    {s && <span className="text-[11px] text-fg-3 pr-3 shrink-0">{isDate ? fmtDate(s.from) : `${diffDays(s.to, s.from) + 1}d`}</span>}
                  </div>
                  <div className="relative border-b border-line-soft/60 shrink-0 group-hover/row:bg-hover/30" style={{ width: totalW }}>
                    {!s ? (
                      !readOnly && (
                        <button
                          className="absolute h-6 px-2 rounded-md border border-dashed border-line text-[12px] text-fg-3 hover:text-primary hover:border-primary flex items-center gap-1 bg-surface opacity-60 group-hover/row:opacity-100"
                          style={{ left: todayX, top: (ROW_H - BAR_H) / 2 }}
                          onClick={() => setDates(it)}
                        >
                          <CalendarPlus size={13} /> Set dates
                        </button>
                      )
                    ) : isDate ? (
                      <Milestone x={xOf(s.from) + dayW / 2} color={color} name={it.name} label={dragging ? fmtDate(s.from) : undefined} readOnly={readOnly} onPointerDown={(e) => startDrag(e, it, "move")} />
                    ) : (
                      <Bar
                        x={xOf(s.from)}
                        w={(diffDays(s.to, s.from) + 1) * dayW}
                        color={color}
                        name={it.name}
                        person={person}
                        dragging={dragging}
                        label={dragging ? `${fmtDate(s.from)} → ${fmtDate(s.to)}` : undefined}
                        title={`${it.name}\n${fmtDate(s.from)} → ${fmtDate(s.to)}`}
                        readOnly={readOnly}
                        onPointerDown={(e, mode) => startDrag(e, it, mode)}
                      />
                    )}
                  </div>
                </div>
              );
            })}

            {!rows.length && <div className="absolute left-0 top-0 p-6 text-fg-3 text-sm" style={{ width: LEFT_W }}>No groups on this board yet.</div>}
          </div>
        </div>
      </div>
    </div>
  );
}

function Bar({ x, w, color, name, person, dragging, label, title, readOnly, onPointerDown }: { x: number; w: number; color: string; name: string; person?: Member; dragging: boolean; label?: string; title: string; readOnly: boolean; onPointerDown: (e: ReactPointerEvent, mode: DragMode) => void }) {
  const fg = textOn(color);
  const inside = w >= 72;
  return (
    <div className="absolute flex items-center" style={{ left: x, top: (ROW_H - BAR_H) / 2, height: BAR_H }}>
      <div
        title={title}
        className={cn("relative h-full rounded-full flex items-center gap-1.5 px-1 text-[12px] font-medium shadow-sm select-none touch-none", readOnly ? "cursor-pointer" : "cursor-grab", dragging && "ring-2 ring-primary shadow-pop cursor-grabbing")}
        style={{ width: Math.max(w, 8), background: color, color: fg }}
        onPointerDown={(e) => onPointerDown(e, "move")}
      >
        {person && w >= 28 && <Avatar user={person} size={18} />}
        {inside && <span className="truncate pr-2">{name}</span>}
        {!readOnly && (
          <>
            <span className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize rounded-l-full hover:bg-black/15" onPointerDown={(e) => onPointerDown(e, "start")} />
            <span className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize rounded-r-full hover:bg-black/15" onPointerDown={(e) => onPointerDown(e, "end")} />
          </>
        )}
      </div>
      {!inside && <span className="ml-2 text-[12px] text-fg-2 whitespace-nowrap pointer-events-none">{name}</span>}
      {label && <span className="absolute -top-5 left-0 text-[11px] font-medium bg-fg text-surface rounded px-1.5 whitespace-nowrap shadow-pop pointer-events-none">{label}</span>}
    </div>
  );
}

function Milestone({ x, color, name, label, readOnly, onPointerDown }: { x: number; color: string; name: string; label?: string; readOnly: boolean; onPointerDown: (e: ReactPointerEvent) => void }) {
  return (
    <div className="absolute flex items-center" style={{ left: x - 8, top: ROW_H / 2 - 8, height: 16 }}>
      <span
        className={cn("w-4 h-4 rotate-45 rounded-[3px] shadow-sm touch-none", readOnly ? "cursor-pointer" : "cursor-grab")}
        style={{ background: color }}
        title={name}
        onPointerDown={onPointerDown}
      />
      <span className="ml-2 text-[12px] text-fg-2 whitespace-nowrap pointer-events-none">{name}</span>
      {label && <span className="absolute -top-5 left-0 text-[11px] font-medium bg-fg text-surface rounded px-1.5 whitespace-nowrap shadow-pop pointer-events-none">{label}</span>}
    </div>
  );
}
