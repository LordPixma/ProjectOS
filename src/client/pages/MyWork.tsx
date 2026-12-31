// My Work: every item assigned to me across boards, bucketed by due date.
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { CalendarPlus, CheckCircle2, Search, ChevronDown, ChevronRight } from "lucide-react";
import type { Column, Item } from "../../shared/types";
import { api } from "../lib/api";
import { submit } from "../lib/offline";
import { useOnResume } from "../lib/pwa";
import { toastError } from "../lib/toast";
import { fmtDate, todayISO, toISO, useLocal, cn } from "../lib/util";
import { Spinner, EmptyState, Switch } from "../components/ui";
import { statusLabel } from "../../shared/columns";
import { dueOf, isDone } from "./Home";

interface Data { items: (Item & { board_name?: string; group_name?: string })[]; columns: Column[]; boards: { id: string; name: string }[] }

const BUCKETS = [
  { id: "overdue", label: "Past dates", color: "var(--danger)" },
  { id: "today", label: "Today", color: "var(--success)" },
  { id: "week", label: "This week", color: "var(--primary)" },
  { id: "next", label: "Next week", color: "#a25ddc" },
  { id: "later", label: "Later", color: "#579bfc" },
  { id: "none", label: "Without a date", color: "var(--fg-3)" },
  { id: "done", label: "Done", color: "#00c875" },
] as const;

export default function MyWork() {
  const nav = useNavigate();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [showDone, setShowDone] = useLocal("dw:mywork:done", false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set(["done"]));
  const load = () => api.get<Data>("/my-work").then(setData).catch((e: Error) => (data ? toastError(e) : setError(e.message)));
  useEffect(() => void load(), []);
  useOnResume(load);

  const buckets = useMemo(() => {
    const out = new Map<string, Data["items"]>();
    if (!data) return out;
    const today = todayISO();
    const d = new Date();
    const endOfWeek = toISO(new Date(d.getFullYear(), d.getMonth(), d.getDate() + (7 - d.getDay())));
    const endOfNext = toISO(new Date(d.getFullYear(), d.getMonth(), d.getDate() + (14 - d.getDay())));
    for (const it of data.items) {
      if (q && !it.name.toLowerCase().includes(q.toLowerCase())) continue;
      if (it.parent_id && !data.items.some((x) => x.id === it.parent_id)) {
        /* subitems assigned directly still show */
      }
      let b: string;
      if (isDone(it, data.columns)) b = "done";
      else {
        const due = dueOf(it, data.columns);
        b = !due ? "none" : due < today ? "overdue" : due === today ? "today" : due <= endOfWeek ? "week" : due <= endOfNext ? "next" : "later";
      }
      out.set(b, [...(out.get(b) ?? []), it]);
    }
    for (const [k, list] of out) out.set(k, list.sort((a, b) => (dueOf(a, data.columns) ?? "9999").localeCompare(dueOf(b, data.columns) ?? "9999")));
    return out;
  }, [data, q]);

  const toggleDone = async (it: Item) => {
    const st = data?.columns.find((c) => c.board_id === it.board_id && c.type === "status");
    if (!st) return;
    const done = isDone(it, data!.columns);
    const target = done ? st.settings.labels?.find((l) => !l.done && l.label) : st.settings.labels?.find((l) => l.done);
    if (!target) return;
    setData((d) => d && { ...d, items: d.items.map((x) => (x.id === it.id ? { ...x, vals: { ...x.vals, [st.id]: { label: target.id } } } : x)) });
    const value = { label: target.id };
    await submit({ kind: "value", method: "PUT", path: `/items/${it.id}/values/${st.id}`, body: { value }, guard: { base: it.vals[st.id] ?? null }, key: `value:${it.id}:${st.id}`, target: it.id, name: it.name, column: st }).catch((e) => { toastError(e); load(); });
  };

  if (!data && error) return <EmptyState title={navigator.onLine ? "This page couldn't open" : "You're offline"} action={<button className="btn-primary" onClick={load}>Try again</button>}>{error}</EmptyState>;
  if (!data) return <div className="h-full flex items-center justify-center"><Spinner size={28} /></div>;
  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-[1100px] mx-auto px-8 py-8">
        <div className="flex items-center gap-4 mb-6 flex-wrap">
          <h1 className="text-2xl font-semibold flex-1">My work</h1>
          <div className="relative">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-3" />
            <input className="input pl-9 w-[240px]" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Switch checked={showDone} onChange={setShowDone} label="Show done" />
          <Link to="/account?tab=calendar" className="btn-outline btn-sm"><CalendarPlus size={14} /> Add to calendar</Link>
        </div>
        {data.items.length === 0 ? (
          <EmptyState icon={<CheckCircle2 size={40} />} title="Nothing assigned to you">
            Items appear here when you're assigned in a People column on any board.
          </EmptyState>
        ) : (
          BUCKETS.filter((b) => (b.id !== "done" || showDone) && buckets.get(b.id)?.length).map((b) => {
            const list = buckets.get(b.id)!;
            const isCol = collapsed.has(b.id) && !(b.id === "done" && showDone && collapsed.size === 0);
            return (
              <div key={b.id} className="mb-6">
                <button className="flex items-center gap-2 mb-2 font-semibold" style={{ color: b.color }} onClick={() => setCollapsed((s) => { const n = new Set(s); if (n.has(b.id)) n.delete(b.id); else n.add(b.id); return n; })}>
                  {isCol ? <ChevronRight size={16} /> : <ChevronDown size={16} />} {b.label} <span className="text-fg-3 font-normal text-sm">{list.length}</span>
                </button>
                {!isCol && (
                  <div className="card overflow-hidden">
                    <div className="grid grid-cols-[32px_1fr_200px_140px_110px] text-xs text-fg-3 border-b border-line-soft px-2 h-8 items-center">
                      <span /> <span>Item</span> <span>Board</span> <span className="text-center">Status</span> <span className="text-center">Date</span>
                    </div>
                    {list.map((it) => {
                      const st = data.columns.find((c) => c.board_id === it.board_id && c.type === "status");
                      const lab = st ? statusLabel(st, it.vals[st.id]) : null;
                      const due = dueOf(it, data.columns);
                      const done = b.id === "done";
                      return (
                        <div key={it.id} className="grid grid-cols-[32px_1fr_200px_140px_110px] items-center px-2 h-11 border-b border-line-soft last:border-0 hover:bg-surface-2 group">
                          <button className={cn("w-5 h-5 rounded-full border-2 flex items-center justify-center", done ? "bg-success border-success text-white" : "border-line hover:border-success")} title={done ? "Mark not done" : "Mark done"} onClick={() => toggleDone(it)}>
                            {done && <CheckCircle2 size={14} />}
                          </button>
                          <button className={cn("text-left text-sm truncate hover:text-primary", done && "line-through text-fg-3")} onClick={() => nav(`/boards/${it.board_id}?item=${it.id}`)}>{it.name}</button>
                          <div className="text-xs text-fg-2 truncate">{it.board_name ?? data.boards.find((x) => x.id === it.board_id)?.name}{it.group_name ? <span className="text-fg-3"> / {it.group_name}</span> : null}</div>
                          <div className="px-2">{lab ? <div className="h-7 rounded text-white text-xs flex items-center justify-center truncate px-1" style={{ background: lab.color }}>{lab.label}</div> : <div className="h-7 rounded bg-surface-3" />}</div>
                          <div className={cn("text-center text-sm", due && due < todayISO() && !done ? "text-danger" : "text-fg-2")}>{due ? fmtDate(due) : "–"}</div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
