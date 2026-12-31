// Goals / OKRs for the current workspace: objectives with nested key results, owners, due dates,
// status pills, progress (computed by the server; parents average their key results) and inline
// updates of the current value.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { CalendarDays, ChevronDown, ChevronRight, CircleX, ExternalLink, MoreHorizontal, Pencil, Plus, Target, Trash2, TrendingUp, TriangleAlert, Trophy } from "lucide-react";
import type { BoardBundle, Column, Goal, Member } from "../../shared/types";
import { api } from "../lib/api";
import { useApp } from "../lib/app";
import { useOnResume } from "../lib/pwa";
import { toastError, toast } from "../lib/toast";
import { cn, fmtDate, textOn, todayISO } from "../lib/util";
import { Avatar, Dropdown, EmptyState, MenuDivider, MenuItem, Modal, PageLoader, confirmDialog } from "../components/ui";
import { BatteryBar, Meter, ProgressRing } from "../components/charts";

type Status = Goal["status"];
type Kind = Goal["target"]["kind"];

const STATUS: Record<Status, { label: string; color: string; icon: ReactNode }> = {
  on_track: { label: "On track", color: "#00c875", icon: <TrendingUp size={12} /> },
  at_risk: { label: "At risk", color: "#fdab3d", icon: <TriangleAlert size={12} /> },
  off_track: { label: "Off track", color: "#df2f4a", icon: <CircleX size={12} /> },
  done: { label: "Done", color: "#579bfc", icon: <Trophy size={12} /> },
};
const STATUS_ORDER: Status[] = ["on_track", "at_risk", "off_track", "done"];

const KINDS: { kind: Kind; label: string; hint: string }[] = [
  { kind: "number", label: "Number", hint: "Move a metric from a start to a target value" },
  { kind: "percent", label: "Percent", hint: "Track a 0–100% completion" },
  { kind: "boolean", label: "Done / not done", hint: "A milestone that's either achieved or not" },
  { kind: "items", label: "Board items", hint: "Share of a board's items marked done" },
];

// ---- progress (mirrors the server so inline edits feel instant) ----
function leafProgress(g: Goal): number {
  const t = g.target;
  if (t.kind === "items") return g.progress ?? 0;
  if (t.kind === "boolean") return t.current ? 100 : 0;
  const start = t.kind === "percent" ? 0 : t.start ?? 0;
  const target = t.kind === "percent" ? 100 : t.target ?? 100;
  const cur = t.current ?? start;
  return target === start ? 0 : Math.max(0, Math.min(100, ((cur - start) / (target - start)) * 100));
}
function recompute(goals: Goal[]): Goal[] {
  const leaf = goals.map((g) => ({ ...g, progress: leafProgress(g) }));
  return leaf.map((g) => {
    const kids = leaf.filter((k) => k.parent_id === g.id);
    return kids.length ? { ...g, progress: kids.reduce((s, k) => s + (k.progress ?? 0), 0) / kids.length } : g;
  });
}

/** Full PATCH body: the API's partial schema still applies defaults to target/status, so always send both. */
function goalBody(g: Goal) {
  return { title: g.title, description: g.description ?? null, parentId: g.parent_id, ownerId: g.owner_id, dueDate: g.due_date, target: g.target, status: g.status };
}

