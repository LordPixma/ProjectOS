// Renders + edits a single column value. Used by Table, Kanban cards, Item panel, Forms and My Work.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Clock, ExternalLink, FileText, Link2, Mail, MapPin, Pause, Phone, Play, Plus, Search, Star, ThumbsUp, Trash2, Upload, X, AlertCircle } from "lucide-react";
import type { Column, Item, Member, StatusLabel } from "../../shared/types";
import { computedValue } from "../../shared/derived";
import { formatDuration, isOverdue, newId, numericValue, optionLabels, PALETTE, statusLabel, valueToText, type ValueContext } from "../../shared/columns";
import { Avatar, AvatarStack, ColorGrid, Popover } from "../components/ui";
import { cn, fmtBytes, fmtDate, textOn, timeAgo, todayISO, toISO, fmtRange } from "../lib/util";
import { api, fileUrl } from "../lib/api";
import { toast, toastError } from "../lib/toast";

export interface CellEnv {
  members: Member[];
  users: Record<string, Member>;
  ctx: ValueContext;
  columns: Column[];
  readOnly?: boolean;
  setValue: (itemId: string, columnId: string, value: unknown) => void;
  updateColumnSettings?: (columnId: string, settings: Record<string, unknown>) => void;
  /** item candidates for connect/dependency pickers */
  loadRelationItems?: (column: Column) => Promise<{ id: string; name: string; board_id: string }[]>;
  meId?: string;
}

type CellProps = { item: Item; column: Column; env: CellEnv; compact?: boolean };

export function Cell(props: CellProps) {
  const { column } = props;
  switch (column.type) {
    case "status": return <StatusCell {...props} />;
    case "people": return <PeopleCell {...props} />;
    case "date": return <DateCell {...props} />;
    case "timeline": return <TimelineCell {...props} />;
    case "numbers": return <TextLikeCell {...props} kind="number" />;
    case "text": return <TextLikeCell {...props} kind="text" />;
    case "email": return <TextLikeCell {...props} kind="email" />;
    case "phone": return <TextLikeCell {...props} kind="phone" />;
    case "location": return <TextLikeCell {...props} kind="location" />;
    case "long_text": return <LongTextCell {...props} />;
    case "dropdown":
    case "tags": return <OptionsCell {...props} />;
    case "checkbox": return <CheckboxCell {...props} />;
    case "link": return <LinkCell {...props} />;
    case "rating": return <RatingCell {...props} />;
    case "progress": return <ProgressCell {...props} />;
    case "formula":
    case "mirror": return <ComputedCell {...props} />;
    case "files": return <FilesCell {...props} />;
    case "time_tracking": return <TimeCell {...props} />;
    case "board_relation":
    case "dependency": return <RelationCell {...props} />;
    case "color": return <ColorCell {...props} />;
    case "vote": return <VoteCell {...props} />;
    case "creation_log": {
      const u = props.env.users[props.item.created_by ?? ""];
      return <div className="flex items-center gap-1.5 px-2 text-fg-2 text-xs w-full justify-center">{u ? <Avatar user={u} size={20} /> : <span>Form</span>}<span>{fmtDate(new Date(props.item.created_at).toISOString().slice(0, 10))}</span></div>;
    }
    case "last_updated":
      return <div className="text-fg-2 text-xs px-2">{timeAgo(props.item.updated_at)}</div>;
    case "item_id":
      return <div className="text-fg-3 text-[11px] font-mono px-2 truncate select-all">{props.item.id}</div>;
    default:
      return <div className="px-2 truncate">{valueToText(column, props.item.vals[column.id], props.item, props.env.ctx)}</div>;
  }
}

/** Generic wrapper that opens a popover editor from the cell. */
function PopCell({ children, editor, disabled, className, width, placement }: { children: ReactNode; editor: (close: () => void) => ReactNode; disabled?: boolean; className?: string; width?: number; placement?: "bottom" | "bottom-start" | "bottom-end" }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  return (
    <>
      <div ref={ref} className={cn("w-full h-full flex items-center justify-center", !disabled && "cursor-pointer", open && "outline outline-2 -outline-offset-2 outline-primary", className)} onClick={(e) => { e.stopPropagation(); if (!disabled) setOpen(true); }}>
        {children}
      </div>
      <Popover anchor={ref.current} open={open} onClose={() => setOpen(false)} placement={placement ?? "bottom"} width={width}>
        {editor(() => setOpen(false))}
      </Popover>
    </>
  );
}

