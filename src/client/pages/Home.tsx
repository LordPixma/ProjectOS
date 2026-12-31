// Workspace dashboard: portfolio KPIs, roadmap, burn-up forecast, delivery matrix and
// Copilot insights, all computed from the boards you can see (GET /api/portfolio).
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  ArrowRight, Sparkles, Send, AlertTriangle, Lightbulb, CalendarClock, UserX, LayoutGrid, GanttChart, Users, Activity, Plus,
} from "lucide-react";
import { addDays, differenceInCalendarDays, format, parseISO, startOfMonth, startOfYear, addMonths } from "date-fns";
import type { Column, Item } from "../../shared/types";
import { useApp } from "../lib/app";
import { GuestHome } from "./GuestHome";
import { api } from "../lib/api";
import { useOnResume } from "../lib/pwa";
import { toastError } from "../lib/toast";
import { cn, timeAgo } from "../lib/util";
import { Avatar, AvatarStack, Markdown, Spinner } from "../components/ui";
import { statusLabel } from "../../shared/columns";

/* ---------------------------------------------------------------- shared helpers (also used by My work) */

export function dueOf(item: Item, columns: Column[]): string | null {
  const cols = columns.filter((c) => c.board_id === item.board_id);
  for (const c of cols) if (c.type === "date") { const v = item.vals[c.id] as { date?: string } | null; if (v?.date) return v.date; }
  for (const c of cols) if (c.type === "timeline") { const v = item.vals[c.id] as { to?: string } | null; if (v?.to) return v.to; }
  return null;
}
export function isDone(item: Item, columns: Column[]) {
  return columns.filter((c) => c.board_id === item.board_id && c.type === "status").some((c) => statusLabel(c, item.vals[c.id])?.done);
}

/* ---------------------------------------------------------------- data */

type Health = "critical" | "at_risk" | "on_track" | "complete" | "empty";
interface BoardRollup {
  id: string; name: string; icon: string | null; folder: string | null; itemNoun: string; updatedAt: number;
  total: number; done: number; open: number; stuck: number; overdue: number; dueSoon: number; unassigned: number;
  start: string | null; end: string | null; nextMilestone: { itemId: string; name: string; date: string } | null; people: string[]; health: Health;
}
interface PortfolioData {
  today: string;
  boards: BoardRollup[];
  people: { userId: string; open: number; overdue: number }[];
  weekly: { week: string; created: number; done: number }[];
  totals: { items: number; done: number; open: number; stuck: number; overdue: number; dueSoon: number; assignedOpen: number; ownedOpen: number };
}
interface Recent {
  activity: { id: string; board_id: string; item_id: string | null; item_name: string | null; board_name: string; user_name: string | null; user_color: string | null; action: string; created_at: number }[];
}

const HEALTH: Record<Health, { label: string; color: string }> = {
  critical: { label: "Critical", color: "var(--danger)" },
  at_risk: { label: "At risk", color: "var(--warning)" },
  on_track: { label: "On track", color: "var(--success)" },
  complete: { label: "Complete", color: "var(--accent)" },
  empty: { label: "No items", color: "var(--text-3)" },
};

const pct = (n: number, d: number) => (d ? (n / d) * 100 : 0);
const fmtPct = (n: number) => `${n >= 99.95 || n === 0 ? n.toFixed(0) : n.toFixed(1)}%`;

/** Health = share of open items that are neither overdue nor stuck. */
function healthScore(t: PortfolioData["totals"]) {
  if (!t.open) return t.items ? 100 : 0;
  return pct(t.open - Math.min(t.open, t.overdue + t.stuck), t.open);
}

/** Cumulative scope/done per week, plus a forecast at the recent pace. */
function burnup(p: PortfolioData) {
  const w = p.weekly;
  let scope = p.totals.items;
  let done = p.totals.done;
  const pts: { week: string; scope: number; done: number }[] = [];
  for (let i = w.length - 1; i >= 0; i--) {
    pts.unshift({ week: w[i].week, scope, done });
    scope -= w[i].created;
    done -= w[i].done;
  }
  const recent = w.slice(-4);
  const pace = recent.reduce((s, x) => s + x.done, 0) / Math.max(1, recent.length);
  const last = pts[pts.length - 1];
  const forecast: { week: string; done: number }[] = [];
  let eta: string | null = null;
  if (last && pace > 0 && last.done < last.scope) {
    let d = last.done;
    let wk = parseISO(last.week);
    for (let i = 0; i < 12 && d < last.scope; i++) {
      d = Math.min(last.scope, d + pace);
      wk = addDays(wk, 7);
      forecast.push({ week: format(wk, "yyyy-MM-dd"), done: d });
    }
    if (d >= last.scope) eta = format(addDays(wk, 6), "MMM d");
  }
  return { pts, forecast, eta, pace, complete: !!last && last.scope > 0 && last.done >= last.scope };
}

/* ---------------------------------------------------------------- page */

type Tab = "overview" | "roadmap" | "workload" | "activity";

export default function Home() {
  const { guest } = useApp();
  return guest ? <GuestHome /> : <Portfolio />;
}