export default function GoalsPage() {
  const { workspace, members, me, tree } = useApp();
  const [goals, setGoals] = useState<Goal[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Status | "all">("all");
  const [mine, setMine] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [modal, setModal] = useState<{ goal?: Goal; parentId?: string | null } | null>(null);
  const wsId = workspace?.id;
  const ro = tree?.role === "viewer" || tree?.role === "guest";

  const load = useCallback(async () => {
    if (!wsId) return;
    try {
      setGoals(await api.get<Goal[]>(`/workspaces/${wsId}/goals`));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [wsId]);

  useEffect(() => {
    setGoals(null);
    load();
  }, [load]);
  useOnResume(load);

  const users = useMemo(() => Object.fromEntries(members.map((m) => [m.id, m])), [members]);
  const byId = useMemo(() => new Map((goals ?? []).map((g) => [g.id, g])), [goals]);
  const objectives = useMemo(() => (goals ?? []).filter((g) => !g.parent_id || !byId.has(g.parent_id)), [goals, byId]);
  const kidsOf = useCallback((id: string) => (goals ?? []).filter((g) => g.parent_id === id).sort((a, b) => a.created_at - b.created_at), [goals]);

  if (error) return <EmptyState icon="⚠️" title="Couldn't load goals">{error}</EmptyState>;
  if (!goals || !workspace) return <PageLoader />;

  const save = async (g: Goal) => {
    setGoals((gs) => (gs ? recompute(gs.map((x) => (x.id === g.id ? g : x))) : gs));
    try {
      await api.patch(`/goals/${g.id}`, goalBody(g));
      if (g.status === "done" && byId.get(g.id)?.status !== "done") toast(`"${g.title}" is done!`, { icon: "🎉", kind: "success" });
      load();
    } catch (e) {
      toastError(e);
      load();
    }
  };

  const remove = async (g: Goal) => {
    const kids = kidsOf(g.id).length;
    if (!(await confirmDialog(`Delete "${g.title}"?${kids ? ` Its ${kids} key result${kids === 1 ? "" : "s"} will become standalone goals.` : ""}`, { danger: true, ok: "Delete" }))) return;
    setGoals((gs) => (gs ? gs.filter((x) => x.id !== g.id) : gs));
    try {
      await api.del(`/goals/${g.id}`);
      load();
    } catch (e) {
      toastError(e);
      load();
    }
  };

  const toggle = (id: string) =>
    setCollapsed((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const involvesMe = (g: Goal) => g.owner_id === me?.id || kidsOf(g.id).some((k) => k.owner_id === me?.id);
  const shown = objectives.filter((g) => (filter === "all" || g.status === filter) && (!mine || involvesMe(g)));
  const overall = objectives.length ? objectives.reduce((s, g) => s + (g.progress ?? 0), 0) / objectives.length : 0;
  const counts = Object.fromEntries(STATUS_ORDER.map((s) => [s, goals.filter((g) => g.status === s).length])) as Record<Status, number>;
  const krCount = goals.length - objectives.length;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="max-w-6xl mx-auto px-8 py-6">
        {/* header */}
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center text-white shrink-0" style={{ background: "linear-gradient(135deg,#ff158a,#fdab3d)" }}>
            <Target size={20} />
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-2xl font-bold">Goals</h1>
            <p className="text-sm text-fg-2">Objectives and key results for {workspace.name}</p>
          </div>
          {!ro && (
            <button className="btn-primary" onClick={() => setModal({ parentId: null })}>
              <Plus size={15} /> New objective
            </button>
          )}
        </div>

        {goals.length === 0 ? (
          <div className="card">
            <EmptyState icon="🎯" title="Set your first goal" action={!ro && <button className="btn-primary" onClick={() => setModal({ parentId: null })}><Plus size={15} /> New objective</button>}>
              Align the team around measurable objectives. Break each one into key results — numbers, percentages, milestones or the share of a board's items that are done.
            </EmptyState>
          </div>
        ) : (
          <>
            {/* summary */}
            <section className="card p-5 mb-6 flex flex-wrap items-center gap-6" aria-label="Goals summary">
              <div className="flex items-center gap-4">
                <ProgressRing value={overall} size={92} color="#6161ff" />
                <div>
                  <div className="text-sm text-fg-2">Overall progress</div>
                  <div className="text-xs text-fg-3 mt-0.5">
                    {objectives.length} objective{objectives.length === 1 ? "" : "s"} · {krCount} key result{krCount === 1 ? "" : "s"}
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {STATUS_ORDER.map((s) => (
                  <button
                    key={s}
                    className={cn("rounded-lg border px-3 py-2 text-left transition-colors min-w-[96px]", filter === s ? "border-primary bg-primary-soft" : "border-line-soft hover:bg-hover")}
                    onClick={() => setFilter(filter === s ? "all" : s)}
                    aria-pressed={filter === s}
                  >
                    <div className="text-xl font-semibold text-fg leading-tight">{counts[s]}</div>
                    <div className="flex items-center gap-1.5 text-xs text-fg-2">
                      <span className="w-2 h-2 rounded-full" style={{ background: STATUS[s].color }} />
                      {STATUS[s].label}
                    </div>
                  </button>
                ))}
              </div>
              <div className="flex-1 min-w-[220px]">
                <div className="text-xs text-fg-3 mb-1.5">Status of all goals</div>
                <BatteryBar
                  data={STATUS_ORDER.map((s) => ({ key: s, label: STATUS[s].label, value: counts[s], color: STATUS[s].color }))}
                  legend={false}
                  ariaLabel="Goal status distribution"
                />
              </div>
            </section>

            {/* filters */}
            <div className="flex flex-wrap items-center gap-2 mb-3">
              {(["all", ...STATUS_ORDER] as const).map((s) => (
                <button key={s} className={cn("chip h-7 px-3 border", filter === s ? "bg-primary-soft border-primary text-primary" : "border-line text-fg-2 hover:bg-hover")} onClick={() => setFilter(s)}>
                  {s === "all" ? "All" : STATUS[s].label}
                </button>
              ))}
              <span className="w-px h-5 bg-line mx-1" />
              <button className={cn("chip h-7 px-3 border", mine ? "bg-primary-soft border-primary text-primary" : "border-line text-fg-2 hover:bg-hover")} onClick={() => setMine(!mine)} aria-pressed={mine}>
                {me && <Avatar user={me} size={16} />} My goals
              </button>
            </div>

            {/* list header */}
            <div className="hidden md:flex items-center gap-3 px-4 pb-1.5 text-[11px] uppercase tracking-wide font-semibold text-fg-3">
              <span className="flex-1">Goal</span>
              <span className="w-10 text-center">Owner</span>
              <span className="w-24">Due</span>
              <span className="w-28">Status</span>
              <span className="w-44">Progress</span>
              <span className="w-40">Current</span>
              <span className="w-7" />
            </div>

            <div className="space-y-3">
              {shown.map((g) => {
                const kids = kidsOf(g.id);
                const open = !collapsed.has(g.id);
                return (
                  <section key={g.id} className="card overflow-hidden" aria-label={g.title}>
                    <GoalRow goal={g} users={users} members={members} hasKids={kids.length > 0} open={open} onToggle={() => toggle(g.id)} onSave={save} onEdit={() => setModal({ goal: g })} onDelete={() => remove(g)} onAddKR={() => setModal({ parentId: g.id })} ro={ro} />
                    {open && (
                      <div className="border-t border-line-soft bg-surface-2/40">
                        {kids.map((k) => (
                          <GoalRow key={k.id} goal={k} users={users} members={members} level={1} onSave={save} onEdit={() => setModal({ goal: k })} onDelete={() => remove(k)} ro={ro} />
                        ))}
                        {!ro && (
                          <button className="flex items-center gap-1.5 text-sm text-fg-3 hover:text-primary pl-12 pr-4 py-2" onClick={() => setModal({ parentId: g.id })}>
                            <Plus size={14} /> Add key result
                          </button>
                        )}
                      </div>
                    )}
                  </section>
                );
              })}
              {shown.length === 0 && <div className="card p-8 text-center text-sm text-fg-3">No goals match these filters.</div>}
            </div>
          </>
        )}
      </div>

      {modal && wsId && (
        <GoalModal
          wsId={wsId}
          goal={modal.goal}
          parentId={modal.goal ? modal.goal.parent_id : modal.parentId ?? null}
          objectives={objectives}
          members={members}
          boards={(tree?.boards ?? []).filter((b) => b.workspace_id === wsId && !b.is_template)}
          meId={me?.id}
          onClose={() => setModal(null)}
          onSaved={() => {
            setModal(null);
            if (modal.parentId) setCollapsed((s) => { const n = new Set(s); n.delete(modal.parentId!); return n; });
            load();
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------

function StatusPill({ status, className }: { status: Status; className?: string }) {
  const s = STATUS[status];
  return (
    <span className={cn("chip", className)} style={{ background: s.color, color: textOn(s.color) }}>
      {s.icon}
      {s.label}
    </span>
  );
}

function GoalRow({
  goal,
  users,
  members,
  level = 0,
  hasKids,
  open,
  onToggle,
  onSave,
  onEdit,
  onDelete,
  onAddKR,
  ro,
}: {
  goal: Goal;
  users: Record<string, Member>;
  members: Member[];
  level?: number;
  hasKids?: boolean;
  open?: boolean;
  onToggle?: () => void;
  onSave: (g: Goal) => void;
  onEdit: () => void;
  onDelete: () => void;
  onAddKR?: () => void;
  ro: boolean;
}) {
  const owner = goal.owner_id ? users[goal.owner_id] : undefined;
  const progress = goal.progress ?? 0;
  const overdue = !!goal.due_date && goal.due_date < todayISO() && goal.status !== "done";
  const st = STATUS[goal.status];
  return (
    <div className={cn("flex flex-wrap md:flex-nowrap items-center gap-3 px-4", level ? "py-2 border-t border-line-soft first:border-t-0" : "py-3")}>
      <div className={cn("flex items-center gap-2 flex-1 min-w-[220px]", level && "pl-8")}>
        {level === 0 ? (
          <button className={cn("icon-btn w-6 h-6", !hasKids && "invisible")} onClick={onToggle} aria-label={open ? "Collapse key results" : "Expand key results"} aria-expanded={open}>
            {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </button>
        ) : (
          <span className="w-1.5 h-1.5 rounded-full bg-fg-3 shrink-0" />
        )}
        {level === 0 && <span className="text-lg shrink-0">🎯</span>}
        <button className="min-w-0 text-left" onClick={ro ? undefined : onEdit} disabled={ro}>
          <span className={cn("block truncate", level ? "text-sm" : "font-semibold")}>{goal.title}</span>
          {goal.description && <span className="block text-xs text-fg-3 truncate">{goal.description}</span>}
        </button>
      </div>

      <span className="w-10 flex justify-center">
        <OwnerPicker owner={owner} members={members} disabled={ro} onPick={(id) => onSave({ ...goal, owner_id: id })} />
      </span>

      <span className={cn("w-24 text-xs flex items-center gap-1", overdue ? "text-danger font-medium" : "text-fg-2")}>
        {goal.due_date ? (
          <>
            <CalendarDays size={12} />
            {fmtDate(goal.due_date)}
          </>
        ) : (
          <span className="text-fg-3">—</span>
        )}
      </span>

      <span className="w-28">
        {ro ? (
          <StatusPill status={goal.status} />
        ) : (
          <Dropdown
            trigger={({ toggle, ref }) => (
              <button ref={ref} onClick={toggle} aria-label={`Status: ${st.label}`} className="hover:opacity-90">
                <StatusPill status={goal.status} />
              </button>
            )}
          >
            {(close) => (
              <div className="menu p-1.5 space-y-1 min-w-[150px]">
                {STATUS_ORDER.map((s) => (
                  <button key={s} className="block w-full text-left" onClick={() => { close(); if (s !== goal.status) onSave({ ...goal, status: s }); }}>
                    <StatusPill status={s} className={cn("w-full justify-center h-7", s === goal.status && "ring-2 ring-offset-1 ring-offset-surface ring-primary")} />
                  </button>
                ))}
              </div>
            )}
          </Dropdown>
        )}
      </span>

      <span className="w-44 flex items-center gap-2">
        <Meter value={progress} color={st.color} label={`${goal.title} progress`} />
        <span className="w-10 text-right text-xs font-semibold tabular-nums text-fg">{Math.round(progress)}%</span>
      </span>

      <span className="w-40">{hasKids ? <span className="text-xs text-fg-3">Average of key results</span> : <ValueEditor goal={goal} onSave={onSave} ro={ro} />}</span>

      <span className="w-7">
        {!ro && (
          <Dropdown
            placement="bottom-end"
            trigger={({ toggle, ref }) => (
              <button ref={ref} className="icon-btn w-7 h-7" onClick={toggle} aria-label="Goal options">
                <MoreHorizontal size={16} />
              </button>
            )}
          >
            {(close) => (
              <div className="menu">
                <MenuItem icon={<Pencil size={14} />} onClick={() => { close(); onEdit(); }}>Edit</MenuItem>
                {onAddKR && <MenuItem icon={<Plus size={14} />} onClick={() => { close(); onAddKR(); }}>Add key result</MenuItem>}
                <MenuDivider />
                <MenuItem danger icon={<Trash2 size={14} />} onClick={() => { close(); onDelete(); }}>Delete</MenuItem>
              </div>
            )}
          </Dropdown>
        )}
      </span>
    </div>
  );
}

function OwnerPicker({ owner, members, onPick, disabled }: { owner?: Member; members: Member[]; onPick: (id: string | null) => void; disabled?: boolean }) {
  if (disabled) return <Avatar user={owner ?? null} size={26} />;
  return (
    <Dropdown
      width={220}
      trigger={({ toggle, ref }) => (
        <button ref={ref} onClick={toggle} aria-label={owner ? `Owner: ${owner.name}` : "Set owner"} className="rounded-full hover:ring-2 hover:ring-line">
          <Avatar user={owner ?? null} size={26} />
        </button>
      )}
    >
      {(close) => (
        <div className="menu max-h-[300px] overflow-auto">
          {members.map((m) => (
            <MenuItem key={m.id} active={m.id === owner?.id} icon={<Avatar user={m} size={18} />} onClick={() => { close(); onPick(m.id); }}>
              {m.name}
            </MenuItem>
          ))}
          {owner && (
            <>
              <MenuDivider />
              <MenuItem onClick={() => { close(); onPick(null); }}>Remove owner</MenuItem>
            </>
          )}
        </div>
      )}
    </Dropdown>
  );
}

/** Inline "current value" editor per target kind. */
function ValueEditor({ goal, onSave, ro }: { goal: Goal; onSave: (g: Goal) => void; ro: boolean }) {
  const t = goal.target;
  const initial = String(t.current ?? (t.kind === "number" ? t.start ?? 0 : 0));
  const [v, setV] = useState(initial);
  useEffect(() => setV(initial), [initial]);
  const commit = () => {
    const n = parseFloat(v);
    if (!isFinite(n)) return setV(initial);
    if (String(n) !== initial) onSave({ ...goal, target: { ...t, current: n } });
  };
  if (t.kind === "items")
    return t.boardId ? (
      <Link to={`/boards/${t.boardId}`} className="text-xs text-primary inline-flex items-center gap-1 hover:underline">
        Items done on board <ExternalLink size={11} />
      </Link>
    ) : (
      <span className="text-xs text-fg-3">No board linked</span>
    );
  if (t.kind === "boolean")
    return (
      <label className={cn("inline-flex items-center gap-2 text-sm", !ro && "cursor-pointer")}>
        <input type="checkbox" className="w-4 h-4 accent-[#00c875]" checked={!!t.current} disabled={ro} onChange={(e) => onSave({ ...goal, target: { ...t, current: e.target.checked ? 1 : 0 } })} />
        {t.current ? "Achieved" : "Not yet"}
      </label>
    );
  return (
    <span className="inline-flex items-center gap-1.5 text-sm">
      <input
        type="number"
        className="input h-7 w-20 px-2 text-sm tabular-nums"
        value={v}
        disabled={ro}
        aria-label={`Current value of ${goal.title}`}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") setV(initial);
        }}
      />
      <span className="text-xs text-fg-3 truncate">{t.kind === "percent" ? "%" : `/ ${t.target ?? 0}${t.unit ? ` ${t.unit}` : ""}`}</span>
    </span>
  );
}

// ---------------------------------------------------------------------------------------------
// Create / edit modal
// ---------------------------------------------------------------------------------------------

function GoalModal({
  wsId,
  goal,
  parentId,
  objectives,
  members,
  boards,
  meId,
  onClose,
  onSaved,
}: {
  wsId: string;
  goal?: Goal;
  parentId: string | null;
  objectives: Goal[];
  members: Member[];
  boards: { id: string; name: string; icon?: string | null }[];
  meId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t0 = goal?.target ?? { kind: "number" as Kind, start: 0, target: 100, current: 0 };
  const [title, setTitle] = useState(goal?.title ?? "");
  const [description, setDescription] = useState(goal?.description ?? "");
  const [parent, setParent] = useState<string | null>(parentId);
  const [owner, setOwner] = useState<string | null>(goal ? goal.owner_id : meId ?? null);
  const [due, setDue] = useState(goal?.due_date ?? "");
  const [status, setStatus] = useState<Status>(goal?.status ?? "on_track");
  const [kind, setKind] = useState<Kind>(t0.kind);
  const [start, setStart] = useState(String(t0.start ?? 0));
  const [target, setTarget] = useState(String(t0.target ?? 100));
  const [current, setCurrent] = useState(String(t0.current ?? 0));
  const [unit, setUnit] = useState(t0.unit ?? "");
  const [boardId, setBoardId] = useState(t0.boardId ?? "");
  const [statusColumnId, setStatusColumnId] = useState(t0.statusColumnId ?? "");
  const [statusCols, setStatusCols] = useState<Column[] | null>(null);
  const [busy, setBusy] = useState(false);
  const isKR = !!parent;

  useEffect(() => {
    if (kind !== "items" || !boardId) return setStatusCols(null);
    let alive = true;
    setStatusCols(null);
    api
      .get<BoardBundle>(`/boards/${boardId}`)
      .then((b) => {
        if (!alive) return;
        const cols = b.columns.filter((c) => c.type === "status" && !c.is_subitem).sort((a, c) => a.position - c.position);
        setStatusCols(cols);
        setStatusColumnId((cur) => (cols.some((c) => c.id === cur) ? cur : cols[0]?.id ?? ""));
      })
      .catch(() => alive && setStatusCols([]));
    return () => {
      alive = false;
    };
  }, [kind, boardId]);

  const num = (s: string, d: number) => (isFinite(parseFloat(s)) ? parseFloat(s) : d);
  const buildTarget = (): Goal["target"] => {
    switch (kind) {
      case "number":
        return { kind, start: num(start, 0), target: num(target, 100), current: num(current, num(start, 0)), unit: unit.trim() || undefined };
      case "percent":
        return { kind, start: 0, target: 100, current: Math.max(0, Math.min(100, num(current, 0))) };
      case "boolean":
        return { kind, current: num(current, 0) ? 1 : 0 };
      case "items":
        return { kind, boardId: boardId || undefined, statusColumnId: statusColumnId || undefined };
    }
  };

  const valid = title.trim().length > 0 && (kind !== "items" || !!boardId) && (kind !== "number" || num(target, 0) !== num(start, 0));

  const submit = async () => {
    if (!valid) return;
    setBusy(true);
    const body = { title: title.trim(), description: description.trim() || null, parentId: parent, ownerId: owner, dueDate: due || null, target: buildTarget(), status };
    try {
      if (goal) await api.patch(`/goals/${goal.id}`, body);
      else await api.post(`/workspaces/${wsId}/goals`, body);
      onSaved();
    } catch (e) {
      toastError(e);
      setBusy(false);
    }
  };

  const parentOptions = objectives.filter((o) => o.id !== goal?.id);

  return (
    <Modal
      open
      onClose={onClose}
      width={580}
      title={goal ? (isKR ? "Edit key result" : "Edit objective") : isKR ? "New key result" : "New objective"}
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={submit} disabled={!valid || busy}>
            {goal ? "Save" : "Create"}
          </button>
        </>
      }
    >
      <form
        className="space-y-4 pt-1"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="block">
          <span className="label">Title</span>
          <input autoFocus className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={isKR ? "e.g. Reach 1,000 weekly active users" : "e.g. Delight our customers"} />
        </label>
        <label className="block">
          <span className="label">Description</span>
          <textarea className="input min-h-[64px]" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Why does this matter?" />
        </label>

        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="label">Parent objective</span>
            <select className="input" value={parent ?? ""} onChange={(e) => setParent(e.target.value || null)}>
              <option value="">None (top-level objective)</option>
              {parentOptions.map((o) => (
                <option key={o.id} value={o.id}>{o.title}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label">Owner</span>
            <select className="input" value={owner ?? ""} onChange={(e) => setOwner(e.target.value || null)}>
              <option value="">No owner</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label">Due date</span>
            <input type="date" className="input" value={due} onChange={(e) => setDue(e.target.value)} />
          </label>
          <div>
            <span className="label">Status</span>
            <div className="flex flex-wrap gap-1">
              {STATUS_ORDER.map((s) => (
                <button type="button" key={s} onClick={() => setStatus(s)} aria-pressed={status === s} className={cn("rounded-full", status === s ? "ring-2 ring-primary ring-offset-1 ring-offset-surface" : "opacity-60 hover:opacity-100")}>
                  <StatusPill status={s} />
                </button>
              ))}
            </div>
          </div>
        </div>

        <div>
          <span className="label">How is progress measured?</span>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {KINDS.map((k) => (
              <button
                type="button"
                key={k.kind}
                onClick={() => setKind(k.kind)}
                aria-pressed={kind === k.kind}
                title={k.hint}
                className={cn("rounded-lg border px-3 py-2 text-left text-sm transition-colors", kind === k.kind ? "border-primary bg-primary-soft text-primary font-medium" : "border-line text-fg-2 hover:bg-hover")}
              >
                {k.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-fg-3 mt-1.5">{KINDS.find((k) => k.kind === kind)?.hint}</p>
          {!goal && !isKR && <p className="text-xs text-fg-3 mt-0.5">Objectives with key results show the average of their key results.</p>}
        </div>

        {kind === "number" && (
          <div className="grid grid-cols-4 gap-3">
            <label className="block">
              <span className="label">Start</span>
              <input type="number" className="input" value={start} onChange={(e) => setStart(e.target.value)} />
            </label>
            <label className="block">
              <span className="label">Current</span>
              <input type="number" className="input" value={current} onChange={(e) => setCurrent(e.target.value)} />
            </label>
            <label className="block">
              <span className="label">Target</span>
              <input type="number" className="input" value={target} onChange={(e) => setTarget(e.target.value)} />
            </label>
            <label className="block">
              <span className="label">Unit</span>
              <input className="input" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="users, $, …" />
            </label>
          </div>
        )}
        {kind === "percent" && (
          <label className="block w-40">
            <span className="label">Current %</span>
            <input type="number" min={0} max={100} className="input" value={current} onChange={(e) => setCurrent(e.target.value)} />
          </label>
        )}
        {kind === "boolean" && (
          <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
            <input type="checkbox" className="w-4 h-4 accent-[#00c875]" checked={num(current, 0) > 0} onChange={(e) => setCurrent(e.target.checked ? "1" : "0")} />
            Already achieved
          </label>
        )}
        {kind === "items" && (
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="label">Board</span>
              <select className="input" value={boardId} onChange={(e) => setBoardId(e.target.value)}>
                <option value="">Choose a board…</option>
                {boards.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.icon ?? "📋"} {b.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="label">Status column</span>
              <select className="input" value={statusColumnId} onChange={(e) => setStatusColumnId(e.target.value)} disabled={!boardId || !statusCols?.length}>
                {!boardId && <option value="">Pick a board first</option>}
                {boardId && statusCols === null && <option value="">Loading…</option>}
                {statusCols?.length === 0 && <option value="">No status columns</option>}
                {statusCols?.map((c) => (
                  <option key={c.id} value={c.id}>{c.title}</option>
                ))}
              </select>
              <span className="block text-[11px] text-fg-3 mt-1">Progress = items whose status is marked "done".</span>
            </label>
          </div>
        )}
        {kind === "number" && num(target, 0) === num(start, 0) && <p className="text-xs text-danger">Target must differ from the start value.</p>}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