// ---- Status ----
function StatusCell({ item, column, env, compact }: CellProps) {
  const l = statusLabel(column, item.vals[column.id]);
  const [pop, setPop] = useState(false);
  return (
    <PopCell
      disabled={env.readOnly}
      width={230}
      editor={(close) => <StatusEditor column={column} env={env} current={l?.id} onPick={(id) => { env.setValue(item.id, column.id, id ? { label: id } : null); if (column.settings.labels?.find((x) => x.id === id)?.done) { setPop(true); setTimeout(() => setPop(false), 400); } close(); }} />}
    >
      <div className={cn("w-full h-full flex items-center justify-center text-[13px] font-medium px-1 relative", compact && "rounded h-6", pop && "animate-celebrate")} style={{ background: l?.color ?? "#c4c4c4", color: textOn(l?.color ?? "#c4c4c4") }}>
        <span className="truncate">{l?.label ?? ""}</span>
        {!compact && <span className="absolute right-0 top-0 border-[6px] border-transparent" style={{ borderTopColor: "rgba(0,0,0,0.15)", borderRightColor: "rgba(0,0,0,0.15)" }} />}
      </div>
    </PopCell>
  );
}

export function StatusEditor({ column, env, current, onPick }: { column: Column; env: CellEnv; current?: string; onPick: (id: string | null) => void }) {
  const [editing, setEditing] = useState(false);
  const [labels, setLabels] = useState<StatusLabel[]>(column.settings.labels ?? []);
  useEffect(() => setLabels(column.settings.labels ?? []), [column.settings.labels]);
  if (editing)
    return (
      <div className="menu p-2 w-[260px]">
        {labels.map((l, i) => (
          <div key={l.id} className="flex items-center gap-1.5 mb-1.5">
            <LabelColor color={l.color} onChange={(c) => setLabels(labels.map((x, j) => (j === i ? { ...x, color: c } : x)))} />
            <input className="input h-7 flex-1" value={l.label} onChange={(e) => setLabels(labels.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
            <button title="Counts as done" className={cn("icon-btn w-7 h-7", l.done && "text-success")} onClick={() => setLabels(labels.map((x, j) => (j === i ? { ...x, done: !x.done } : x)))}><Check size={14} /></button>
            <button className="icon-btn w-7 h-7" onClick={() => setLabels(labels.filter((_, j) => j !== i))}><X size={14} /></button>
          </div>
        ))}
        <button className="btn-ghost btn-sm w-full" onClick={() => setLabels([...labels, { id: newId("l", 6), label: "New label", color: PALETTE[labels.length % PALETTE.length] }])}><Plus size={14} /> New label</button>
        <div className="flex justify-end gap-2 mt-2">
          <button className="btn-ghost btn-sm" onClick={() => setEditing(false)}>Cancel</button>
          <button className="btn-primary btn-sm" onClick={() => { env.updateColumnSettings?.(column.id, { labels: labels.filter((l) => l.label.trim()) }); setEditing(false); }}>Apply</button>
        </div>
      </div>
    );
  return (
    <div className="menu p-2 w-[230px]">
      <div className="grid gap-1.5">
        {(column.settings.labels ?? []).map((l) => (
          <button key={l.id} className={cn("h-8 rounded text-[13px] font-medium hover:opacity-90 truncate px-2", current === l.id && "ring-2 ring-offset-1 ring-primary ring-offset-surface")} style={{ background: l.color, color: textOn(l.color) }} onClick={() => onPick(l.id)}>
            {l.label}
          </button>
        ))}
        <button className="h-8 rounded text-[13px] border border-dashed border-line text-fg-2 hover:bg-hover" onClick={() => onPick(null)}>Clear</button>
      </div>
      {env.updateColumnSettings && (
        <button className="menu-item mt-1 justify-center text-fg-2" onClick={() => setEditing(true)}>✏️ Edit labels</button>
      )}
    </div>
  );
}

function LabelColor({ color, onChange }: { color: string; onChange: (c: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={ref} className="w-7 h-7 rounded shrink-0" style={{ background: color }} onClick={() => setOpen(true)} />
      <Popover anchor={ref.current} open={open} onClose={() => setOpen(false)}>
        <div className="menu"><ColorGrid value={color} onChange={(c) => { onChange(c); setOpen(false); }} /></div>
      </Popover>
    </>
  );
}

// ---- People ----
function PeopleCell({ item, column, env, compact }: CellProps) {
  const ids = (item.vals[column.id] as { ids?: string[] } | null)?.ids ?? [];
  const people = ids.map((id) => env.users[id]).filter(Boolean);
  return (
    <PopCell disabled={env.readOnly} width={260} editor={() => <PeoplePicker env={env} selected={ids} onChange={(next) => env.setValue(item.id, column.id, next)} />}>
      {people.length ? <AvatarStack users={people} size={compact ? 22 : 26} max={compact ? 2 : 3} /> : <span className="text-fg-3 opacity-0 group-hover/row:opacity-100"><Avatar user={null} size={compact ? 22 : 26} /></span>}
    </PopCell>
  );
}

export function PeoplePicker({ env, selected, onChange }: { env: CellEnv; selected: string[]; onChange: (ids: string[]) => void }) {
  const [q, setQ] = useState("");
  const list = env.members.filter((m) => m.name.toLowerCase().includes(q.toLowerCase()) || m.email?.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="menu p-2 w-[260px]">
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-1 mb-2">
          {selected.map((id) => env.users[id]).filter(Boolean).map((u) => (
            <span key={u.id} className="chip bg-surface-3 pl-0.5">
              <Avatar user={u} size={18} /> {u.name.split(" ")[0]}
              <button onClick={() => onChange(selected.filter((x) => x !== u.id))}><X size={12} /></button>
            </span>
          ))}
        </div>
      )}
      <div className="relative mb-1">
        <Search size={14} className="absolute left-2 top-2.5 text-fg-3" />
        <input autoFocus className="input h-8 pl-7" placeholder="Search names" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="max-h-[220px] overflow-y-auto">
        {list.map((m) => (
          <button key={m.id} className="menu-item rounded" onClick={() => onChange(selected.includes(m.id) ? selected.filter((x) => x !== m.id) : [...selected, m.id])}>
            <Avatar user={m} size={22} />
            <span className="flex-1 truncate">{m.name}{m.id === env.meId ? " (you)" : ""}</span>
            {selected.includes(m.id) && <Check size={14} className="text-primary" />}
          </button>
        ))}
        {!list.length && <div className="text-fg-3 text-xs p-2">No one found — invite teammates from workspace settings.</div>}
      </div>
    </div>
  );
}

// ---- Date ----
function DateCell({ item, column, env }: CellProps) {
  const v = item.vals[column.id] as { date?: string; time?: string } | null;
  const overdue = isOverdue(column, v, item, env.columns);
  const isToday = v?.date === todayISO();
  return (
    <PopCell disabled={env.readOnly} width={250} editor={(close) => <DateEditor value={v?.date} time={v?.time} withTime={!!column.settings.includeTime} onChange={(d, t) => { env.setValue(item.id, column.id, d ? { date: d, ...(t ? { time: t } : {}) } : null); if (!column.settings.includeTime) close(); }} />}>
      {v?.date ? (
        <span className={cn("flex items-center gap-1 text-[13px]", overdue && "text-danger", isToday && "text-primary font-medium")}>
          {overdue && <AlertCircle size={13} />}
          {isToday ? "Today" : fmtDate(v.date)}
          {v.time ? <span className="text-fg-3 text-xs">{v.time}</span> : null}
        </span>
      ) : null}
    </PopCell>
  );
}

export function DateEditor({ value, time, withTime, onChange }: { value?: string; time?: string; withTime?: boolean; onChange: (d: string | null, t?: string) => void }) {
  const quick = [
    ["Today", 0],
    ["Tomorrow", 1],
    ["Next week", 7],
  ] as const;
  return (
    <div className="menu p-3 w-[250px]">
      <input autoFocus type="date" className="input" value={value ?? ""} onChange={(e) => onChange(e.target.value || null, time)} />
      {withTime && <input type="time" className="input mt-2" value={time ?? ""} onChange={(e) => onChange(value ?? todayISO(), e.target.value)} />}
      <div className="flex flex-wrap gap-1 mt-2">
        {quick.map(([l, d]) => (
          <button key={l} className="btn-outline btn-sm" onClick={() => onChange(toISO(new Date(Date.now() + d * 86400000)), time)}>{l}</button>
        ))}
        {value && <button className="btn-ghost btn-sm text-danger" onClick={() => onChange(null)}>Clear</button>}
      </div>
    </div>
  );
}

// ---- Timeline ----
function TimelineCell({ item, column, env }: CellProps) {
  const v = item.vals[column.id] as { from?: string; to?: string } | null;
  let pct = 0;
  if (v?.from && v.to) {
    const a = new Date(v.from).getTime(), b = new Date(v.to).getTime() + 86400000, n = Date.now();
    pct = Math.max(0, Math.min(100, ((n - a) / Math.max(1, b - a)) * 100));
  }
  return (
    <PopCell disabled={env.readOnly} width={260} editor={() => <TimelineEditor value={v} onChange={(nv) => env.setValue(item.id, column.id, nv)} />}>
      {v?.from ? (
        <div className="relative w-[88%] h-6 rounded-full overflow-hidden text-xs flex items-center justify-center bg-surface-3 border border-line-soft" title={`${fmtDate(v.from)} – ${fmtDate(v.to ?? v.from)}`}>
          <div className="absolute inset-y-0 left-0" style={{ width: `${pct}%`, background: "var(--grad)", opacity: 0.85 }} />
          <span className="relative px-2 truncate whitespace-nowrap font-medium" style={{ color: pct > 50 ? "#fff" : "var(--text)" }}>{fmtRange(v.from, v.to ?? v.from)}</span>
        </div>
      ) : (
        <div className="w-[85%] h-6 rounded-full bg-surface-3 opacity-0 group-hover/row:opacity-100" />
      )}
    </PopCell>
  );
}

export function TimelineEditor({ value, onChange }: { value: { from?: string; to?: string } | null; onChange: (v: { from: string; to: string } | null) => void }) {
  const [from, setFrom] = useState(value?.from ?? "");
  const [to, setTo] = useState(value?.to ?? "");
  const save = (f: string, t: string) => {
    if (f && t) onChange(f <= t ? { from: f, to: t } : { from: t, to: f });
  };
  return (
    <div className="menu p-3 w-[260px] grid gap-2">
      <label className="label">Start<input autoFocus type="date" className="input mt-1" value={from} onChange={(e) => { setFrom(e.target.value); save(e.target.value, to || e.target.value); if (!to) setTo(e.target.value); }} /></label>
      <label className="label">End<input type="date" className="input mt-1" value={to} onChange={(e) => { setTo(e.target.value); save(from || e.target.value, e.target.value); }} /></label>
      {value && <button className="btn-ghost btn-sm text-danger" onClick={() => { setFrom(""); setTo(""); onChange(null); }}>Clear</button>}
    </div>
  );
}

// ---- Text-like (inline input) ----
function TextLikeCell({ item, column, env, kind }: CellProps & { kind: "text" | "number" | "email" | "phone" | "location" }) {
  const raw = item.vals[column.id];
  const str = kind === "location" ? (raw as { address?: string } | null)?.address ?? "" : raw === null || raw === undefined ? "" : String(raw);
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(str);
  useEffect(() => setV(str), [str]);
  const commit = () => {
    setEditing(false);
    if (v === str) return;
    if (kind === "number") env.setValue(item.id, column.id, v.trim() === "" ? null : parseFloat(v));
    else if (kind === "location") env.setValue(item.id, column.id, v.trim() ? { address: v.trim() } : null);
    else env.setValue(item.id, column.id, v.trim() || null);
  };
  if (editing)
    return (
      <input
        autoFocus
        type={kind === "number" ? "number" : kind === "email" ? "email" : "text"}
        className={cn("w-full h-full px-2 outline outline-2 -outline-offset-2 outline-primary bg-surface text-[13px]", kind === "number" && "text-right")}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") { setV(str); setEditing(false); }
        }}
      />
    );
  const display = kind === "number" ? valueToText(column, raw) : str;
  return (
    <div className={cn("w-full h-full flex items-center px-2 gap-1 min-w-0", kind === "number" ? "justify-center" : "justify-start", !env.readOnly && "cursor-text hover:outline hover:outline-1 hover:-outline-offset-2 hover:outline-line")} onClick={(e) => { e.stopPropagation(); if (!env.readOnly) setEditing(true); }}>
      {display && kind === "email" && <a href={`mailto:${str}`} onClick={(e) => e.stopPropagation()} className="text-primary shrink-0"><Mail size={13} /></a>}
      {display && kind === "phone" && <a href={`tel:${str}`} onClick={(e) => e.stopPropagation()} className="text-primary shrink-0"><Phone size={13} /></a>}
      {display && kind === "location" && <MapPin size={13} className="text-danger shrink-0" />}
      <span className="truncate text-[13px]">{display}</span>
    </div>
  );
}

