// Workspace home: greeting, my-work snapshot, recent boards, live activity and "Ask your workspace" AI.
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Plus, Sparkles, Star, Clock, AlertCircle, CalendarDays, CheckCircle2, Send, LayoutGrid, FileText, Target, Inbox as InboxIcon } from "lucide-react";
import type { Column, Item } from "../../shared/types";
import { useApp } from "../lib/app";
import { api } from "../lib/api";
import { toastError } from "../lib/toast";
import { timeAgo, todayISO } from "../lib/util";
import { Avatar, Markdown, Spinner } from "../components/ui";
import { statusLabel } from "../../shared/columns";

interface Recent {
  activity: { id: string; board_id: string; item_id: string | null; item_name: string | null; board_name: string; user_name: string | null; user_color: string | null; action: string; created_at: number }[];
  boards: { id: string; name: string; icon: string | null; workspace_id: string; updated_at: number }[];
}

export function dueOf(item: Item, columns: Column[]): string | null {
  const cols = columns.filter((c) => c.board_id === item.board_id);
  for (const c of cols) if (c.type === "date") { const v = item.vals[c.id] as { date?: string } | null; if (v?.date) return v.date; }
  for (const c of cols) if (c.type === "timeline") { const v = item.vals[c.id] as { to?: string } | null; if (v?.to) return v.to; }
  return null;
}
export function isDone(item: Item, columns: Column[]) {
  return columns.filter((c) => c.board_id === item.board_id && c.type === "status").some((c) => statusLabel(c, item.vals[c.id])?.done);
}

const ACTION_TEXT: Record<string, string> = {
  item_created: "created",
  subitem_created: "added a subitem to",
  column_changed: "updated",
  renamed: "renamed",
  moved_group: "moved",
  moved_board: "moved",
  archived: "archived",
  deleted: "deleted",
  restored: "restored",
  update_created: "posted an update on",
  reply_created: "replied on",
  file_uploaded: "uploaded a file to",
};

export default function Home() {
  const { me, workspace, tree, isFavorite, unread } = useApp();
  const nav = useNavigate();
  const [recent, setRecent] = useState<Recent | null>(null);
  const [work, setWork] = useState<{ items: Item[]; columns: Column[] } | null>(null);
  useEffect(() => {
    api.get<Recent>("/recent").then(setRecent).catch(toastError);
    api.get<{ items: Item[]; columns: Column[] }>("/my-work").then(setWork).catch(() => setWork({ items: [], columns: [] }));
  }, [workspace?.id]);

  const stats = useMemo(() => {
    if (!work) return null;
    const today = todayISO();
    const open = work.items.filter((i) => !isDone(i, work.columns));
    const due = open.map((i) => dueOf(i, work.columns));
    return {
      open: open.length,
      overdue: due.filter((d) => d && d < today).length,
      today: due.filter((d) => d === today).length,
      week: due.filter((d) => d && d > today && d <= new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)).length,
    };
  }, [work]);

  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const favBoards = tree?.boards.filter((b) => isFavorite("board", b.id)) ?? [];
  const recentBoards = (recent?.boards ?? []).filter((b) => !workspace || b.workspace_id === workspace.id).slice(0, 8);

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-[1200px] mx-auto px-8 py-8">
        <div className="flex items-end justify-between gap-4 mb-8 flex-wrap">
          <div>
            <div className="text-sm text-fg-3">{new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</div>
            <h1 className="text-3xl font-semibold mt-1">{greeting}, {me?.name.split(" ")[0]}!</h1>
            <div className="text-fg-2 mt-1">Quickly access your recent boards, inbox and workspaces.</div>
          </div>
          <div className="flex gap-2">
            <button className="btn-outline" onClick={() => window.dispatchEvent(new CustomEvent("dw:create-board", { detail: { ai: true } }))}><Sparkles size={15} className="text-brand" /> Build with AI</button>
            <button className="btn-primary" onClick={() => window.dispatchEvent(new CustomEvent("dw:create-board", { detail: {} }))}><Plus size={15} /> New board</button>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-8">
          <Stat icon={<AlertCircle size={18} />} color="var(--danger)" label="Overdue" value={stats?.overdue} to="/my-work" />
          <Stat icon={<Clock size={18} />} color="var(--warning)" label="Due today" value={stats?.today} to="/my-work" />
          <Stat icon={<CalendarDays size={18} />} color="var(--primary)" label="Due this week" value={stats?.week} to="/my-work" />
          <Stat icon={<InboxIcon size={18} />} color="var(--brand)" label="Unread in inbox" value={unread} to="/inbox" />
        </div>

        <div className="grid lg:grid-cols-[1fr_380px] gap-6">
          <div className="space-y-6 min-w-0">
            {favBoards.length > 0 && (
              <Section title="Favorites" icon={<Star size={16} className="text-warning" />}>
                <BoardGrid boards={favBoards.map((b) => ({ id: b.id, name: b.name, icon: b.icon ?? null, updated_at: b.updated_at }))} />
              </Section>
            )}
            <Section title="Recently visited" icon={<Clock size={16} />}>
              {!recent ? <Spinner /> : recentBoards.length ? <BoardGrid boards={recentBoards} /> : (
                <div className="card p-6 text-center text-sm text-fg-2">
                  No boards yet. <button className="text-primary" onClick={() => window.dispatchEvent(new CustomEvent("dw:create-board", { detail: {} }))}>Create your first board</button> from a template, or let AI build one for you.
                </div>
              )}
            </Section>
            <AskWorkspace />
          </div>
          <div className="space-y-6">
            <Section title="Quick links">
              <div className="grid grid-cols-2 gap-2">
                <QuickLink to="/my-work" icon={<CheckCircle2 size={16} />} label="My work" />
                <QuickLink to="/inbox" icon={<InboxIcon size={16} />} label="Inbox" />
                <QuickLink to="/goals" icon={<Target size={16} />} label="Goals" />
                <QuickLink to="/workspace" icon={<LayoutGrid size={16} />} label="Workspace" />
              </div>
            </Section>
            <Section title="What's happening" icon={<FileText size={16} />}>
              <div className="card divide-y divide-line-soft">
                {!recent ? <div className="p-4"><Spinner /></div> : recent.activity.length === 0 ? <div className="p-4 text-sm text-fg-3">No activity yet.</div> : recent.activity.slice(0, 15).map((a) => (
                  <button key={a.id} className="w-full text-left flex gap-2.5 px-3 py-2.5 hover:bg-surface-2" onClick={() => nav(`/boards/${a.board_id}${a.item_id ? `?item=${a.item_id}` : ""}`)}>
                    <Avatar user={{ name: a.user_name ?? "⚙", color: a.user_color ?? undefined }} size={24} />
                    <div className="text-sm min-w-0 flex-1">
                      <span className="font-medium">{a.user_name ?? "Automation"}</span> {ACTION_TEXT[a.action] ?? a.action.replace(/_/g, " ")} {a.item_name && <span className="font-medium">{a.item_name}</span>}
                      <div className="text-xs text-fg-3 truncate">{a.board_name} · {timeAgo(a.created_at)}</div>
                    </div>
                  </button>
                ))}
              </div>
            </Section>
          </div>
        </div>
        {stats && stats.open > 0 && <div className="text-xs text-fg-3 mt-8">You have {stats.open} open items assigned across all boards.</div>}
      </div>
    </div>
  );
}

