// Timesheets: a week of tracked time, by person, item or board, with an export.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { addDays, addMonths, format, startOfMonth, startOfWeek } from "date-fns";
import { ChevronLeft, ChevronRight, Download, Timer } from "lucide-react";
import type { TimeEntry } from "../../shared/types";
import { EntryForm, EntryRow, useNow } from "../components/TimeEntries";
import { Avatar, EmptyState, PageLoader } from "../components/ui";
import { api } from "../lib/api";
import { useApp } from "../lib/app";
import { useOnResume } from "../lib/pwa";
import { entrySeconds, fmtHours } from "../lib/time";
import { cn, fmtRange, toISO } from "../lib/util";

type By = "person" | "item" | "board";
interface Report { entries: TimeEntry[]; truncated: boolean; trackedBoards: string[] }

const csvCell = (s: string | number) => {
  let t = String(s);
  if (/^[=+\-@\t\r]/.test(t) && !/^-?\d+(\.\d+)?$/.test(t)) t = `'${t}`; // a spreadsheet would run it as a formula
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

export default function TimesheetsPage() {
  const { workspace, me, members, tree, guest, userById } = useApp();
  const nav = useNavigate();
  const [period, setPeriod] = useState<"week" | "month">("week");
  const [cursor, setCursor] = useState(() => new Date());
  const [by, setBy] = useState<By>("person");
  const [person, setPerson] = useState("");
  const [board, setBoard] = useState("");
  const [data, setData] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<TimeEntry | null>(null);
  const from = period === "week" ? startOfWeek(cursor, { weekStartsOn: 1 }) : startOfMonth(cursor);
  const to = period === "week" ? addDays(from, 7) : addMonths(from, 1);
  const wsId = workspace?.id;

  const load = useCallback(async () => {
    if (!wsId) return;
    const q = new URLSearchParams({ workspace: wsId, from: String(from.getTime()), to: String(to.getTime()), ...(person ? { user: person } : {}), ...(board ? { board } : {}) });
    try {
      setData(await api.get<Report>(`/time?${q}`));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wsId, from.getTime(), to.getTime(), person, board]);
  useEffect(() => { load(); }, [load]);
  useOnResume(load);

  const now = useNow(!!data?.entries.some((e) => e.seconds === null));
  // a week shows its days; a month shows its weeks, so the columns still fit
  const cols = useMemo(() => {
    const out: { from: Date; to: Date; top: string; bottom: string }[] = [];
    for (let d = from; d < to; ) {
      const end = period === "week" ? addDays(d, 1) : new Date(Math.min(addDays(startOfWeek(d, { weekStartsOn: 1 }), 7).getTime(), to.getTime()));
      out.push({ from: d, to: end, top: period === "week" ? format(d, "EEE") : "Week", bottom: period === "week" ? format(d, "d MMM") : fmtRange(toISO(d), toISO(addDays(end, -1))) });
      d = end;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from.getTime(), period]);

  const { rows, totals, total } = useMemo(() => {
    const map = new Map<string, { key: string; name: string; sub?: string; userId?: string | null; boardId?: string; itemId?: string; cells: number[]; total: number }>();
    const totals = cols.map(() => 0);
    let total = 0;
    for (const e of data?.entries ?? []) {
      const i = cols.findIndex((c) => e.started_at >= c.from.getTime() && e.started_at < c.to.getTime());
      if (i < 0) continue;
      const key = by === "person" ? e.user_id ?? "none" : by === "item" ? e.item_id : e.board_id;
      let r = map.get(key);
      if (!r) {
        r = by === "person" ? { key, name: e.user_name ?? "Not recorded", userId: e.user_id, cells: cols.map(() => 0), total: 0 }
          : by === "item" ? { key, name: e.item_name, sub: e.board_name, boardId: e.board_id, itemId: e.item_id, cells: cols.map(() => 0), total: 0 }
          : { key, name: e.board_name, boardId: e.board_id, cells: cols.map(() => 0), total: 0 };
        map.set(key, r);
      }
      const s = entrySeconds(e, now);
      r.cells[i] += s; r.total += s; totals[i] += s; total += s;
    }
    return { rows: [...map.values()].sort((a, b) => b.total - a.total), totals, total };
  }, [data, cols, by, now]);

  if (error && !data) return <EmptyState icon="⚠️" title="Couldn't load timesheets">{error}</EmptyState>;
  if (!data || !workspace || !tree) return <PageLoader />;

  const boards = tree.boards.filter((b) => data.trackedBoards.includes(b.id) || b.id === board);
  const move = (n: number) => setCursor(period === "week" ? addDays(cursor, 7 * n) : addMonths(startOfMonth(cursor), n));
  const isNow = new Date() >= from && new Date() < to;
  const today = new Date();

  const exportCsv = () => {
    const lines = [["Date", "Start", "Person", "Board", "Item", "Hours", "Note"], ...[...data.entries].reverse().map((e) => {
      const d = new Date(e.started_at);
      return [toISO(d), format(d, "HH:mm"), e.user_name ?? "", e.board_name, e.item_name, (entrySeconds(e) / 3600).toFixed(2), e.note ?? ""];
    })];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\uFEFF" + lines.map((l) => l.map(csvCell).join(",")).join("\r\n")], { type: "text/csv" }));
    a.download = `Timesheet ${toISO(from)} to ${toISO(addDays(to, -1))}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };

  return (
    <div className="w-full max-w-[1200px] mx-auto px-4 sm:px-8 py-6 sm:py-8">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-3 mb-5">
        <h1 className="text-2xl font-semibold flex-1 min-w-[160px]">Timesheets</h1>
        <button className="btn-outline" onClick={exportCsv} disabled={!data.entries.length}><Download size={14} /> Export CSV</button>
      </div>
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <div className="flex items-center rounded-lg border border-line bg-surface-2/60">
          <button className="icon-btn" onClick={() => move(-1)} aria-label={`Previous ${period}`}><ChevronLeft size={16} /></button>
          <span className="text-sm font-medium px-1 min-w-[112px] text-center tabular-nums">{period === "week" ? fmtRange(toISO(from), toISO(addDays(to, -1))) : format(from, "MMMM yyyy")}</span>
          <button className="icon-btn" onClick={() => move(1)} aria-label={`Next ${period}`}><ChevronRight size={16} /></button>
        </div>
        {!isNow && <button className="btn-ghost" onClick={() => setCursor(new Date())}>This {period}</button>}
        <select className="input w-auto h-8" aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value as "week" | "month")}><option value="week">Week</option><option value="month">Month</option></select>
        <select className="input w-auto h-8" aria-label="Rows" value={by} onChange={(e) => setBy(e.target.value as By)}><option value="person">By person</option><option value="item">By item</option><option value="board">By board</option></select>
        <select className="input w-auto h-8 max-w-[170px]" aria-label="Person" value={person} onChange={(e) => setPerson(e.target.value)}>
          <option value="">Everyone</option>
          {me && <option value={me.id}>Just me</option>}
          {members.filter((m) => m.id !== me?.id).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        {(boards.length > 1 || board) && <select className="input w-auto h-8 max-w-[190px]" aria-label="Board" value={board} onChange={(e) => setBoard(e.target.value)}><option value="">All boards</option>{boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}
      </div>

      {!rows.length ? (
        <section className="panel">
          {data.trackedBoards.length || guest
            ? <EmptyState icon={<Timer size={30} />} title="No time in this period">{data.trackedBoards.length ? "Start a timer on an item, or open the item's Time tab to log time." : "Boards shared with you don't track time."}</EmptyState>
            : <EmptyState icon={<Timer size={30} />} title="No board tracks time yet">Add a Time tracking column to a board, then start a timer on an item or log time in its Time tab.</EmptyState>}
        </section>
      ) : (
        <>
          <section className="rounded-2xl border border-line-soft shadow-card bg-surface overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead>
                <tr className="text-xs text-fg-3 border-b border-line-soft">
                  <th className="text-left font-medium px-4 py-2.5 sticky left-0 bg-surface z-10 min-w-[150px]">{by === "person" ? "Person" : by === "item" ? "Item" : "Board"}</th>
                  {cols.map((c) => <th key={c.from.getTime()} className={cn("font-medium px-2 py-2.5 text-right whitespace-nowrap", today >= c.from && today < c.to && "text-accent")}>{c.top}<div className="font-normal text-[11px]">{c.bottom}</div></th>)}
                  <th className="font-medium px-4 py-2.5 text-right sticky right-0 bg-surface">Total</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className="border-b border-line-soft">
                    <td className="px-4 py-2.5 sticky left-0 bg-surface z-10 max-w-[170px] sm:max-w-[280px]">
                      {by === "person"
                        ? <span className="flex items-center gap-2 min-w-0"><Avatar user={userById(r.userId) ?? { name: r.name }} size={24} /><span className="truncate">{r.name}</span></span>
                        : <button className="text-left hover:text-primary block max-w-full" onClick={() => nav(`/boards/${r.boardId}${r.itemId ? `?item=${r.itemId}` : ""}`)}><span className="block truncate">{r.name}</span>{r.sub && <span className="block truncate text-xs text-fg-3">{r.sub}</span>}</button>}
                    </td>
                    {r.cells.map((s, i) => <td key={i} className={cn("px-2 py-2.5 text-right whitespace-nowrap", !s && "text-fg-3")}>{s ? fmtHours(s) : "–"}</td>)}
                    <td className="px-4 py-2.5 text-right font-semibold whitespace-nowrap sticky right-0 bg-surface">{fmtHours(r.total)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-semibold">
                  <td className="px-4 py-2.5 sticky left-0 bg-surface z-10">Total</td>
                  {totals.map((s, i) => <td key={i} className="px-2 py-2.5 text-right whitespace-nowrap">{s ? fmtHours(s) : "–"}</td>)}
                  <td className="px-4 py-2.5 text-right whitespace-nowrap sticky right-0 bg-surface">{fmtHours(total)}</td>
                </tr>
              </tfoot>
            </table>
          </section>
          {data.truncated && <p className="text-sm text-warning mt-3">Only the latest 10,000 entries are counted here. Pick one board or person to see the rest.</p>}
          <section className="panel mt-5">
            <div className="panel-head"><h3 className="panel-title">Entries</h3><span className="text-xs text-fg-3">{data.entries.length > 200 ? `Latest 200 of ${data.entries.length}. The export has them all` : data.entries.length}</span></div>
            <ul>
              {data.entries.slice(0, 200).map((e) => (
                <EntryRow key={e.id} e={e} now={now} showItem canEdit={e.user_id === me?.id} onOpen={() => nav(`/boards/${e.board_id}?item=${e.item_id}`)} onEdit={() => setEditing(e)} onChanged={load} />
              ))}
            </ul>
          </section>
        </>
      )}
      {editing && <EntryForm entry={editing} itemId={editing.item_id} onClose={() => setEditing(null)} onSaved={load} />}
    </div>
  );
}