function LongTextCell({ item, column, env }: CellProps) {
  const v = (item.vals[column.id] as string | null) ?? "";
  return (
    <PopCell disabled={env.readOnly} width={340} className="justify-start" editor={() => <LongTextEditor value={v} onSave={(nv) => env.setValue(item.id, column.id, nv || null)} />}>
      <span className="truncate px-2 text-[13px] text-left w-full">{v.split("\n")[0]}</span>
    </PopCell>
  );
}

function LongTextEditor({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => () => { if (v !== value) onSave(v); }, [v, value, onSave]);
  return (
    <div className="menu p-2 w-[340px]">
      <textarea autoFocus rows={7} className="input text-[13px]" value={v} onChange={(e) => setV(e.target.value)} placeholder="Write something…" />
      <div className="text-[11px] text-fg-3 mt-1">Saves when you close this box</div>
    </div>
  );
}

// ---- Dropdown / Tags ----
function OptionsCell({ item, column, env, compact }: CellProps) {
  const opts = optionLabels(column, item.vals[column.id]);
  return (
    <PopCell disabled={env.readOnly} width={250} editor={() => <OptionsEditor column={column} env={env} selected={opts.map((o) => o.id)} onChange={(ids) => env.setValue(item.id, column.id, ids)} />}>
      <div className="flex gap-1 px-1.5 overflow-hidden w-full justify-center">
        {opts.slice(0, compact ? 2 : 3).map((o) => (
          <span key={o.id} className="chip shrink-0 max-w-[110px]" style={column.type === "tags" ? { color: o.color ?? "#579bfc", background: "transparent" } : { background: (o.color ?? "#c4c4c4") + "33", color: "var(--text)" }}>
            <span className="truncate">{column.type === "tags" ? "#" : ""}{o.label}</span>
          </span>
        ))}
        {opts.length > (compact ? 2 : 3) && <span className="chip bg-surface-3 text-fg-2">+{opts.length - (compact ? 2 : 3)}</span>}
      </div>
    </PopCell>
  );
}

