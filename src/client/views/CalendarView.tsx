// Calendar: items on a month (or week) grid by a date / timeline column. Drag pills between days to reschedule.
import { useMemo, useState, type DragEvent } from "react";
import { addDays, addMonths, addWeeks, differenceInCalendarDays, endOfMonth, endOfWeek, format, isSameMonth, parseISO, startOfMonth, startOfWeek } from "date-fns";
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import type { Column, Item } from "../../shared/types";
import { statusLabel } from "../../shared/columns";
import { useBoardCtx } from "../lib/board";
import { Dropdown, EmptyState, MenuDivider, MenuLabel, Popover } from "../components/ui";
import { cn, textOn, todayISO, toISO } from "../lib/util";
import type { ViewProps } from "./types";

const WEEK_STARTS_ON = 1 as const; // Monday
const MAX_PILLS = 3;
const DND_MIME = "application/x-dw-calendar-item";
const FALLBACK_COLOR = "#579bfc";

type Mode = "month" | "week";
interface Span {
  from: string;
  to: string;
}

const noop = () => undefined;

function spanOf(item: Item, col: Column): Span | null {
  const v = item.vals[col.id];
  if (!v || typeof v !== "object") return null;
  if (col.type === "date") {
    const d = (v as { date?: string }).date;
    return d ? { from: d, to: d } : null;
  }
  const t = v as { from?: string; to?: string };
  if (!t.from) return null;
  const to = t.to && t.to >= t.from ? t.to : t.from;
  return { from: t.from, to };
}

const shiftISO = (iso: string, days: number) => toISO(addDays(parseISO(iso), days));

