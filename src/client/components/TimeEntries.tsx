// Time entries: the list on an item, and the form for logging or correcting time by hand.
import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import type { Item, TimeEntry } from "../../shared/types";
import { api } from "../lib/api";
import { useApp } from "../lib/app";
import { useBoardCtx } from "../lib/board";
import { entrySeconds, fmtHours, parseHours } from "../lib/time";
import { toastError } from "../lib/toast";
import { fmtDate, toISO, todayISO } from "../lib/util";
import { Avatar, Modal, Spinner, confirmDialog } from "./ui";

const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

export function EntryForm({ entry, itemId, columns = [], people = [], onClose, onSaved }: { entry?: TimeEntry; itemId: string; columns?: { id: string; title: string }[]; people?: { id: string; name: string }[]; onClose: () => void; onSaved: () => void }) {
  const { me } = useApp();
  const start = entry ? new Date(entry.started_at) : null;
  const shown = !entry?.seconds ? "" : entry.seconds < 60 ? "1m" : fmtHours(entry.seconds);
  const [hours, setHours] = useState(shown);
  const [date, setDate] = useState(start ? toISO(start) : todayISO());
  const [time, setTime] = useState(start ? hhmm(start) : "09:00");
  const [note, setNote] = useState(entry?.note ?? "");
  const [columnId, setColumnId] = useState(columns[0]?.id);
  const [userId, setUserId] = useState(me?.id);
  const [busy, setBusy] = useState(false);
  const running = !!entry && entry.seconds === null;
  const seconds = parseHours(hours);
  // an untouched duration keeps its exact seconds
  const exact = entry && hours === shown ? entry.seconds! : seconds;
  const ok = running || (!!exact && (exact === entry?.seconds || exact >= 60) && exact <= 86400 && !!date && !!time);
  const save = async () => {
    setBusy(true);
    const when = { startedAt: new Date(`${date}T${time}`).getTime(), ...(entry && exact === entry.seconds ? {} : { seconds: exact }) };
    try {
      if (entry) await api.patch(`/time/${entry.id}`, { ...(running ? {} : when), note });
      else await api.post(`/items/${itemId}/time`, { ...when, note, columnId, userId });
      onSaved();
      onClose();
    } catch (e) {
      toastError(e);
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={entry ? "Edit time" : "Log time"} width={420} footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" type="submit" form="time-form" disabled={!ok || busy}>Save</button></>}>
      <form id="time-form" className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (ok && !busy) save(); }}>
        {!running && (
          <>
            <label><span className="label">Time spent</span>
              <input className="input" autoFocus value={hours} onChange={(e) => setHours(e.target.value)} placeholder="1h 30m" aria-invalid={!!hours && !ok} />
              {hours && !ok && <span className="text-xs text-danger">Use hours and minutes, such as 1h 30m, 1:30 or 1.5, up to 24 hours.</span>}
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label><span className="label">Date</span><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
              <label><span className="label">Started at</span><input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} /></label>
            </div>
          </>
        )}
        {columns.length > 1 && !entry && <label><span className="label">Column</span><select className="input" value={columnId} onChange={(e) => setColumnId(e.target.value)}>{columns.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select></label>}
        {people.length > 1 && !entry && <label><span className="label">Person</span><select className="input" value={userId} onChange={(e) => setUserId(e.target.value)}>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
        <label><span className="label">Note</span><input className="input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="What was done" /></label>
      </form>
    </Modal>
  );
}

export function EntryRow({ e, now, canEdit, onEdit, onChanged, showItem, onOpen }: { e: TimeEntry; now: number; canEdit: boolean; onEdit: () => void; onChanged: () => void; showItem?: boolean; onOpen?: () => void }) {
  const { userById } = useApp();
  const u = userById(e.user_id) ?? { name: e.user_name ?? "Not recorded" };
  const d = new Date(e.started_at);
  const remove = async () => {
    if (!(await confirmDialog(`Delete this ${fmtHours(entrySeconds(e))} entry?`, { danger: true, ok: "Delete" }))) return;
    await api.del(`/time/${e.id}`).then(onChanged, toastError);
  };
  return (
    <li className="group flex items-center gap-3 py-2.5 border-b border-line-soft last:border-0">
      <Avatar user={u} size={26} />
      <div className="flex-1 min-w-0">
        {showItem ? <button className="text-sm font-medium truncate block max-w-full hover:text-primary text-left" onClick={onOpen}>{e.item_name}</button> : <div className="text-sm font-medium truncate">{u.name}</div>}
        <div className="text-xs text-fg-3 truncate">{[showItem && u.name, showItem && e.board_name, `${fmtDate(toISO(d))}, ${hhmm(d)}`, e.note].filter(Boolean).join(" · ")}</div>
      </div>
      <span className={`text-sm tabular-nums ${e.seconds === null ? "text-success" : ""}`}>{e.seconds === null ? `Running · ${fmtHours(entrySeconds(e, now))}` : fmtHours(e.seconds)}</span>
      {canEdit && (
        <span className="flex -mr-1">
          <button className="icon-btn w-7 h-7" onClick={onEdit} aria-label="Edit time entry"><Pencil size={13} /></button>
          <button className="icon-btn w-7 h-7" onClick={remove} aria-label="Delete time entry"><Trash2 size={13} /></button>
        </span>
      )}
    </li>
  );
}

/** Re-renders each half minute while something is running. */
export function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

export function ItemTime({ item }: { item: Item }) {
  const { derived, bundle, readOnly } = useBoardCtx();
  const { me } = useApp();
  const [rows, setRows] = useState<TimeEntry[] | null>(null);
  const [form, setForm] = useState<{ entry?: TimeEntry } | null>(null);
  const load = useCallback(() => api.get<TimeEntry[]>(`/items/${item.id}/time`).then(setRows).catch(toastError), [item.id]);
  useEffect(() => { load(); }, [load, item.updated_at]);
  const now = useNow(!!rows?.some((e) => e.seconds === null));
  if (!rows) return <div className="p-10 flex justify-center"><Spinner /></div>;
  const owner = bundle.board.my_role === "owner";
  const people = owner ? [...Object.values(derived.users)].filter((u) => bundle.members?.some((m) => m.id === u.id)) : [];
  return (
    <div className="p-6">
      <div className="flex items-center justify-between mb-2">
        <div className="text-sm text-fg-2">Total <b className="text-fg text-base ml-1 tabular-nums">{fmtHours(rows.reduce((n, e) => n + entrySeconds(e, now), 0))}</b></div>
        {!readOnly && <button className="btn-outline" onClick={() => setForm({})}><Plus size={14} /> Log time</button>}
      </div>
      {!rows.length ? (
        <div className="text-center text-sm text-fg-3 py-8">No time on this item yet. Start its timer, or log time you've already spent.</div>
      ) : (
        <ul>{rows.map((e) => <EntryRow key={e.id} e={e} now={now} canEdit={!readOnly && (owner || e.user_id === me?.id)} onEdit={() => setForm({ entry: e })} onChanged={load} />)}</ul>
      )}
      {form && <EntryForm entry={form.entry} itemId={item.id} columns={derived.columns.filter((c) => c.type === "time_tracking")} people={people} onClose={() => setForm(null)} onSaved={load} />}
    </div>
  );
}
