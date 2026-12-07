// Workload: per-person load across the coming weeks, measured in item count or an "effort" numbers column.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { addDays, addWeeks, differenceInCalendarDays, format, parseISO, startOfWeek } from "date-fns";
import { CalendarRange, Check, ChevronDown, ChevronLeft, ChevronRight, Gauge, Plus, UserX, Users } from "lucide-react";
import type { Column, Item, Member } from "../../shared/types";
import { numericValue, statusLabel } from "../../shared/columns";
import { useBoardCtx } from "../lib/board";
import { Avatar, Dropdown, EmptyState, MenuDivider, MenuLabel, Popover } from "../components/ui";
import { cn, fmtDate, textOn, toISO } from "../lib/util";
import type { ViewProps } from "./types";

const WEEKS = 6;
const UNASSIGNED = "__unassigned__";
const GREEN = "#00c875";
const AMBER = "#fdab3d";
const RED = "#df2f4a";

interface Span {
  from: string;
  to: string;
}
interface Entry {
  item: Item;
  amount: number;
  span: Span;
}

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

const fmtNum = (n: number) => (Math.round(n * 10) / 10).toString();

function loadColor(load: number, cap: number) {
  if (load > cap) return RED;
  if (load >= cap * 0.8) return AMBER;
  return GREEN;
}

