// Advanced filter (AND/OR rule list) and multi-level sort builders for board views.
import { Plus, Trash2, ArrowUpDown } from "lucide-react";
import type { Column, FilterRule, Group, Member } from "../../../shared/types";
import { statusLabel } from "../../../shared/columns";
import { Avatar } from "../ui";

type Op = FilterRule["op"];
const OP_LABEL: Record<string, string> = {
  is: "is",
  is_not: "is not",
  contains: "contains",
  not_contains: "doesn't contain",
  empty: "is empty",
  not_empty: "is not empty",
  gt: "greater than",
  lt: "less than",
  before: "is before",
  after: "is after",
  me: "is me",
};

function opsFor(col: Column | "name" | "group"): Op[] {
  if (col === "name") return ["contains", "not_contains", "is", "is_not"];
  if (col === "group") return ["is", "is_not"];
  switch (col.type) {
    case "status":
    case "dropdown":
    case "tags":
      return ["is", "is_not", "empty", "not_empty"];
    case "people":
      return ["is", "is_not", "me", "empty", "not_empty"];
    case "numbers":
    case "rating":
    case "formula":
    case "progress":
      return ["is", "gt", "lt", "empty", "not_empty"];
    case "date":
    case "timeline":
    case "creation_log":
    case "last_updated":
      return ["is", "before", "after", "empty", "not_empty"];
    case "checkbox":
      return ["is"];
    default:
      return ["contains", "not_contains", "is", "empty", "not_empty"];
  }
}

const noValue = (op: Op) => op === "empty" || op === "not_empty" || op === "me";