export function OptionsEditor({ column, env, selected, onChange }: { column: Column; env: CellEnv; selected: string[]; onChange: (ids: string[]) => void }) {
  const [q, setQ] = useState("");
  const options = column.settings.options ?? [];
  const list = options.filter((o) => o.label.toLowerCase().includes(q.toLowerCase()));
  const exact = options.some((o) => o.label.toLowerCase() === q.trim().toLowerCase());
  const create = () => {
    const o = { id: newId("o", 6), label: q.trim(), color: PALETTE[options.length % PALETTE.length] };
    env.updateColumnSettings?.(column.id, { options: [...options, o] });
    onChange([...selected, o.id]);
    setQ("");
  };
  return (
    <div className="menu p-2 w-[250px]">
      <input autoFocus className="input h-8 mb-1" placeholder={env.updateColumnSettings ? "Search or create" : "Search"} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && q.trim() && !exact && env.updateColumnSettings && create()} />
      <div className="max-h-[220px] overflow-y-auto">
        {list.map((o) => (
          <button key={o.id} className="menu-item rounded" onClick={() => onChange(selected.includes(o.id) ? selected.filter((x) => x !== o.id) : [...selected, o.id])}>
            <span className="w-3 h-3 rounded-full" style={{ background: o.color ?? "#c4c4c4" }} />
            <span className="flex-1 truncate">{o.label}</span>
            {selected.includes(o.id) && <Check size={14} className="text-primary" />}
          </button>
        ))}
        {q.trim() && !exact && env.updateColumnSettings && (
          <button className="menu-item rounded text-primary" onClick={create}><Plus size={14} /> Create “{q.trim()}”</button>
        )}
        {!list.length && !q && <div className="text-fg-3 text-xs p-2">No options yet — type to create one.</div>}
      </div>
    </div>
  );
}