export default function WorkloadView({ view, items, openItem, updateSettings }: ViewProps) {
  const { bundle, derived, actions, readOnly } = useBoardCtx();
  const { columns, users, groups } = derived;
  const s = view.settings;
  const personCols = columns.filter((c) => c.type === "people");
  const personCol = personCols.find((c) => c.id === s.personColumnId) ?? personCols[0];
  const timeCols = columns.filter((c) => c.type === "date" || c.type === "timeline");
  const dateCol = timeCols.find((c) => c.id === s.dateColumnId) ?? timeCols[0];
  const numCols = columns.filter((c) => c.type === "numbers");
  const effortCol = numCols.find((c) => c.id === s.effortColumnId);
  const capacity = typeof s.capacity === "number" && s.capacity > 0 ? s.capacity : 5;
  const includeDone = s.workloadIncludeDone === true;
  const statusCols = useMemo(() => columns.filter((c) => c.type === "status"), [columns]);
  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const noun = bundle.board.item_noun || "item";

  const [offset, setOffset] = useState(0);
  const [capDraft, setCapDraft] = useState(String(capacity));
  useEffect(() => setCapDraft(String(capacity)), [capacity]);
  const [open, setOpen] = useState<{ anchor: HTMLElement; row: string; week: number } | null>(null);

  const weeks = useMemo(() => {
    const base = startOfWeek(new Date(), { weekStartsOn: 1 });
    return Array.from({ length: WEEKS }, (_, i) => {
      const st = addWeeks(base, offset + i);
      return { from: toISO(st), to: toISO(addDays(st, 6)), date: st, current: offset + i === 0 };
    });
  }, [offset]);

  const { grid, unscheduled } = useMemo(() => {
    const g = new Map<string, Entry[][]>();
    const uns = new Map<string, number>();
    if (!personCol || !dateCol) return { grid: g, unscheduled: uns };
    const row = (k: string) => {
      let r = g.get(k);
      if (!r) {
        r = Array.from({ length: WEEKS }, () => [] as Entry[]);
        g.set(k, r);
      }
      return r;
    };
    for (const it of items) {
      if (!includeDone && statusCols.some((c) => statusLabel(c, it.vals[c.id])?.done)) continue;
      const ids = ((it.vals[personCol.id] as { ids?: string[] } | null)?.ids ?? []).filter((id) => users[id]);
      const keys = ids.length ? ids : [UNASSIGNED];
      const span = spanOf(it, dateCol);
      if (!span) {
        for (const k of keys) uns.set(k, (uns.get(k) ?? 0) + 1);
        continue;
      }
      const total = differenceInCalendarDays(parseISO(span.to), parseISO(span.from)) + 1;
      const effort = effortCol ? numericValue(effortCol, it.vals[effortCol.id]) ?? 0 : 1;
      weeks.forEach((w, wi) => {
        const from = span.from > w.from ? span.from : w.from;
        const to = span.to < w.to ? span.to : w.to;
        if (from > to) return;
        const overlap = differenceInCalendarDays(parseISO(to), parseISO(from)) + 1;
        const amount = effortCol ? (effort * overlap) / total : 1;
        for (const k of keys) row(k)[wi]!.push({ item: it, amount, span });
      });
    }
    return { grid: g, unscheduled: uns };
  }, [items, personCol, dateCol, effortCol, includeDone, statusCols, users, weeks]);

  const members = useMemo(() => [...bundle.members].sort((a, b) => a.name.localeCompare(b.name)), [bundle.members]);

  if (!personCol)
    return (
      <EmptyState
        icon="👥"
        title="Add a People column to see workload"
        action={
          !readOnly && (
            <button
              className="btn-primary"
              onClick={async () => {
                const c = await actions.addColumn({ title: "Owner", type: "people" }).catch(() => null);
                if (c) updateSettings({ personColumnId: c.id });
              }}
            >
              <Plus size={15} /> Add People column
            </button>
          )
        }
      >
        Workload shows how much each person has on their plate, week by week.
      </EmptyState>
    );
  if (!dateCol)
    return (
      <EmptyState
        icon="🗓️"
        title="Add a Timeline or Date column"
        action={
          !readOnly && (
            <button
              className="btn-primary"
              onClick={async () => {
                const c = await actions.addColumn({ title: "Timeline", type: "timeline" }).catch(() => null);
                if (c) updateSettings({ dateColumnId: c.id });
              }}
            >
              <Plus size={15} /> Add Timeline column
            </button>
          )
        }
      >
        Workload places {noun}s into weeks using a Timeline or Date column.
      </EmptyState>
    );

  const commitCap = () => {
    const n = parseFloat(capDraft);
    if (isFinite(n) && n > 0 && n !== capacity) updateSettings({ capacity: n });
    else setCapDraft(String(capacity));
  };
  const sum = (es: Entry[]) => es.reduce((t, e) => t + e.amount, 0);
  const unit = effortCol ? effortCol.settings.unit ?? "" : "";
  const rowKeys: { key: string; member?: Member }[] = [...members.map((m) => ({ key: m.id, member: m })), { key: UNASSIGNED }];
  const openEntries = open ? grid.get(open.row)?.[open.week] ?? [] : [];
  const openWeek = open ? weeks[open.week] : undefined;
  const colTemplate = `220px repeat(${WEEKS}, minmax(104px, 1fr))`;

  const picker = (label: string, icon: ReactNode, current: Column | undefined, options: Column[], onPick: (c: Column | undefined) => void, extra?: { label: string }) => (
    <Dropdown
      width={230}
      trigger={({ toggle, ref }) => (
        <button ref={ref} onClick={toggle} className="btn-ghost btn-sm">
          {icon} <span className="text-fg-3">{label}:</span> {current?.title ?? extra?.label} <ChevronDown size={13} />
        </button>
      )}
    >
      {(close) => (
        <div className="menu">
          <MenuLabel>{label}</MenuLabel>
          {extra && (
            <>
              <button className="menu-item" onClick={() => { onPick(undefined); close(); }}>
                <span className="flex-1">{extra.label}</span>
                {!current && <Check size={14} className="text-primary" />}
              </button>
              {options.length > 0 && <MenuDivider />}
            </>
          )}
          {options.map((c) => (
            <button key={c.id} className="menu-item" onClick={() => { onPick(c); close(); }}>
              <span className="flex-1 truncate">{c.title}</span>
              {current?.id === c.id && <Check size={14} className="text-primary" />}
            </button>
          ))}
          {!extra && !options.length && <div className="px-3 py-1.5 text-xs text-fg-3">No columns</div>}
        </div>
      )}
    </Dropdown>
  );

  return (
    <div className="h-full flex flex-col min-h-0">
      {/* toolbar */}
      <div className="px-6 pb-2 flex items-center gap-1.5 flex-wrap">
        <button className="btn-outline btn-sm" onClick={() => setOffset(0)}>This week</button>
        <button className="icon-btn w-7 h-7" onClick={() => setOffset((o) => o - 1)} aria-label="Previous week"><ChevronLeft size={16} /></button>
        <button className="icon-btn w-7 h-7" onClick={() => setOffset((o) => o + 1)} aria-label="Next week"><ChevronRight size={16} /></button>
        <span className="text-[13px] font-semibold mr-2">{format(weeks[0]!.date, "MMM d")} – {format(parseISO(weeks[WEEKS - 1]!.to), "MMM d, yyyy")}</span>
        {picker("People", <Users size={14} />, personCol, personCols, (c) => c && updateSettings({ personColumnId: c.id }))}
        {picker("Dates", <CalendarRange size={14} />, dateCol, timeCols, (c) => c && updateSettings({ dateColumnId: c.id }))}
        {picker("Effort", <Gauge size={14} />, effortCol, numCols, (c) => updateSettings({ effortColumnId: c?.id ?? null }), { label: "Item count" })}
        <label className="flex items-center gap-1.5 text-[13px] text-fg-2 ml-1">
          Capacity
          <input
            type="number"
            min={0.5}
            step={0.5}
            disabled={readOnly}
            className="input h-7 w-16 px-2 text-[13px]"
            value={capDraft}
            onChange={(e) => setCapDraft(e.target.value)}
            onBlur={commitCap}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          />
          <span className="text-fg-3 text-xs">{effortCol ? `${unit ? unit + " " : ""}/ week` : `${noun}s / week`}</span>
        </label>
        <label className="flex items-center gap-1.5 text-[13px] text-fg-2 ml-2 cursor-pointer select-none">
          <input type="checkbox" checked={includeDone} onChange={(e) => updateSettings({ workloadIncludeDone: e.target.checked })} />
          Include done
        </label>
        <span className="flex-1" />
        <span className="flex items-center gap-3 text-[11px] text-fg-3">
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: GREEN }} />Under</span>
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: AMBER }} />Near</span>
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: RED }} />Over</span>
        </span>
      </div>

      {/* grid */}
      <div className="flex-1 min-h-0 overflow-auto px-6 pb-4">
        <div className="min-w-[860px] border border-line-soft rounded-lg overflow-hidden bg-surface">
          <div className="grid sticky top-0 z-10 bg-surface-2 border-b border-line-soft" style={{ gridTemplateColumns: colTemplate }}>
            <div className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-fg-3">Person</div>
            {weeks.map((w) => (
              <div key={w.from} className={cn("px-2 py-2 text-center border-l border-line-soft", w.current && "text-primary")}>
                <div className="text-[12px] font-semibold">{format(w.date, "MMM d")}</div>
                <div className="text-[11px] text-fg-3">{w.current ? "This week" : `Week ${format(w.date, "I")}`}</div>
              </div>
            ))}
          </div>
          {rowKeys.map(({ key, member }) => {
            const cells = grid.get(key);
            const total = cells ? cells.reduce((t, es) => t + sum(es), 0) : 0;
            const uns = unscheduled.get(key) ?? 0;
            if (key === UNASSIGNED && !cells && !uns) return null;
            return (
              <div key={key} className="grid border-b border-line-soft last:border-b-0 hover:bg-surface-2/60" style={{ gridTemplateColumns: colTemplate }}>
                <div className="flex items-center gap-2.5 px-3 py-2 min-w-0">
                  {member ? <Avatar user={member} size={30} /> : <span className="w-[30px] h-[30px] rounded-full bg-surface-3 text-fg-3 inline-flex items-center justify-center shrink-0"><UserX size={15} /></span>}
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium truncate">{member ? member.name : "Unassigned"}</div>
                    <div className="text-[11px] text-fg-3 truncate">
                      {fmtNum(total)} {effortCol ? unit || "pts" : total === 1 ? noun : `${noun}s`}
                      {uns > 0 && <span title={`${uns} without ${dateCol.title.toLowerCase()}`}> · {uns} unscheduled</span>}
                    </div>
                  </div>
                </div>
                {weeks.map((w, wi) => {
                  const es = cells?.[wi] ?? [];
                  const load = sum(es);
                  const empty = es.length === 0;
                  const color = key === UNASSIGNED ? undefined : loadColor(load, capacity);
                  const pct = Math.min(100, Math.round((load / capacity) * 100));
                  return (
                    <div key={w.from} className={cn("border-l border-line-soft p-1.5 flex", w.current && "bg-primary-soft/20")}>
                      {empty ? (
                        <div className="flex-1 rounded-md border border-dashed border-line-soft" />
                      ) : (
                        <button
                          className={cn("flex-1 rounded-md flex flex-col items-center justify-center py-1.5 hover:brightness-95 transition relative overflow-hidden", !color && "bg-surface-3 text-fg")}
                          style={color ? { background: color, color: textOn(color) } : undefined}
                          onClick={(e) => setOpen({ anchor: e.currentTarget, row: key, week: wi })}
                          title={`${fmtNum(load)} / ${fmtNum(capacity)} — ${es.length} ${es.length === 1 ? noun : `${noun}s`}`}
                        >
                          <span className="text-[14px] font-semibold leading-tight">
                            {fmtNum(load)}
                            {color && <span className="text-[11px] font-normal opacity-80"> / {fmtNum(capacity)}</span>}
                          </span>
                          <span className="text-[10px] opacity-80 leading-tight">{effortCol ? `${es.length} ${es.length === 1 ? noun : `${noun}s`}` : color ? `${pct}%` : ""}</span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
          {!members.length && <div className="p-6 text-center text-fg-3 text-sm">No members on this board yet.</div>}
        </div>
      </div>

      <Popover anchor={open?.anchor ?? null} open={!!open} onClose={() => setOpen(null)} width={300}>
        {open && openWeek && (
          <div className="menu">
            <div className="px-3 pt-1 pb-2 border-b border-line-soft">
              <div className="text-[13px] font-semibold">{open.row === UNASSIGNED ? "Unassigned" : users[open.row]?.name}</div>
              <div className="text-[11px] text-fg-3">Week of {fmtDate(openWeek.from)} · {fmtNum(openEntries.reduce((t, e) => t + e.amount, 0))}{open.row !== UNASSIGNED ? ` / ${fmtNum(capacity)}` : ""}</div>
            </div>
            <div className="max-h-[300px] overflow-y-auto py-1">
              {openEntries.map(({ item, amount, span }) => (
                <button key={item.id} className="menu-item" onClick={() => { setOpen(null); openItem(item.id); }}>
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: groupById.get(item.group_id)?.color ?? "#c4c4c4" }} />
                  <span className="flex-1 min-w-0">
                    <span className="block truncate">{item.name || "Untitled"}</span>
                    <span className="block text-[11px] text-fg-3">{span.from === span.to ? fmtDate(span.from) : `${fmtDate(span.from)} – ${fmtDate(span.to)}`}</span>
                  </span>
                  {effortCol && <span className="text-xs text-fg-2 shrink-0">{fmtNum(amount)}</span>}
                </button>
              ))}
            </div>
          </div>
        )}
      </Popover>
    </div>
  );
}