function Portfolio() {
  const { workspace, tree } = useApp();
  const [params, setParams] = useSearchParams();
  const [pf, setPf] = useState<PortfolioData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recent, setRecent] = useState<Recent | null>(null);
  const tab = (params.get("tab") as Tab) || "overview";
  const setTab = (t: Tab) => setParams(t === "overview" ? {} : { tab: t }, { replace: true });

  const load = () => {
    if (!workspace) return;
    api.get<PortfolioData>(`/portfolio?workspace=${workspace.id}`).then(setPf).catch((e: Error) => (pf ? toastError(e) : setError(e.message)));
    api.get<Recent>("/recent").then(setRecent).catch(() => setRecent((r) => r ?? { activity: [] }));
  };
  useEffect(() => {
    setPf(null);
    load();
  }, [workspace?.id, tree?.boards.length]);
  useOnResume(load);

  const t = pf?.totals;
  const active = pf?.boards.filter((b) => b.health !== "complete" && b.health !== "empty").length ?? 0;
  const score = t ? healthScore(t) : 0;

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-[1480px] mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
        <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-4 mb-6">
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-[30px] font-semibold tracking-tight leading-tight">{workspace?.name ?? "Workspace"} portfolio</h1>
            <div className="text-[13px] text-fg-3 mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>{format(new Date(), "EEEE, MMM d")}</span>
              <Dot /> <span>{active} active {active === 1 ? "board" : "boards"}</span>
              {t && <><Dot /> <span>{t.open} open {t.open === 1 ? "item" : "items"}</span></>}
              {t && t.items > 0 && <><Dot /> <span>Health {fmtPct(score)}</span></>}
            </div>
          </div>
          <div className="seg self-start xl:self-auto max-w-full overflow-x-auto">
            <TabBtn active={tab === "overview"} onClick={() => setTab("overview")} icon={<LayoutGrid size={14} />}>Overview</TabBtn>
            <TabBtn active={tab === "roadmap"} onClick={() => setTab("roadmap")} icon={<GanttChart size={14} />}>Roadmap</TabBtn>
            <TabBtn active={tab === "workload"} onClick={() => setTab("workload")} icon={<Users size={14} />}>Workload</TabBtn>
            <TabBtn active={tab === "activity"} onClick={() => setTab("activity")} icon={<Activity size={14} />}>Activity</TabBtn>
          </div>
        </div>

        {!pf && error ? (
          <div className="py-24 text-center text-sm text-fg-2">{error}<div className="mt-4"><button className="btn-outline" onClick={load}>Try again</button></div></div>
        ) : !pf ? (
          <div className="py-24 flex justify-center"><Spinner /></div>
        ) : !pf.boards.length ? (
          <EmptyState />
        ) : tab === "roadmap" ? (
          <Roadmap pf={pf} />
        ) : tab === "workload" ? (
          <Workload pf={pf} />
        ) : tab === "activity" ? (
          <ActivityFeed recent={recent} />
        ) : (
          <div className="grid gap-4 sm:gap-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 sm:gap-5">
              <HealthCard pf={pf} score={score} />
              <ThroughputCard pf={pf} />
              <OwnershipCard pf={pf} />
              <RiskCard pf={pf} />
            </div>
            <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] gap-4 sm:gap-5">
              <Roadmap pf={pf} limit={6} />
              <BurnupCard pf={pf} />
            </div>
            <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] gap-4 sm:gap-5">
              <DeliveryMatrix pf={pf} />
              <Insights pf={pf} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const Dot = () => <span className="w-1 h-1 rounded-full bg-fg-3/60" />;

function TabBtn({ active, onClick, icon, children }: { active: boolean; onClick: () => void; icon: React.ReactNode; children: React.ReactNode }) {
  return <button className="seg-item" data-active={active} onClick={onClick}><span className="hidden sm:inline-flex">{icon}</span>{children}</button>;
}