// ---- Checkbox ----
function CheckboxCell({ item, column, env }: CellProps) {
  const checked = !!(item.vals[column.id] as { checked?: boolean } | null)?.checked;
  return (
    <div className="w-full h-full flex items-center justify-center">
      <button disabled={env.readOnly} className={cn("w-5 h-5 rounded border-2 flex items-center justify-center transition-colors", checked ? "bg-success border-success text-white" : "border-line hover:border-primary")} onClick={(e) => { e.stopPropagation(); env.setValue(item.id, column.id, checked ? null : { checked: true }); }}>
        {checked && <Check size={14} strokeWidth={3} />}
      </button>
    </div>
  );
}

// ---- Link ----
function LinkCell({ item, column, env }: CellProps) {
  const v = item.vals[column.id] as { url?: string; text?: string } | null;
  return (
    <PopCell disabled={env.readOnly} width={280} editor={(close) => <LinkEditor value={v} onSave={(nv) => { env.setValue(item.id, column.id, nv); close(); }} />}>
      {v?.url ? (
        <a href={/^https?:/.test(v.url) ? v.url : `https://${v.url}`} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline truncate px-2 text-[13px] flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <Link2 size={13} className="shrink-0" />
          <span className="truncate">{v.text || v.url.replace(/^https?:\/\//, "")}</span>
        </a>
      ) : null}
    </PopCell>
  );
}

function LinkEditor({ value, onSave }: { value: { url?: string; text?: string } | null; onSave: (v: { url: string; text?: string } | null) => void }) {
  const [url, setUrl] = useState(value?.url ?? "");
  const [text, setText] = useState(value?.text ?? "");
  return (
    <form className="menu p-3 w-[280px] grid gap-2" onSubmit={(e) => { e.preventDefault(); onSave(url.trim() ? { url: url.trim(), text: text.trim() || undefined } : null); }}>
      <label className="label">Web address<input autoFocus className="input mt-1" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
      <label className="label">Text to display<input className="input mt-1" value={text} onChange={(e) => setText(e.target.value)} /></label>
      <button className="btn-primary btn-sm">Save</button>
    </form>
  );
}

// ---- Rating ----
function RatingCell({ item, column, env }: CellProps) {
  const v = numericValue(column, item.vals[column.id]) ?? 0;
  const [hover, setHover] = useState(0);
  const max = column.settings.max ?? 5;
  return (
    <div className="flex items-center justify-center w-full gap-0.5" onMouseLeave={() => setHover(0)}>
      {Array.from({ length: max }, (_, i) => i + 1).map((n) => (
        <button key={n} disabled={env.readOnly} onMouseEnter={() => setHover(n)} onClick={(e) => { e.stopPropagation(); env.setValue(item.id, column.id, n === v ? null : n); }}>
          <Star size={15} className={(hover || v) >= n ? "fill-[#ffcb00] text-[#ffcb00]" : "text-line"} />
        </button>
      ))}
    </div>
  );
}

// ---- Progress / computed ----
function ProgressCell({ item, column, env }: CellProps) {
  const pct = Math.round((computedValue(column, item, env.columns, env.ctx) as number) ?? 0);
  return (
    <div className="flex items-center gap-2 w-full px-3">
      <div className="flex-1 h-2 rounded-full bg-surface-3 overflow-hidden">
        <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, background: pct === 100 ? "#00c875" : "#579bfc" }} />
      </div>
      <span className="text-xs text-fg-2 w-8 text-right">{pct}%</span>
    </div>
  );
}