export default function CalendarView({ view, items, openItem, updateSettings }: ViewProps) {
  const { bundle, derived, actions, readOnly } = useBoardCtx();
  const { columns, groups } = derived;
  const dateCols = columns.filter((c) => c.type === "date" || c.type === "timeline");
  const col = dateCols.find((c) => c.id === view.settings.dateColumnId) ?? dateCols.find((c) => c.type === "date") ?? dateCols[0];
  const statusCol = columns.find((c) => c.type === "status");
  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const noun = bundle.board.item_noun || "item";

  const mode: Mode = view.settings.calendarMode === "week" ? "week" : "month";
  const [cursor, setCursor] = useState(() => new Date());
  const [dropDay, setDropDay] = useState<string | null>(null);
  const [more, setMore] = useState<{ anchor: HTMLElement; day: string } | null>(null);
  const [undatedAnchor, setUndatedAnchor] = useState<HTMLElement | null>(null);
  const today = todayISO();

  const days = useMemo(() => {
    const start = mode === "month" ? startOfWeek(startOfMonth(cursor), { weekStartsOn: WEEK_STARTS_ON }) : startOfWeek(cursor, { weekStartsOn: WEEK_STARTS_ON });
    const end = mode === "month" ? endOfWeek(endOfMonth(cursor), { weekStartsOn: WEEK_STARTS_ON }) : endOfWeek(cursor, { weekStartsOn: WEEK_STARTS_ON });
    const n = differenceInCalendarDays(end, start) + 1;
    return Array.from({ length: n }, (_, i) => addDays(start, i));
  }, [cursor, mode]);
  const rangeStart = toISO(days[0]!);
  const rangeEnd = toISO(days[days.length - 1]!);

  const { byDay, undated } = useMemo(() => {
    const map = new Map<string, Item[]>();
    const undatedItems: Item[] = [];
    if (!col) return { byDay: map, undated: undatedItems };
    for (const it of items) {
      const s = spanOf(it, col);
      if (!s) {
        undatedItems.push(it);
        continue;
      }
      if (s.to < rangeStart || s.from > rangeEnd) continue;
      const from = s.from < rangeStart ? rangeStart : s.from;
      const to = s.to > rangeEnd ? rangeEnd : s.to;
      const n = differenceInCalendarDays(parseISO(to), parseISO(from));
      for (let i = 0; i <= n; i++) {
        const d = shiftISO(from, i);
        const list = map.get(d);
        if (list) list.push(it);
        else map.set(d, [it]);
      }
    }
    // multi-day items first so they line up across days
    for (const list of map.values()) list.sort((a, b) => Number(isMulti(b, col)) - Number(isMulti(a, col)));
    return { byDay: map, undated: undatedItems };
  }, [items, col, rangeStart, rangeEnd]);

  const colorOf = (it: Item) => {
    const l = statusCol ? statusLabel(statusCol, it.vals[statusCol.id]) : undefined;
    return l?.color ?? groupById.get(it.group_id)?.color ?? FALLBACK_COLOR;
  };

  if (!col)
    return (
      <EmptyState
        icon="📅"
        title="Add a Date column to use the calendar"
        action={
          !readOnly && (
            <button
              className="btn-primary"
              onClick={async () => {
                const c = await actions.addColumn({ title: "Date", type: "date" }).catch(() => null);
                if (c) updateSettings({ dateColumnId: c.id });
              }}
            >
              <Plus size={15} /> Add Date column
            </button>
          )
        }
      >
        The calendar places {noun}s by a Date or Timeline column. This board doesn't have one yet.
      </EmptyState>
    );

  const move = (dir: number) => setCursor((c) => (mode === "month" ? addMonths(c, dir) : addWeeks(c, dir)));
  const title = mode === "month" ? format(cursor, "MMMM yyyy") : `${format(days[0]!, "MMM d")} – ${format(days[6]!, days[0]!.getMonth() === days[6]!.getMonth() ? "d, yyyy" : "MMM d, yyyy")}`;

  const reschedule = (itemId: string, fromDay: string, toDay: string) => {
    const it = items.find((i) => i.id === itemId);
    if (!it || fromDay === toDay) return;
    const delta = differenceInCalendarDays(parseISO(toDay), parseISO(fromDay));
    const v = it.vals[col.id];
    if (col.type === "date") {
      const old = (v ?? {}) as { date?: string; time?: string };
      actions.setValue(itemId, col.id, { ...old, date: old.date ? shiftISO(old.date, delta) : toDay }).catch(noop);
    } else {
      const s = spanOf(it, col);
      actions.setValue(itemId, col.id, s ? { from: shiftISO(s.from, delta), to: shiftISO(s.to, delta) } : { from: toDay, to: toDay }).catch(noop);
    }
  };

  const createOn = async (day: string) => {
    const vals = { [col.id]: col.type === "date" ? { date: day } : { from: day, to: day } };
    const it = await actions.addItem({ groupId: groups[0]?.id, name: `New ${noun}`, vals }).catch(() => null);
    if (it) openItem(it.id);
  };

  const onDragOver = (e: DragEvent, day: string) => {
    if (readOnly || !e.dataTransfer.types.includes(DND_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dropDay !== day) setDropDay(day);
  };
  const onDrop = (e: DragEvent, day: string) => {
    setDropDay(null);
    const raw = e.dataTransfer.getData(DND_MIME);
    if (!raw) return;
    e.preventDefault();
    try {
      const { id, day: from } = JSON.parse(raw) as { id: string; day: string };
      reschedule(id, from, day);
    } catch {
      /* ignore */
    }
  };

  const pill = (it: Item, day: string, full?: boolean) => {
    const color = colorOf(it);
    const s = spanOf(it, col);
    const multi = !!s && s.from !== s.to;
    const startsHere = !s || s.from === day;
    const endsHere = !s || s.to === day;
    return (
      <div
        key={it.id}
        draggable={!readOnly}
        onDragStart={(e) => {
          e.dataTransfer.setData(DND_MIME, JSON.stringify({ id: it.id, day }));
          e.dataTransfer.effectAllowed = "move";
        }}
        onDragEnd={() => setDropDay(null)}
        onClick={(e) => {
          e.stopPropagation();
          setMore(null);
          openItem(it.id);
        }}
        title={`${it.name}${s ? ` · ${s.from === s.to ? s.from : `${s.from} → ${s.to}`}` : ""}`}
        className={cn(
          "h-[22px] leading-[22px] px-2 text-[12px] font-medium truncate cursor-pointer hover:brightness-95 shadow-sm select-none",
          full ? "rounded-md" : cn(multi && !startsHere ? "rounded-l-none -ml-1 pl-3" : "rounded-l-md", multi && !endsHere ? "rounded-r-none -mr-1" : "rounded-r-md"),
          !readOnly && "active:cursor-grabbing",
        )}
        style={{ background: color, color: textOn(color) }}
      >
        {it.name || "Untitled"}
      </div>
    );
  };

  const weekdayNames = days.slice(0, 7).map((d) => format(d, "EEE"));
  const weeks = days.length / 7;

  return (
    <div className="h-full flex flex-col min-h-0 px-6 pb-4">
      {/* toolbar */}
      <div className="flex items-center gap-2 pb-2 flex-wrap">
        <button className="btn-outline btn-sm" onClick={() => setCursor(new Date())}>Today</button>
        <button className="icon-btn w-7 h-7" onClick={() => move(-1)} aria-label="Previous"><ChevronLeft size={16} /></button>
        <button className="icon-btn w-7 h-7" onClick={() => move(1)} aria-label="Next"><ChevronRight size={16} /></button>
        <h2 className="text-[16px] font-semibold ml-1 min-w-[150px]">{title}</h2>
        <span className="flex-1" />
        {undated.length > 0 && (
          <button className="btn-ghost btn-sm text-fg-2" onClick={(e) => setUndatedAnchor(e.currentTarget)}>
            {undated.length} without date
          </button>
        )}
        <Dropdown
          width={230}
          placement="bottom-end"
          trigger={({ toggle, ref }) => (
            <button ref={ref} onClick={toggle} className="btn-ghost btn-sm">
              <CalendarDays size={14} /> {col.title} <ChevronDown size={13} />
            </button>
          )}
        >
          {(close) => (
            <div className="menu">
              <MenuLabel>Show by column</MenuLabel>
              {dateCols.map((c) => (
                <button key={c.id} className="menu-item" onClick={() => { updateSettings({ dateColumnId: c.id }); close(); }}>
                  <span className="flex-1 truncate">{c.title}</span>
                  <span className="text-[11px] text-fg-3">{c.type === "date" ? "Date" : "Timeline"}</span>
                  {c.id === col.id && <Check size={14} className="text-primary" />}
                </button>
              ))}
            </div>
          )}
        </Dropdown>
        <div className="flex rounded-md border border-line overflow-hidden">
          {(["month", "week"] as const).map((m) => (
            <button key={m} className={cn("px-3 h-7 text-xs font-medium capitalize", mode === m ? "bg-primary text-white" : "text-fg-2 hover:bg-hover")} onClick={() => updateSettings({ calendarMode: m })}>
              {m}
            </button>
          ))}
        </div>
      </div>

      {/* grid */}
      <div className="flex-1 min-h-0 flex flex-col border border-line-soft rounded-lg overflow-hidden bg-surface">
        <div className="grid grid-cols-7 border-b border-line-soft bg-surface-2 shrink-0">
          {weekdayNames.map((n, i) => (
            <div key={n + i} className="px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-fg-3">{n}</div>
          ))}
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto">
          <div className="grid grid-cols-7 min-h-full" style={{ gridTemplateRows: `repeat(${weeks}, minmax(${mode === "week" ? 320 : 112}px, 1fr))` }}>
            {days.map((d, idx) => {
              const iso = toISO(d);
              const list = byDay.get(iso) ?? [];
              const outside = mode === "month" && !isSameMonth(d, cursor);
              const isToday = iso === today;
              const weekend = d.getDay() === 0 || d.getDay() === 6;
              const visible = mode === "week" ? list : list.slice(0, MAX_PILLS);
              const hidden = list.length - visible.length;
              return (
                <div
                  key={iso}
                  onDragOver={(e) => onDragOver(e, iso)}
                  onDragLeave={() => setDropDay((x) => (x === iso ? null : x))}
                  onDrop={(e) => onDrop(e, iso)}
                  className={cn(
                    "group/day relative flex flex-col min-w-0 min-h-0 border-line-soft p-1 gap-[3px]",
                    idx % 7 !== 6 && "border-r",
                    idx < days.length - 7 && "border-b",
                    (outside || weekend) && "bg-surface-2",
                    dropDay === iso && "bg-selected",
                    isToday && "ring-2 ring-inset ring-primary/60",
                  )}
                >
                  <div className="flex items-center justify-between px-0.5 h-6 shrink-0">
                    <span className={cn("text-[12px] font-medium w-6 h-6 inline-flex items-center justify-center rounded-full", isToday ? "bg-primary text-white" : outside ? "text-fg-3" : "text-fg-2")}>
                      {d.getDate() === 1 && mode === "month" && !isToday ? format(d, "MMM d") : d.getDate()}
                    </span>
                    {!readOnly && (
                      <button className="icon-btn w-6 h-6 opacity-0 group-hover/day:opacity-100 focus:opacity-100" title={`Add ${noun} on ${format(d, "MMM d")}`} onClick={() => void createOn(iso)}>
                        <Plus size={14} />
                      </button>
                    )}
                  </div>
                  <div className={cn("flex flex-col gap-[3px] min-h-0", mode === "week" && "overflow-y-auto")}>{visible.map((it) => pill(it, iso))}</div>
                  {hidden > 0 && (
                    <button className="text-left text-[11px] font-medium text-fg-2 hover:text-fg hover:bg-hover rounded px-1.5 h-5 shrink-0" onClick={(e) => setMore({ anchor: e.currentTarget, day: iso })}>
                      +{hidden} more
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <Popover anchor={more?.anchor ?? null} open={!!more} onClose={() => setMore(null)} width={240}>
        {more && (
          <div className="menu p-2">
            <div className="text-xs font-semibold text-fg-2 px-1 pb-1.5">{format(parseISO(more.day), "EEEE, MMM d")}</div>
            <div className="flex flex-col gap-1 max-h-[300px] overflow-y-auto">{(byDay.get(more.day) ?? []).map((it) => pill(it, more.day, true))}</div>
          </div>
        )}
      </Popover>

      <Popover anchor={undatedAnchor} open={!!undatedAnchor} onClose={() => setUndatedAnchor(null)} width={260} placement="bottom-end">
        <div className="menu max-h-[340px] overflow-y-auto">
          <MenuLabel>No {col.title.toLowerCase()} set</MenuLabel>
          {undated.map((it) => (
            <button key={it.id} className="menu-item" onClick={() => { setUndatedAnchor(null); openItem(it.id); }}>
              <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: colorOf(it) }} />
              <span className="flex-1 truncate">{it.name || "Untitled"}</span>
            </button>
          ))}
          {!readOnly && (
            <>
              <MenuDivider />
              <div className="px-3 py-1 text-[11px] text-fg-3">Open a {noun} to set its date.</div>
            </>
          )}
        </div>
      </Popover>
    </div>
  );
}

function isMulti(it: Item, col: Column) {
  const s = spanOf(it, col);
  return !!s && s.from !== s.to;
}