function EmptyState() {
  return (
    <div className="panel text-center py-16">
      <div className="w-14 h-14 mx-auto rounded-2xl flex items-center justify-center text-white shadow-glow" style={{ background: "var(--grad)" }}><Sparkles size={24} /></div>
      <h2 className="text-lg font-semibold mt-4">Your portfolio is empty</h2>
      <p className="text-fg-2 text-sm mt-1 max-w-md mx-auto">Create a board from a template, or describe your project and let AI build it. Health, roadmap and forecasts appear here as soon as there's work to track.</p>
      <div className="flex justify-center gap-2 mt-5 flex-wrap">
        <button className="btn-outline" onClick={() => window.dispatchEvent(new CustomEvent("dw:create-board", { detail: { ai: true } }))}><Sparkles size={15} className="text-brand" /> Build with AI</button>
        <button className="btn-primary" onClick={() => window.dispatchEvent(new CustomEvent("dw:create-board", { detail: {} }))}><Plus size={15} /> New board</button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- KPI cards */

function Kpi({ title, to, children }: { title: string; to?: string; children: React.ReactNode }) {
  return (
    <div className="panel !p-5 flex flex-col min-h-[132px]">
      <div className="flex items-center justify-between mb-3">
        <h3 className="panel-title">{title}</h3>
        {to && <Link to={to} className="text-fg-3 hover:text-accent transition-colors" aria-label={`Open ${title}`}><ArrowRight size={16} /></Link>}
      </div>
      {children}
    </div>
  );
}

function HealthCard({ pf, score }: { pf: PortfolioData; score: number }) {
  const risk = pf.totals.overdue + pf.totals.stuck;
  return (
    <Kpi title="Portfolio health" to="/?tab=roadmap">
      <div className="flex items-center gap-4">
        <Ring value={score} />
        <div className="min-w-0">
          <div className="text-[32px] font-semibold tracking-tight leading-none">{fmtPct(score)}</div>
          <div className="text-xs text-fg-3 mt-1.5">
            {pf.totals.open ? <>{risk ? <span className="text-warning">{risk} at risk</span> : <span className="text-success">All on track</span>} · of {pf.totals.open} open</> : "Nothing open"}
          </div>
        </div>
      </div>
    </Kpi>
  );
}

function ThroughputCard({ pf }: { pf: PortfolioData }) {
  const series = pf.weekly.map((w) => w.done);
  const thisWeek = series[series.length - 1] ?? 0;
  return (
    <Kpi title="Throughput" to="/my-work">
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="leading-none whitespace-nowrap"><span className="text-[32px] font-semibold tracking-tight">{pf.totals.done}</span><span className="text-fg-3 text-base"> / {pf.totals.items}</span></div>
          <div className="text-xs text-fg-3 mt-1.5">done · <span className="text-success">+{thisWeek}</span> this week</div>
        </div>
        <Sparkline values={series} className="w-[96px] h-[46px] shrink-0" />
      </div>
    </Kpi>
  );
}

function OwnershipCard({ pf }: { pf: PortfolioData }) {
  const { userById } = useApp();
  const t = pf.totals;
  const share = pct(t.assignedOpen, t.ownedOpen);
  const people = pf.people.slice(0, 6);
  const sum = people.reduce((s, p) => s + p.open, 0);
  return (
    <Kpi title="Ownership" to="/?tab=workload">
      <div className="leading-none"><span className="text-[32px] font-semibold tracking-tight">{t.ownedOpen ? fmtPct(share) : "–"}</span><span className="text-fg-3 text-base"> assigned</span></div>
      <div className="flex gap-1 h-2 mt-3 rounded-full overflow-hidden bg-surface-3" title={people.map((p) => `${userById(p.userId)?.name ?? "Someone"}: ${p.open}`).join(", ")}>
        {people.map((p, i) => (
          <span key={p.userId} className="h-full rounded-full" style={{ width: `${pct(p.open, Math.max(sum, 1)) * (share / 100)}%`, background: `color-mix(in srgb, var(--accent) ${90 - i * 12}%, var(--brand))` }} />
        ))}
      </div>
      <div className="text-xs text-fg-3 mt-2">
        {t.ownedOpen - t.assignedOpen > 0 ? <><span className="text-warning">{t.ownedOpen - t.assignedOpen} unassigned</span> · </> : null}
        {pf.people.length} {pf.people.length === 1 ? "person" : "people"} with open work
      </div>
    </Kpi>
  );
}

function RiskCard({ pf }: { pf: PortfolioData }) {
  const t = pf.totals;
  return (
    <Kpi title="Risk radar" to="/my-work">
      <div className="flex items-baseline gap-2.5 flex-wrap text-lg">
        <span className={cn("font-semibold", t.overdue ? "text-danger" : "text-fg-2")}><span className="text-[28px]">{t.overdue}</span> Overdue</span>
        <Dot />
        <span className={cn("font-semibold", t.stuck ? "text-warning" : "text-fg-2")}><span className="text-[28px]">{t.stuck}</span> Stuck</span>
      </div>
      <div className="text-xs text-fg-3 mt-2">
        {t.overdue + t.stuck === 0 ? "No blockers detected" : `${pf.boards.filter((b) => b.overdue + b.stuck > 0).length} boards need attention`} · {t.dueSoon} due in 7 days
      </div>
    </Kpi>
  );
}

/* ---------------------------------------------------------------- small charts */

let gradSeq = 0;
function useGradId(prefix: string) {
  const id = useRef<string>("");
  if (!id.current) id.current = `${prefix}-${++gradSeq}`;
  return id.current;
}

function GradDefs({ id, vertical }: { id: string; vertical?: boolean }) {
  return (
    <linearGradient id={id} x1="0" y1="0" x2={vertical ? "0" : "1"} y2={vertical ? "1" : "0"}>
      <stop offset="0%" stopColor="var(--accent)" />
      <stop offset="55%" stopColor="var(--primary)" />
      <stop offset="100%" stopColor="var(--brand)" />
    </linearGradient>
  );
}

function Ring({ value, size = 64 }: { value: number; size?: number }) {
  const id = useGradId("ring");
  const r = size / 2 - 6;
  const c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} className="shrink-0 -rotate-90 overflow-visible" role="img" aria-label={`${fmtPct(value)} healthy`} style={{ filter: "drop-shadow(0 0 6px color-mix(in srgb, var(--accent) 45%, transparent))" }}>
      <defs><GradDefs id={id} /></defs>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface-3)" strokeWidth={7} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={`url(#${id})`} strokeWidth={7} strokeLinecap="round"
        strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0, Math.min(100, value)) / 100)} style={{ transition: "stroke-dashoffset .6s ease" }} />
    </svg>
  );
}