function ComputedCell({ item, column, env }: CellProps) {
  const v = computedValue(column, item, env.columns, env.ctx);
  const s = v === null || v === undefined ? "" : typeof v === "number" ? (Math.round(v * 100) / 100).toLocaleString() : typeof v === "boolean" ? (v ? "✓" : "✗") : String(v);
  return <div className={cn("px-2 truncate text-[13px] w-full text-center", s === "#ERROR" && "text-danger")} title={column.type === "formula" ? column.settings.formula : undefined}>{s}</div>;
}

// ---- Files ----
function FilesCell({ item, column, env }: CellProps) {
  const ids = (item.vals[column.id] as { ids?: string[] } | null)?.ids ?? [];
  return (
    <PopCell disabled={false} width={300} editor={() => <FilesEditor item={item} column={column} readOnly={env.readOnly} />}>
      {ids.length ? (
        <span className="flex items-center gap-1 text-fg-2 text-[13px]"><FileText size={14} /> {ids.length}</span>
      ) : (
        <Plus size={14} className="text-fg-3 opacity-0 group-hover/row:opacity-100" />
      )}
    </PopCell>
  );
}

function FilesEditor({ item, column, readOnly }: { item: Item; column: Column; readOnly?: boolean }) {
  const [files, setFiles] = useState<{ id: string; name: string; size: number; mime: string; column_id: string | null }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const load = () => api.get<{ files: { id: string; name: string; size: number; mime: string; column_id: string | null }[] }>(`/items/${item.id}`).then((r) => setFiles(r.files.filter((f) => f.column_id === column.id)));
  useEffect(() => { load(); }, [item.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const upload = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy(true);
    try {
      for (const f of Array.from(list)) {
        const fd = new FormData();
        fd.append("file", f);
        fd.append("itemId", item.id);
        fd.append("columnId", column.id);
        await api.upload("/files", fd);
      }
      await load();
    } catch (e) { toastError(e); } finally { setBusy(false); }
  };
  return (
    <div className="menu p-2 w-[300px]" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); upload(e.dataTransfer.files); }}>
      <div className="max-h-[260px] overflow-y-auto">
        {files?.map((f) => (
          <div key={f.id} className="flex items-center gap-2 p-1.5 rounded hover:bg-hover group">
            {f.mime.startsWith("image/") ? <img src={fileUrl(f.id)} className="w-9 h-9 rounded object-cover" alt="" /> : <FileText size={20} className="text-fg-3 m-2" />}
            <a href={fileUrl(f.id)} target="_blank" rel="noreferrer" className="flex-1 min-w-0">
              <div className="truncate text-[13px]">{f.name}</div>
              <div className="text-[11px] text-fg-3">{fmtBytes(f.size)}</div>
            </a>
            <a className="icon-btn w-7 h-7" href={fileUrl(f.id, true)}><ExternalLink size={13} /></a>
            {!readOnly && <button className="icon-btn w-7 h-7 opacity-0 group-hover:opacity-100" onClick={async () => { await api.del(`/files/${f.id}`); load(); }}><Trash2 size={13} /></button>}
          </div>
        ))}
        {files && !files.length && <div className="text-fg-3 text-xs p-3 text-center">Drop files here</div>}
      </div>
      {!readOnly && (
        <>
          <input ref={input} type="file" multiple hidden onChange={(e) => upload(e.target.files)} />
          <button className="btn-outline btn-sm w-full mt-1" disabled={busy} onClick={() => input.current?.click()}><Upload size={14} /> {busy ? "Uploading…" : "Upload files"}</button>
        </>
      )}
    </div>
  );
}