function Stat({ icon, label, value, color, to }: { icon: React.ReactNode; label: string; value: number | undefined; color: string; to: string }) {
  return (
    <Link to={to} className="card p-4 hover:shadow-card transition-shadow flex items-center gap-3">
      <div className="w-10 h-10 rounded-lg flex items-center justify-center" style={{ background: `color-mix(in srgb, ${color} 15%, transparent)`, color }}>{icon}</div>
      <div>
        <div className="text-2xl font-semibold leading-none">{value ?? "–"}</div>
        <div className="text-xs text-fg-3 mt-1">{label}</div>
      </div>
    </Link>
  );
}

function Section({ title, icon, children }: { title: string; icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="font-semibold mb-3 flex items-center gap-2">{icon}{title}</h2>
      {children}
    </section>
  );
}

function BoardGrid({ boards }: { boards: { id: string; name: string; icon: string | null; updated_at: number }[] }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3">
      {boards.map((b) => (
        <Link key={b.id} to={`/boards/${b.id}`} className="card overflow-hidden hover:shadow-card hover:border-primary/40 transition group">
          <div className="h-20 bg-gradient-to-br from-primary-soft to-surface-2 flex items-center justify-center text-3xl">{b.icon || "📋"}</div>
          <div className="px-3 py-2.5">
            <div className="font-medium text-sm truncate group-hover:text-primary">{b.name}</div>
            <div className="text-xs text-fg-3">Updated {timeAgo(b.updated_at)}</div>
          </div>
        </Link>
      ))}
    </div>
  );
}

function QuickLink({ to, icon, label }: { to: string; icon: React.ReactNode; label: string }) {
  return <Link to={to} className="card px-3 py-2.5 flex items-center gap-2 text-sm hover:border-primary">{icon}{label}</Link>;
}

function AskWorkspace() {
  const { workspace } = useApp();
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [ans, setAns] = useState<{ answer: string; sources: { id: string; name: string; board_id: string }[] } | null>(null);
  const ask = async () => {
    if (!q.trim()) return;
    setBusy(true);
    try {
      setAns(await api.post("/ai/ask", { question: q, workspaceId: workspace?.id }));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title="Ask your workspace" icon={<Sparkles size={16} className="text-brand" />}>
      <div className="card p-4">
        <div className="flex gap-2">
          <input className="input flex-1" placeholder="e.g. Which deals are closing this month? What's blocking the launch?" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ask()} />
          <button className="btn-primary" onClick={ask} disabled={busy || !q.trim()}>{busy ? <Spinner size={15} className="text-white" /> : <Send size={15} />}</button>
        </div>
        <div className="text-xs text-fg-3 mt-2">Semantic search over every board you can see (Vectorize + Workers AI).</div>
        {ans && (
          <div className="mt-4 border-t border-line-soft pt-3">
            <Markdown text={ans.answer} className="text-sm" />
            {ans.sources.length > 0 && (
              <div className="flex flex-wrap gap-1 mt-3">
                {ans.sources.map((s) => <button key={s.id} className="chip bg-surface-3 hover:bg-primary-soft" onClick={() => nav(`/boards/${s.board_id}?item=${s.id}`)}>{s.name}</button>)}
              </div>
            )}
          </div>
        )}
      </div>
    </Section>
  );
}