function Sparkline({ values, className }: { values: number[]; className?: string }) {
  const id = useGradId("spark");
  const W = 110, H = 46, pad = 4;
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => [pad + (i * (W - pad * 2)) / Math.max(1, values.length - 1), H - pad - (v / max) * (H - pad * 2)] as const);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
  const last = pts[pts.length - 1];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={className} aria-hidden>
      <defs>
        <GradDefs id={id} />
        <linearGradient id={`${id}-a`} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--accent)" stopOpacity="0.35" /><stop offset="100%" stopColor="var(--accent)" stopOpacity="0" /></linearGradient>
      </defs>
      {pts.length > 1 && <path d={`${line} L${last[0]},${H} L${pts[0][0]},${H} Z`} fill={`url(#${id}-a)`} />}
      <path d={line} fill="none" stroke={`url(#${id})`} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
      {last && <circle cx={last[0]} cy={last[1]} r={3.5} fill="var(--accent)" style={{ filter: "drop-shadow(0 0 4px var(--accent))" }} />}
    </svg>
  );
}

/* ---------------------------------------------------------------- roadmap */

function Roadmap({ pf, limit }: { pf: PortfolioData; limit?: number }) {
  const { userById } = useApp();
  const nav = useNavigate();
  const dated = pf.boards.filter((b) => b.start && b.end).sort((a, b) => a.start!.localeCompare(b.start!));
  const rows = limit ? dated.slice(0, limit) : dated;
  const undated = pf.boards.length - dated.length;
  const today = parseISO(pf.today);
  const lo0 = rows.length ? parseISO(rows.reduce((m, b) => (b.start! < m ? b.start! : m), rows[0].start!)) : addDays(today, -14);
  const hi0 = rows.length ? parseISO(rows.reduce((m, b) => (b.end! > m ? b.end! : m), rows[0].end!)) : addDays(today, 60);
  let lo = startOfMonth(addDays(lo0 < today ? lo0 : today, -3));
  let hi = addDays(hi0 > today ? hi0 : today, 10);
  if (differenceInCalendarDays(hi, lo) < 70) hi = addDays(lo, 70);
  hi = addDays(hi, Math.round(differenceInCalendarDays(hi, lo) * 0.16)); // room for avatars after the last bar
  const span = differenceInCalendarDays(hi, lo);
  const x = (d: Date) => `${(differenceInCalendarDays(d, lo) / span) * 100}%`;
  const months: Date[] = [];
  const nMonths = span / 30.4;
  const step = [1, 2, 3, 6, 12, 24, 60, 120].find((n) => nMonths / n <= 11) ?? 240; // keep the labels apart on long ranges
  for (let m = step >= 12 ? startOfYear(lo) : startOfMonth(lo); m <= hi; m = addMonths(m, step)) if (m >= lo) months.push(m);

  return (
    <section className="panel">
      <div className="panel-head">
        <h3 className="panel-title">Roadmap & milestones</h3>
        {limit && dated.length > limit && <Link to="/?tab=roadmap" className="text-xs text-fg-3 hover:text-accent">All {dated.length} boards →</Link>}
      </div>
      {!rows.length ? (
        <div className="text-sm text-fg-3 py-10 text-center">Add date or timeline columns to your boards to see them on the roadmap.</div>
      ) : (
        <div className="overflow-x-auto -mx-5 px-5">
          <div className="min-w-[600px] rounded-xl border border-line-soft overflow-hidden">
            <div className="grid grid-cols-[minmax(132px,200px)_1fr] bg-surface-2/60 border-b border-line-soft text-[11px] text-fg-3">
              <div className="px-3 py-2 font-medium">Board</div>
              <div className="relative h-8">
                {months.map((m) => (
                  <span key={m.toISOString()} className="absolute top-0 bottom-0 border-l border-line-soft pl-1.5 pt-2 whitespace-nowrap" style={{ left: x(m < lo ? lo : m) }}>
                    {format(m, step >= 12 ? "yyyy" : step > 1 ? "MMM yy" : months.length > 8 ? "MMM" : "MMM yyyy")}
                  </span>
                ))}
                <span className="absolute bottom-0 -translate-x-1/2 translate-y-1/2 text-[9px] font-semibold tracking-wide text-accent bg-surface-2 border border-accent/40 px-1 rounded z-10" style={{ left: x(today) }}>TODAY</span>
              </div>
            </div>
            <div className="relative">
              <div className="absolute top-0 bottom-0 grid grid-cols-[minmax(132px,200px)_1fr] w-full pointer-events-none">
                <div />
                <div className="relative">
                  {months.map((m) => <span key={m.toISOString()} className="absolute top-0 bottom-0 border-l border-line-soft/60" style={{ left: x(m < lo ? lo : m) }} />)}
                  <span className="absolute top-0 bottom-0 border-l border-dashed border-accent/70" style={{ left: x(today) }} />
                </div>
              </div>
              {rows.map((b) => {
                const done = pct(b.done, b.total);
                const s = parseISO(b.start!);
                const e = addDays(parseISO(b.end!), 1);
                return (
                  <div key={b.id} className="grid grid-cols-[minmax(132px,200px)_1fr] border-b border-line-soft last:border-0 hover:bg-hover/40 cursor-pointer" onClick={() => nav(`/boards/${b.id}`)}>
                    <div className="px-3 py-3 flex items-center gap-2.5 min-w-0">
                      <span className="w-7 h-7 rounded-lg bg-surface-3 border border-line-soft flex items-center justify-center text-sm shrink-0">{b.icon ?? "📋"}</span>
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium truncate">{b.name}</div>
                        <div className="text-[11px] text-fg-3 truncate">{b.folder ?? `${b.total} ${b.itemNoun}s`}</div>
                      </div>
                    </div>
                    <div className="relative h-[54px]">
                      <div className="absolute top-1/2 -translate-y-1/2 h-7 rounded-lg border border-line bg-surface-2/90 flex items-center overflow-hidden" style={{ left: x(s), width: `calc(${x(e)} - ${x(s)})`, minWidth: 64 }} title={`${format(s, "MMM d")} – ${format(addDays(e, -1), "MMM d")} · ${Math.round(done)}% done`}>
                        <span className="absolute inset-y-1 left-1 rounded-md" style={{ width: `calc(${done}% - 8px)`, minWidth: done ? 4 : 0, background: "var(--grad)", boxShadow: "0 0 12px color-mix(in srgb, var(--accent) 45%, transparent)" }} />
                        <span className="relative ml-auto mr-2 text-[11px] font-semibold text-fg">{Math.round(done)}%</span>
                      </div>
                      {b.nextMilestone && (
                        <span className="absolute top-[6px] -translate-x-1/2 w-3 h-3 rotate-45 rounded-[2px] bg-warning border-2 border-surface shadow-[0_0_8px_var(--warning)] z-10" style={{ left: x(parseISO(b.nextMilestone.date)) }} title={`Next: ${b.nextMilestone.name} · ${format(parseISO(b.nextMilestone.date), "MMM d")}`} />
                      )}
                      {b.people.length > 0 && (
                        <span className="absolute top-1/2 -translate-y-1/2 ml-2" style={{ left: `calc(${x(e)} + 0px)` }}>
                          <AvatarStack users={b.people.map((u) => userById(u) ?? { id: u, name: "?" })} size={22} max={3} />
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="flex items-center gap-4 mt-3 text-[11px] text-fg-3">
            <span className="flex items-center gap-1.5"><span className="w-3 h-2 rounded-sm" style={{ background: "var(--grad)" }} /> Completed</span>
            <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rotate-45 rounded-[2px] bg-warning" /> Next milestone</span>
            <span className="flex items-center gap-1.5"><span className="w-3 border-t border-dashed border-accent" /> Today</span>
            {undated > 0 && <span className="ml-auto">{undated} board{undated === 1 ? "" : "s"} without dates</span>}
          </div>
        </div>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------- burn-up */

function useWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

function BurnupCard({ pf }: { pf: PortfolioData }) {
  const { pts, forecast, eta, pace, complete } = useMemo(() => burnup(pf), [pf]);
  const id = useGradId("burn");
  const [box, W] = useWidth<HTMLDivElement>(520);
  const H = W < 420 ? 210 : 250, L = 34, R = 14, T = 16, B = 28;
  const all = [...pts.map((p) => p.week), ...forecast.map((f) => f.week)];
  const max = Math.max(4, ...pts.map((p) => p.scope));
  const yMax = Math.ceil(max * 1.1);
  const xs = (i: number) => L + (i * (W - L - R)) / Math.max(1, all.length - 1);
  const ys = (v: number) => T + (1 - v / yMax) * (H - T - B);
  const path = (vals: number[], off = 0) => vals.map((v, i) => `${i ? "L" : "M"}${xs(i + off).toFixed(1)},${ys(v).toFixed(1)}`).join(" ");
  const done = path(pts.map((p) => p.done));
  const scope = path(pts.map((p) => p.scope));
  const fc = forecast.length ? path([pts[pts.length - 1].done, ...forecast.map((f) => f.done)], pts.length - 1) : "";
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(yMax * f));
  const lastI = pts.length - 1;
  return (
    <section className="panel flex flex-col">
      <div className="panel-head">
        <h3 className="panel-title">Burn-up & forecast</h3>
        <span className="pill" style={{ ["--pill" as string]: complete ? "var(--success)" : eta ? "var(--accent)" : "var(--text-3)" }}>
          {complete ? "All work done" : eta ? `Projected finish · ${eta}` : "Not enough pace to forecast"}
        </span>
      </div>
      <div ref={box} className="flex-1 flex items-center">
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="block" role="img" aria-label="Items done versus total scope by week">
        <defs>
          <GradDefs id={id} />
          <linearGradient id={`${id}-a`} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--accent)" stopOpacity="0.28" /><stop offset="100%" stopColor="var(--accent)" stopOpacity="0" /></linearGradient>
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={ys(t)} y2={ys(t)} stroke="var(--border-soft)" />
            <text x={L - 8} y={ys(t) + 4} textAnchor="end" fontSize="10" fill="var(--text-3)">{t}</text>
          </g>
        ))}
        {all.map((w, i, arr) => {
          const step = Math.ceil(arr.length / Math.max(3, Math.floor(W / 80)));
          return (i % step === 0 && arr.length - 1 - i >= step / 2) || i === arr.length - 1;
        }).map((show, i) => show && (
          <text key={all[i]} x={xs(i)} y={H - 8} textAnchor={i === all.length - 1 ? "end" : i === 0 ? "start" : "middle"} fontSize="10" fill="var(--text-3)">{format(parseISO(all[i]), "MMM d")}</text>
        ))}
        {forecast.length > 0 && <rect x={xs(lastI)} y={T} width={xs(all.length - 1) - xs(lastI)} height={H - T - B} fill="var(--brand)" opacity="0.05" />}
        <path d={`${done} L${xs(lastI)},${ys(0)} L${xs(0)},${ys(0)} Z`} fill={`url(#${id}-a)`} />
        <path d={scope} fill="none" stroke="var(--text-3)" strokeWidth={1.6} strokeDasharray="1 0" opacity="0.8" />
        <path d={done} fill="none" stroke={`url(#${id})`} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" style={{ filter: "drop-shadow(0 0 6px color-mix(in srgb, var(--accent) 50%, transparent))" }} />
        {fc && <path d={fc} fill="none" stroke="var(--brand)" strokeWidth={2} strokeDasharray="5 5" />}
        {pts.map((p, i) => <circle key={p.week} cx={xs(i)} cy={ys(p.done)} r={3} fill="var(--surface)" stroke="var(--accent)" strokeWidth={2} />)}
        {forecast.length > 0 && <circle cx={xs(all.length - 1)} cy={ys(forecast[forecast.length - 1].done)} r={4} fill="var(--brand)" style={{ filter: "drop-shadow(0 0 6px var(--brand))" }} />}
      </svg>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-2 text-[11px] text-fg-3">
        <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-accent" /> Done</span>
        <span className="flex items-center gap-1.5"><span className="w-3 border-t-2 border-fg-3" /> Total scope</span>
        <span className="flex items-center gap-1.5"><span className="w-3 border-t-2 border-dashed border-brand" /> Forecast</span>
        <span className="ml-auto">Pace {pace.toFixed(1)} / week</span>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- delivery matrix */

function HealthTag({ h }: { h: Health }) {
  return <span className="tag" style={{ ["--tag" as string]: HEALTH[h].color }}>{HEALTH[h].label}</span>;
}

function DeliveryMatrix({ pf }: { pf: PortfolioData }) {
  const { userById } = useApp();
  const nav = useNavigate();
  const order: Health[] = ["critical", "at_risk", "on_track", "complete", "empty"];
  const rows = [...pf.boards].sort((a, b) => order.indexOf(a.health) - order.indexOf(b.health) || b.open - a.open).slice(0, 8);
  return (
    <section className="panel">
      <div className="panel-head">
        <h3 className="panel-title">Delivery matrix</h3>
        <span className="text-xs text-fg-3">{pf.boards.length} boards</span>
      </div>
      {/* table on wide screens, cards in portrait */}
      <div className="hidden md:block rounded-xl border border-line-soft overflow-hidden">
        <table className="w-full text-[13px]">
          <thead className="bg-surface-2/60 text-[11px] text-fg-3 text-left whitespace-nowrap">
            <tr>
              <th className="font-medium px-3 py-2.5">Board</th>
              <th className="font-medium px-3 py-2.5">Health</th>
              <th className="font-medium px-3 py-2.5">Open</th>
              <th className="font-medium px-3 py-2.5 w-[22%]">Completion</th>
              <th className="font-medium px-3 py-2.5">People</th>
              <th className="font-medium px-3 py-2.5">Next milestone</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((b) => {
              const done = pct(b.done, b.total);
              return (
                <tr key={b.id} className="border-t border-line-soft hover:bg-hover/40 cursor-pointer" onClick={() => nav(`/boards/${b.id}`)}>
                  <td className="px-3 py-3">
                    <div className="font-medium truncate max-w-[220px]">{b.icon ?? "📋"} {b.name}</div>
                    <div className="text-[11px] text-fg-3">{b.folder ?? `${b.total} ${b.itemNoun}s`}</div>
                  </td>
                  <td className="px-3 py-3"><HealthTag h={b.health} /></td>
                  <td className="px-3 py-3 text-fg-2 whitespace-nowrap">{b.open}{b.overdue + b.stuck > 0 && <span className="text-danger text-[11px] ml-1.5">· {b.overdue + b.stuck} risk</span>}</td>
                  <td className="px-3 py-3">
                    <div className="flex items-center gap-2.5"><div className="progress flex-1"><span style={{ width: `${done}%` }} /></div><span className="text-[12px] font-medium w-9 text-right">{Math.round(done)}%</span></div>
                  </td>
                  <td className="px-3 py-3">{b.people.length ? <AvatarStack users={b.people.map((u) => userById(u) ?? { id: u, name: "?" })} size={24} max={3} /> : <span className="text-fg-3 text-xs">—</span>}</td>
                  <td className="px-3 py-3 whitespace-nowrap">{b.nextMilestone ? <span title={b.nextMilestone.name}>{format(parseISO(b.nextMilestone.date), "MMM d")}</span> : <span className="text-fg-3">—</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="md:hidden grid gap-2.5">
        {rows.map((b) => {
          const done = pct(b.done, b.total);
          return (
            <Link key={b.id} to={`/boards/${b.id}`} className="rounded-xl border border-line-soft bg-surface-2/50 p-3.5 grid gap-2.5">
              <div className="flex items-center gap-2">
                <span className="font-medium text-[13px] truncate flex-1">{b.icon ?? "📋"} {b.name}</span>
                <HealthTag h={b.health} />
              </div>
              <div className="flex items-center gap-2.5"><div className="progress flex-1"><span style={{ width: `${done}%` }} /></div><span className="text-[12px] font-medium">{Math.round(done)}%</span></div>
              <div className="flex items-center justify-between text-[11px] text-fg-3">
                <span>{b.open} open{b.nextMilestone ? ` · next ${format(parseISO(b.nextMilestone.date), "MMM d")}` : ""}</span>
                {b.people.length > 0 && <AvatarStack users={b.people.map((u) => userById(u) ?? { id: u, name: "?" })} size={20} max={3} />}
              </div>
            </Link>
          );
        })}
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- Copilot insights */

interface Insight { key: string; tone: string; icon: React.ReactNode; title: string; body: string; action?: { label: string; to: string } }

function buildInsights(pf: PortfolioData, nameOf: (id: string) => string): Insight[] {
  const out: Insight[] = [];
  const risky = [...pf.boards].filter((b) => b.overdue + b.stuck > 0).sort((a, b) => b.overdue + b.stuck - (a.overdue + a.stuck))[0];
  if (risky) {
    out.push({
      key: "risk", tone: "var(--warning)", icon: <AlertTriangle size={17} />, title: "Delivery risk",
      body: `${risky.name} has ${[risky.overdue && `${risky.overdue} overdue`, risky.stuck && `${risky.stuck} stuck`].filter(Boolean).join(" and ")} ${risky.itemNoun}${risky.overdue + risky.stuck === 1 ? "" : "s"}.`,
      action: { label: "Review", to: `/boards/${risky.id}` },
    });
  }
  const loaded = pf.people.filter((p) => p.overdue > 0).sort((a, b) => b.overdue - a.overdue)[0];
  if (loaded && pf.people.length > 1) {
    out.push({ key: "load", tone: "var(--brand)", icon: <Users size={17} />, title: "Workload hotspot", body: `${nameOf(loaded.userId)} has ${loaded.open} open items, ${loaded.overdue} overdue. Consider rebalancing.`, action: { label: "Workload", to: "/?tab=workload" } });
  }
  const unowned = [...pf.boards].sort((a, b) => b.unassigned - a.unassigned)[0];
  if (unowned?.unassigned) {
    out.push({ key: "owner", tone: "var(--accent)", icon: <UserX size={17} />, title: "Needs an owner", body: `${unowned.unassigned} open ${unowned.itemNoun}${unowned.unassigned === 1 ? "" : "s"} on ${unowned.name} ${unowned.unassigned === 1 ? "has" : "have"} nobody assigned.`, action: { label: "Assign", to: `/boards/${unowned.id}` } });
  }
  const next = pf.boards.filter((b) => b.nextMilestone).sort((a, b) => a.nextMilestone!.date.localeCompare(b.nextMilestone!.date))[0];
  if (next?.nextMilestone) {
    const days = differenceInCalendarDays(parseISO(next.nextMilestone.date), parseISO(pf.today));
    out.push({ key: "next", tone: "var(--success)", icon: <CalendarClock size={17} />, title: "Upcoming milestone", body: `${next.nextMilestone.name} · ${next.name} · ${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`}`, action: { label: "Open", to: `/boards/${next.id}?item=${next.nextMilestone.itemId}` } });
  }
  if (!out.length) out.push({ key: "calm", tone: "var(--success)", icon: <Lightbulb size={17} />, title: "All clear", body: "Nothing is overdue or stuck. Ask Copilot below for a summary or what to tackle next." });
  return out.slice(0, 4);
}

function Insights({ pf }: { pf: PortfolioData }) {
  const { userById } = useApp();
  const nav = useNavigate();
  const insights = useMemo(() => buildInsights(pf, (id) => userById(id)?.name ?? "Someone"), [pf, userById]);
  return (
    <section className="panel flex flex-col">
      <div className="panel-head">
        <h3 className="panel-title flex items-center gap-2"><Sparkles size={16} className="text-accent" /> Copilot insights</h3>
      </div>
      <div className="grid gap-2.5">
        {insights.map((i) => (
          <div key={i.key} className="flex items-start gap-3 rounded-xl border p-3" style={{ borderColor: `color-mix(in srgb, ${i.tone} 28%, transparent)`, background: `color-mix(in srgb, ${i.tone} 7%, transparent)` }}>
            <span className="mt-0.5 shrink-0" style={{ color: i.tone }}>{i.icon}</span>
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-semibold">{i.title}</div>
              <div className="text-xs text-fg-2 mt-0.5 leading-relaxed">{i.body}</div>
            </div>
            {i.action && <button className="btn-outline btn-sm shrink-0 self-center" onClick={() => nav(i.action!.to)}>{i.action.label}</button>}
          </div>
        ))}
      </div>
      <AskCopilot />
    </section>
  );
}

function AskCopilot() {
  const { workspace } = useApp();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [ans, setAns] = useState<{ answer: string; sources: { id: string; name: string; board_id: string }[] } | null>(null);
  useEffect(() => {
    if (params.get("ask")) {
      input.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      input.current?.focus();
    }
  }, [params]);
  const ask = async (question = q) => {
    if (!question.trim()) return;
    setQ(question);
    setBusy(true);
    try {
      setAns(await api.post("/ai/ask", { question, workspaceId: workspace?.id }));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-4 pt-4 border-t border-line-soft">
      <div className="flex gap-2">
        <input ref={input} className="input flex-1" placeholder="Ask Copilot about your work…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ask()} />
        <button className="btn-primary h-9 w-9 !px-0 shrink-0" onClick={() => ask()} disabled={busy || !q.trim()} aria-label="Ask">{busy ? <Spinner size={15} className="text-white" /> : <Send size={15} />}</button>
      </div>
      {!ans && (
        <div className="flex flex-wrap gap-1.5 mt-2.5">
          {["What's at risk this week?", "Summarize progress", "What should I do next?"].map((s) => (
            <button key={s} className="chip bg-surface-3 text-fg-2 hover:text-fg hover:bg-hover" onClick={() => ask(s)} disabled={busy}>{s}</button>
          ))}
        </div>
      )}
      {ans && (
        <div className="mt-3">
          <Markdown text={ans.answer} className="text-[13px]" />
          {ans.sources.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-2.5">
              {ans.sources.map((s) => <button key={s.id} className="chip bg-surface-3 hover:bg-primary-soft" onClick={() => nav(`/boards/${s.board_id}?item=${s.id}`)}>{s.name}</button>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- workload + activity tabs */

function Workload({ pf }: { pf: PortfolioData }) {
  const { userById, members } = useApp();
  const max = Math.max(1, ...pf.people.map((p) => p.open));
  const idle = members.filter((m) => !pf.people.some((p) => p.userId === m.id));
  return (
    <section className="panel">
      <div className="panel-head">
        <h3 className="panel-title">Open work by person</h3>
        <span className="text-xs text-fg-3">{pf.totals.ownedOpen - pf.totals.assignedOpen} unassigned</span>
      </div>
      {!pf.people.length ? (
        <div className="text-sm text-fg-3 py-10 text-center">Assign people to items to see who's carrying what.</div>
      ) : (
        <div className="grid gap-3">
          {pf.people.map((p) => {
            const u = userById(p.userId);
            return (
              <div key={p.userId} className="grid grid-cols-[minmax(120px,220px)_1fr_auto] items-center gap-3">
                <div className="flex items-center gap-2 min-w-0"><Avatar user={u ?? { name: "?" }} size={28} /><span className="text-[13px] truncate">{u?.name ?? "Former member"}</span></div>
                <div className="h-3 rounded-full bg-surface-3 overflow-hidden flex">
                  <span className="h-full" style={{ width: `${pct(p.open - p.overdue, max)}%`, background: "var(--grad)" }} />
                  <span className="h-full bg-danger" style={{ width: `${pct(p.overdue, max)}%` }} />
                </div>
                <span className="text-xs text-fg-2 w-24 text-right">{p.open} open{p.overdue ? <span className="text-danger"> · {p.overdue} late</span> : ""}</span>
              </div>
            );
          })}
        </div>
      )}
      {idle.length > 0 && <div className="text-xs text-fg-3 mt-5">No open work: {idle.map((m) => m.name).join(", ")}</div>}
    </section>
  );
}

const ACTION_TEXT: Record<string, string> = {
  item_created: "created", subitem_created: "added a subitem to", column_changed: "updated", renamed: "renamed", moved_group: "moved", moved_board: "moved",
  archived: "archived", deleted: "deleted", restored: "restored", update_created: "posted an update on", reply_created: "replied on", file_uploaded: "uploaded a file to",
};

function ActivityFeed({ recent }: { recent: Recent | null }) {
  const nav = useNavigate();
  return (
    <section className="panel !p-0 overflow-hidden">
      <div className="panel-head px-5 pt-5"><h3 className="panel-title">What's happening</h3></div>
      {!recent ? <div className="p-5"><Spinner /></div> : !recent.activity.length ? <div className="px-5 pb-6 text-sm text-fg-3">No activity yet.</div> : (
        <div className="divide-y divide-line-soft">
          {recent.activity.slice(0, 30).map((a) => (
            <button key={a.id} className="w-full text-left flex gap-3 px-5 py-3 hover:bg-hover/40" onClick={() => nav(`/boards/${a.board_id}${a.item_id ? `?item=${a.item_id}` : ""}`)}>
              <Avatar user={{ name: a.user_name ?? "⚙", color: a.user_color ?? undefined }} size={28} />
              <div className="text-[13px] min-w-0 flex-1">
                <span className="font-medium">{a.user_name ?? "Automation"}</span> {ACTION_TEXT[a.action] ?? a.action.replace(/_/g, " ")} {a.item_name && <span className="font-medium">{a.item_name}</span>}
                <div className="text-xs text-fg-3 truncate">{a.board_name} · {timeAgo(a.created_at)}</div>
              </div>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