// ---- Time tracking ----
function TimeCell({ item, column, env }: CellProps) {
  const v = item.vals[column.id] as { running?: boolean; startedAt?: number; total?: number } | null;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!v?.running) return;
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [v?.running]);
  const secs = numericValue(column, v) ?? 0;
  const toggle = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const { stopped } = await api.post<{ stopped?: string }>(`/items/${item.id}/timer/${column.id}`);
      if (stopped) toast(`Stopped your timer on “${stopped}”`);
    } catch (err) { toastError(err); }
  };
  return (
    <div className="flex items-center gap-2 justify-center w-full">
      {!env.readOnly && (
        <button onClick={toggle} className={cn("w-6 h-6 rounded-full flex items-center justify-center text-white", v?.running ? "bg-danger" : "bg-primary")}>
          {v?.running ? <Pause size={12} /> : <Play size={12} className="ml-0.5" />}
        </button>
      )}
      <span className={cn("font-mono text-xs", v?.running ? "text-fg" : "text-fg-2")}>{secs || v?.running ? formatDuration(secs) : ""}</span>
      {!secs && !v?.running && <Clock size={13} className="text-fg-3" />}
    </div>
  );
}

// ---- Connect boards / Dependency ----
function RelationCell({ item, column, env }: CellProps) {
  const ids = (item.vals[column.id] as { ids?: string[] } | null)?.ids ?? [];
  const names = ids.map((id) => env.ctx.related?.[id]?.name ?? "…");
  return (
    <PopCell disabled={env.readOnly} width={300} editor={() => <RelationEditor column={column} env={env} item={item} selected={ids} onChange={(next) => env.setValue(item.id, column.id, next)} />}>
      <div className="flex gap-1 px-1.5 overflow-hidden w-full justify-center">
        {names.slice(0, 2).map((n, i) => (
          <span key={i} className="chip bg-surface-3 max-w-[120px]"><span className="truncate">{n}</span></span>
        ))}
        {names.length > 2 && <span className="chip bg-surface-3">+{names.length - 2}</span>}
      </div>
    </PopCell>
  );
}