export function FilterBuilder({ columns, groups, members, rules, mode, onChange }: { columns: Column[]; groups: Group[]; members: Member[]; rules: FilterRule[]; mode: "and" | "or"; onChange: (filters: FilterRule[], mode: "and" | "or") => void }) {
  const set = (i: number, p: Partial<FilterRule>) => onChange(rules.map((r, j) => (j === i ? { ...r, ...p } : r)), mode);
  const filterable = columns.filter((c) => !["files", "button", "doc", "time_tracking", "location"].includes(c.type));
  const colOf = (id: string): Column | "name" | "group" => (id === "name" ? "name" : id === "group" ? "group" : columns.find((c) => c.id === id) ?? "name");
  return (
    <div className="menu p-3 w-[640px] max-w-[95vw]">
      <div className="flex items-center justify-between mb-2">
        <div className="font-semibold">Advanced filters</div>
        {rules.length > 0 && <button className="btn-ghost btn-sm" onClick={() => onChange([], mode)}>Clear all</button>}
      </div>
      {rules.length === 0 && <div className="text-sm text-fg-3 py-2">Show only items that match conditions. Add your first filter below.</div>}
      <div className="space-y-2">
        {rules.map((r, i) => {
          const col = colOf(r.columnId);
          const ops = opsFor(col);
          return (
            <div key={i} className="flex items-center gap-2">
              <div className="w-14 text-sm text-fg-2 text-right shrink-0">
                {i === 0 ? "Where" : i === 1 ? (
                  <select className="input h-8 px-1" value={mode} onChange={(e) => onChange(rules, e.target.value as "and" | "or")}>
                    <option value="and">And</option>
                    <option value="or">Or</option>
                  </select>
                ) : mode === "and" ? "And" : "Or"}
              </div>
              <select className="input h-8 w-[150px]" value={r.columnId} onChange={(e) => { const c = colOf(e.target.value); set(i, { columnId: e.target.value, op: opsFor(c)[0], value: undefined }); }}>
                <option value="name">Name</option>
                <option value="group">Group</option>
                {filterable.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
              </select>
              <select className="input h-8 w-[140px]" value={r.op} onChange={(e) => set(i, { op: e.target.value as Op })}>
                {ops.map((o) => <option key={o} value={o}>{OP_LABEL[o]}</option>)}
              </select>
              <div className="flex-1 min-w-0">{!noValue(r.op) && <ValueInput col={col} rule={r} groups={groups} members={members} onChange={(value) => set(i, { value })} />}</div>
              <button className="icon-btn" onClick={() => onChange(rules.filter((_, j) => j !== i), mode)}><Trash2 size={14} /></button>
            </div>
          );
        })}
      </div>
      <button className="btn-ghost btn-sm mt-3 text-primary" onClick={() => onChange([...rules, { columnId: "name", op: "contains", value: "" }], mode)}>
        <Plus size={14} /> New filter
      </button>
    </div>
  );
}

function ValueInput({ col, rule, groups, members, onChange }: { col: Column | "name" | "group"; rule: FilterRule; groups: Group[]; members: Member[]; onChange: (v: unknown) => void }) {
  const multi = (opts: { id: string; label: string; color?: string; avatar?: Member }[]) => {
    const sel = new Set(Array.isArray(rule.value) ? (rule.value as string[]) : rule.value ? [String(rule.value)] : []);
    return (
      <div className="flex flex-wrap gap-1 max-h-[96px] overflow-y-auto">
        {opts.map((o) => (
          <button key={o.id} onClick={() => { const n = new Set(sel); if (n.has(o.id)) n.delete(o.id); else n.add(o.id); onChange([...n]); }} className={`chip h-6 border ${sel.has(o.id) ? "border-primary bg-primary-soft" : "border-line"}`}>
            {o.avatar ? <Avatar user={o.avatar} size={16} /> : o.color ? <span className="w-2.5 h-2.5 rounded-full" style={{ background: o.color }} /> : null}
            {o.label}
          </button>
        ))}
      </div>
    );
  };
  if (col === "group") return multi(groups.map((g) => ({ id: g.id, label: g.name, color: g.color })));
  if (col !== "name") {
    if (col.type === "status") return multi([...(col.settings.labels ?? []).map((l) => ({ id: l.id, label: l.label || "(blank)", color: l.color }))]);
    if (col.type === "dropdown" || col.type === "tags") return multi((col.settings.options ?? []).map((o) => ({ id: o.id, label: o.label, color: o.color })));
    if (col.type === "people") return multi(members.map((m) => ({ id: m.id, label: m.name, avatar: m })));
    if (col.type === "checkbox")
      return (
        <select className="input h-8" value={String(rule.value ?? "true")} onChange={(e) => onChange(e.target.value === "true")}>
          <option value="true">Checked</option>
          <option value="false">Unchecked</option>
        </select>
      );
    if (["date", "timeline", "creation_log", "last_updated"].includes(col.type)) {
      const v = String(rule.value ?? "");
      const token = ["today", "tomorrow", "yesterday", "next_week"].includes(v);
      return (
        <div className="flex gap-1">
          <select className="input h-8 w-[120px]" value={token ? v : "exact"} onChange={(e) => onChange(e.target.value === "exact" ? "" : e.target.value)}>
            <option value="today">Today</option>
            <option value="tomorrow">Tomorrow</option>
            <option value="yesterday">Yesterday</option>
            <option value="next_week">In a week</option>
            <option value="exact">Exact date</option>
          </select>
          {!token && <input type="date" className="input h-8" value={v} onChange={(e) => onChange(e.target.value)} />}
        </div>
      );
    }
    if (["numbers", "rating", "formula", "progress"].includes(col.type)) return <input type="number" className="input h-8" value={String(rule.value ?? "")} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />;
  }
  return <input className="input h-8" placeholder="Value" value={String(rule.value ?? "")} onChange={(e) => onChange(e.target.value)} />;
}

export function SortBuilder({ columns, sort, onChange }: { columns: Column[]; sort: { columnId: string; dir: "asc" | "desc" }[]; onChange: (s: { columnId: string; dir: "asc" | "desc" }[]) => void }) {
  const set = (i: number, p: Partial<{ columnId: string; dir: "asc" | "desc" }>) => onChange(sort.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <div className="menu p-3 w-[440px]">
      <div className="font-semibold mb-2 flex items-center gap-1.5"><ArrowUpDown size={14} /> Sort by</div>
      {sort.length === 0 && <div className="text-sm text-fg-3 pb-2">Items keep their manual order until you add a sort.</div>}
      <div className="space-y-2">
        {sort.map((s, i) => (
          <div key={i} className="flex items-center gap-2">
            <span className="text-xs text-fg-3 w-10">{i === 0 ? "Sort" : "then"}</span>
            <select className="input h-8 flex-1" value={s.columnId} onChange={(e) => set(i, { columnId: e.target.value })}>
              <option value="name">Name</option>
              {columns.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
            <select className="input h-8 w-[130px]" value={s.dir} onChange={(e) => set(i, { dir: e.target.value as "asc" | "desc" })}>
              <option value="asc">Ascending</option>
              <option value="desc">Descending</option>
            </select>
            <button className="icon-btn" onClick={() => onChange(sort.filter((_, j) => j !== i))}><Trash2 size={14} /></button>
          </div>
        ))}
      </div>
      <button className="btn-ghost btn-sm mt-3 text-primary" onClick={() => onChange([...sort, { columnId: columns[0]?.id ?? "name", dir: "asc" }])}>
        <Plus size={14} /> Add sort
      </button>
    </div>
  );
}

// re-exported for convenience in other filter UIs
export { statusLabel };