function RelationEditor({ column, env, item, selected, onChange }: { column: Column; env: CellEnv; item: Item; selected: string[]; onChange: (ids: string[]) => void }) {
  const [q, setQ] = useState("");
  const [cands, setCands] = useState<{ id: string; name: string; board_id: string }[] | null>(null);
  useEffect(() => {
    env.loadRelationItems?.(column).then(setCands).catch(() => setCands([]));
  }, [column, env]);
  const list = useMemo(() => (cands ?? []).filter((c) => c.id !== item.id && c.name.toLowerCase().includes(q.toLowerCase())).slice(0, 100), [cands, q, item.id]);
  return (
    <div className="menu p-2 w-[300px]">
      {column.type === "board_relation" && !column.settings.boardIds?.length && <div className="text-xs text-warning p-2">Pick which board(s) to connect in the column settings.</div>}
      <input autoFocus className="input h-8 mb-1" placeholder="Search items" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="max-h-[260px] overflow-y-auto">
        {cands === null && <div className="text-fg-3 text-xs p-2">Loading…</div>}
        {list.map((c) => (
          <button key={c.id} className="menu-item rounded" onClick={() => onChange(selected.includes(c.id) ? selected.filter((x) => x !== c.id) : [...selected, c.id])}>
            <span className="flex-1 truncate">{c.name}</span>
            {selected.includes(c.id) && <Check size={14} className="text-primary" />}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---- Color ----
function ColorCell({ item, column, env }: CellProps) {
  const v = item.vals[column.id] as string | null;
  return (
    <PopCell disabled={env.readOnly} editor={(close) => <div className="menu"><ColorGrid value={v ?? undefined} onChange={(c) => { env.setValue(item.id, column.id, c); close(); }} /></div>}>
      {v ? <span className="w-6 h-6 rounded-md" style={{ background: v }} /> : null}
    </PopCell>
  );
}

// ---- Vote ----
function VoteCell({ item, column, env }: CellProps) {
  const ids = (item.vals[column.id] as { ids?: string[] } | null)?.ids ?? [];
  const mine = !!env.meId && ids.includes(env.meId);
  return (
    <div className="flex justify-center w-full">
      <button disabled={env.readOnly} className={cn("chip border", mine ? "bg-primary-soft border-primary text-primary" : "border-line text-fg-2")} onClick={(e) => { e.stopPropagation(); api.post(`/items/${item.id}/vote/${column.id}`).catch(toastError); }} title={ids.map((i) => env.users[i]?.name).join(", ")}>
        <ThumbsUp size={12} /> {ids.length}
      </button>
    </div>
  );
}

export { ChevronDown };
