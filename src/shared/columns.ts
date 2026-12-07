// Column type catalogue + value helpers shared by worker (automations, search, export, AI)
// and client (rendering, filters, sorting, summaries).
import type {
  Column,
  ColumnSettings,
  ColumnType,
  FilterRule,
  Item,
  StatusLabel,
  ID,
} from "./types";

export const PALETTE = [
  "#00c875", // green
  "#fdab3d", // orange
  "#df2f4a", // red
  "#579bfc", // blue
  "#a25ddc", // purple
  "#ffcb00", // yellow
  "#037f4c", // grass
  "#0086c0", // dark blue
  "#ff158a", // pink
  "#9cd326", // lime
  "#784bd1", // dark purple
  "#ff642e", // dark orange
  "#66ccff", // light blue
  "#bb3354", // berry
  "#7f5347", // brown
  "#c4c4c4", // grey (default)
  "#333333",
  "#175a63",
  "#faa1f1",
  "#ffadad",
];

export const GROUP_COLORS = ["#579bfc", "#a25ddc", "#00c875", "#fdab3d", "#df2f4a", "#ff158a", "#037f4c", "#0086c0", "#784bd1", "#ff642e"];

export const DEFAULT_STATUS_LABELS: StatusLabel[] = [
  { id: "working", label: "Working on it", color: "#fdab3d" },
  { id: "done", label: "Done", color: "#00c875", done: true },
  { id: "stuck", label: "Stuck", color: "#df2f4a" },
  { id: "todo", label: "Not started", color: "#c4c4c4" },
];

export const PRIORITY_LABELS: StatusLabel[] = [
  { id: "critical", label: "Critical ⚠️", color: "#333333" },
  { id: "high", label: "High", color: "#401694" },
  { id: "medium", label: "Medium", color: "#5559df" },
  { id: "low", label: "Low", color: "#579bfc" },
];

export interface ColumnTypeDef {
  type: ColumnType;
  label: string;
  icon: string; // lucide icon name
  description: string;
  defaultWidth: number;
  defaultSettings?: () => ColumnSettings;
  computed?: boolean; // value derived, not editable
  category: "essentials" | "people" | "time" | "text" | "numbers" | "connect" | "other";
}

export const COLUMN_TYPES: ColumnTypeDef[] = [
  { type: "status", label: "Status", icon: "CircleDot", description: "Track progress with coloured labels", defaultWidth: 150, category: "essentials", defaultSettings: () => ({ labels: DEFAULT_STATUS_LABELS.map((l) => ({ ...l })) }) },
  { type: "people", label: "People", icon: "Users", description: "Assign owners and collaborators", defaultWidth: 130, category: "people", defaultSettings: () => ({ multiple: true }) },
  { type: "date", label: "Date", icon: "Calendar", description: "Due dates and deadlines", defaultWidth: 130, category: "time" },
  { type: "timeline", label: "Timeline", icon: "GanttChart", description: "Start and end dates", defaultWidth: 170, category: "time" },
  { type: "text", label: "Text", icon: "Type", description: "Short free text", defaultWidth: 160, category: "text" },
  { type: "long_text", label: "Long text", icon: "AlignLeft", description: "Paragraphs and notes", defaultWidth: 200, category: "text" },
  { type: "numbers", label: "Numbers", icon: "Hash", description: "Budgets, estimates, quantities", defaultWidth: 120, category: "numbers", defaultSettings: () => ({ summary: "sum", decimals: 0 }) },
  { type: "dropdown", label: "Dropdown", icon: "ChevronDownSquare", description: "Pick one or more options", defaultWidth: 160, category: "essentials", defaultSettings: () => ({ options: [] }) },
  { type: "tags", label: "Tags", icon: "Tag", description: "Free-form labels shared across items", defaultWidth: 160, category: "essentials", defaultSettings: () => ({ options: [] }) },
  { type: "checkbox", label: "Checkbox", icon: "CheckSquare", description: "Simple yes/no", defaultWidth: 90, category: "essentials" },
  { type: "progress", label: "Progress", icon: "BatteryMedium", description: "Rolls up status columns into a % bar", defaultWidth: 150, category: "numbers", computed: true, defaultSettings: () => ({ statusColumnIds: [] }) },
  { type: "formula", label: "Formula", icon: "Sigma", description: "Calculate from other columns", defaultWidth: 140, category: "numbers", computed: true, defaultSettings: () => ({ formula: "" }) },
  { type: "rating", label: "Rating", icon: "Star", description: "1–5 star rating", defaultWidth: 120, category: "numbers", defaultSettings: () => ({ max: 5 }) },
  { type: "link", label: "Link", icon: "Link", description: "URL with display text", defaultWidth: 160, category: "text" },
  { type: "email", label: "Email", icon: "Mail", description: "Email address", defaultWidth: 170, category: "text" },
  { type: "phone", label: "Phone", icon: "Phone", description: "Phone number", defaultWidth: 140, category: "text" },
  { type: "files", label: "Files", icon: "Paperclip", description: "Attach files (stored in R2)", defaultWidth: 130, category: "essentials" },
  { type: "time_tracking", label: "Time tracking", icon: "Timer", description: "Start/stop timer per item", defaultWidth: 140, category: "time" },
  { type: "board_relation", label: "Connect boards", icon: "Cable", description: "Link items across boards", defaultWidth: 180, category: "connect", defaultSettings: () => ({ boardIds: [] }) },
  { type: "mirror", label: "Mirror", icon: "Copy", description: "Show a column from connected items", defaultWidth: 160, category: "connect", computed: true },
  { type: "dependency", label: "Dependency", icon: "GitBranch", description: "Items that must finish first", defaultWidth: 160, category: "connect" },
  { type: "location", label: "Location", icon: "MapPin", description: "Address / place", defaultWidth: 170, category: "other" },
  { type: "color", label: "Color", icon: "Palette", description: "Colour picker", defaultWidth: 100, category: "other" },
  { type: "vote", label: "Vote", icon: "ThumbsUp", description: "Let the team upvote", defaultWidth: 100, category: "people" },
  { type: "creation_log", label: "Creation log", icon: "FilePlus", description: "Who created the item and when", defaultWidth: 160, category: "other", computed: true },
  { type: "last_updated", label: "Last updated", icon: "History", description: "When the item last changed", defaultWidth: 150, category: "other", computed: true },
  { type: "item_id", label: "Item ID", icon: "Fingerprint", description: "Unique item identifier", defaultWidth: 120, category: "other", computed: true },
];

export const COLUMN_TYPE_MAP: Record<string, ColumnTypeDef> = Object.fromEntries(COLUMN_TYPES.map((c) => [c.type, c]));

export function isComputed(type: ColumnType) {
  return !!COLUMN_TYPE_MAP[type]?.computed;
}

// ---- Value helpers -------------------------------------------------------

export interface ValueContext {
  users?: Record<ID, { name: string }>;
  related?: Record<ID, { name: string; vals: Record<string, unknown> }>;
  columns?: Column[];
  relatedColumns?: Column[];
  now?: number;
}

export function statusLabel(col: Column, v: unknown): StatusLabel | undefined {
  const id = (v as { label?: string } | null)?.label;
  if (!id) return undefined;
  return col.settings.labels?.find((l) => l.id === id);
}

export function optionLabels(col: Column, v: unknown) {
  const ids = (v as { ids?: string[] } | null)?.ids ?? [];
  return ids.map((id) => col.settings.options?.find((o) => o.id === id)).filter(Boolean) as { id: string; label: string; color?: string }[];
}

export function isEmptyValue(col: Column, v: unknown, item?: Item): boolean {
  if (col.type === "creation_log" || col.type === "last_updated" || col.type === "item_id") return false;
  if (v === null || v === undefined || v === "") return true;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("ids" in o) return !(o.ids as unknown[])?.length;
    if ("label" in o) return !o.label;
    if ("date" in o) return !o.date;
    if ("from" in o) return !o.from;
    if ("url" in o) return !o.url;
    if ("checked" in o) return !o.checked;
    if ("total" in o) return !(o.total as number) && !o.running;
    if ("address" in o) return !o.address;
  }
  void item;
  return false;
}

export function numericValue(col: Column, v: unknown, item?: Item, ctx?: ValueContext): number | null {
  switch (col.type) {
    case "numbers":
    case "rating": {
      const n = typeof v === "number" ? v : parseFloat(String(v ?? ""));
      return isFinite(n) ? n : null;
    }
    case "checkbox":
      return (v as { checked?: boolean } | null)?.checked ? 1 : 0;
    case "time_tracking": {
      const t = v as { total?: number; running?: boolean; startedAt?: number } | null;
      if (!t) return null;
      return (t.total ?? 0) + (t.running && t.startedAt ? ((ctx?.now ?? Date.now()) - t.startedAt) / 1000 : 0);
    }
    case "vote":
      return ((v as { ids?: string[] } | null)?.ids ?? []).length;
    case "formula":
    case "progress":
      return typeof v === "number" ? v : null;
    default:
      void item;
      return null;
  }
}

export function formatDuration(sec: number) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** Plain-text rendering of a value — used for search, CSV export, AI context, automations templating. */
export function valueToText(col: Column, v: unknown, item?: Item, ctx: ValueContext = {}): string {
  if (col.type === "item_id") return item?.id ?? "";
  if (col.type === "creation_log") return item ? new Date(item.created_at).toISOString().slice(0, 10) : "";
  if (col.type === "last_updated") return item ? new Date(item.updated_at).toISOString().slice(0, 16).replace("T", " ") : "";
  if (v === null || v === undefined) return "";
  switch (col.type) {
    case "text":
    case "long_text":
    case "email":
    case "phone":
    case "color":
      return String(v);
    case "numbers": {
      const n = numericValue(col, v);
      if (n === null) return "";
      const s = n.toFixed(col.settings.decimals ?? 0);
      const unit = col.settings.unit ?? "";
      return unit ? (col.settings.unitPosition === "left" ? unit + s : s + " " + unit) : s;
    }
    case "rating":
      return String(v);
    case "formula":
    case "progress":
      return typeof v === "number" ? (col.type === "progress" ? `${Math.round(v)}%` : String(Math.round(v * 100) / 100)) : String(v);
    case "status":
      return statusLabel(col, v)?.label ?? "";
    case "dropdown":
    case "tags":
      return optionLabels(col, v).map((o) => o.label).join(", ");
    case "people":
    case "vote": {
      const ids = (v as { ids?: string[] }).ids ?? [];
      return ids.map((id) => ctx.users?.[id]?.name ?? id).join(", ");
    }
    case "date": {
      const d = v as { date?: string; time?: string };
      return d.date ? d.date + (d.time ? " " + d.time : "") : "";
    }
    case "timeline": {
      const t = v as { from?: string; to?: string };
      return t.from ? `${t.from} → ${t.to ?? t.from}` : "";
    }
    case "checkbox":
      return (v as { checked?: boolean }).checked ? "✓" : "";
    case "link": {
      const l = v as { url?: string; text?: string };
      return l.text || l.url || "";
    }
    case "location":
      return (v as { address?: string }).address ?? "";
    case "time_tracking":
      return formatDuration(numericValue(col, v, item, ctx) ?? 0);
    case "files":
      return `${((v as { ids?: string[] }).ids ?? []).length} file(s)`;
    case "board_relation":
    case "dependency": {
      const ids = (v as { ids?: string[] }).ids ?? [];
      return ids.map((id) => ctx.related?.[id]?.name ?? id).join(", ");
    }
    default:
      return typeof v === "string" ? v : JSON.stringify(v);
  }
}

/** Sort key for a value. */
export function sortKey(col: Column | undefined, item: Item, ctx: ValueContext = {}): string | number {
  if (!col) return item.name.toLowerCase();
  const v = item.vals[col.id];
  switch (col.type) {
    case "numbers":
    case "rating":
    case "formula":
    case "progress":
    case "time_tracking":
    case "vote":
    case "checkbox":
      return numericValue(col, v, item, ctx) ?? -Infinity;
    case "status": {
      const idx = col.settings.labels?.findIndex((l) => l.id === (v as { label?: string } | null)?.label) ?? -1;
      return idx < 0 ? 999 : idx;
    }
    case "date":
      return (v as { date?: string } | null)?.date ?? "9999";
    case "timeline":
      return (v as { from?: string } | null)?.from ?? "9999";
    case "creation_log":
      return item.created_at;
    case "last_updated":
      return item.updated_at;
    default:
      return valueToText(col, v, item, ctx).toLowerCase();
  }
}

function todayISO(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

function resolveDateToken(value: unknown, now = Date.now()): string {
  const s = String(value ?? "");
  const DAY = 86400000;
  if (s === "today") return todayISO(now);
  if (s === "tomorrow") return todayISO(now + DAY);
  if (s === "yesterday") return todayISO(now - DAY);
  if (s === "next_week") return todayISO(now + 7 * DAY);
  return s;
}

/** Evaluate one filter rule against an item. Shared by views, dashboards and automation conditions. */
export function matchRule(rule: FilterRule, item: Item, columns: Column[], meId?: ID, ctx: ValueContext = {}): boolean {
  if (rule.columnId === "name") {
    const name = item.name.toLowerCase();
    const q = String(rule.value ?? "").toLowerCase();
    if (rule.op === "contains") return name.includes(q);
    if (rule.op === "not_contains") return !name.includes(q);
    if (rule.op === "is") return name === q;
    if (rule.op === "is_not") return name !== q;
    return true;
  }
  if (rule.columnId === "group") {
    const vals = Array.isArray(rule.value) ? (rule.value as string[]) : [String(rule.value)];
    return rule.op === "is_not" ? !vals.includes(item.group_id) : vals.includes(item.group_id);
  }
  const col = columns.find((c) => c.id === rule.columnId);
  if (!col) return true;
  const v = item.vals[col.id];
  const empty = isEmptyValue(col, v, item);
  switch (rule.op) {
    case "empty":
      return empty;
    case "not_empty":
      return !empty;
    case "me": {
      const ids = (v as { ids?: string[] } | null)?.ids ?? [];
      return !!meId && ids.includes(meId);
    }
  }
  // set-style comparisons
  const ruleVals = (Array.isArray(rule.value) ? rule.value : rule.value === undefined ? [] : [rule.value]).map(String);
  const itemKeys: string[] = (() => {
    switch (col.type) {
      case "status":
        return [(v as { label?: string } | null)?.label ?? ""];
      case "people":
      case "dropdown":
      case "tags":
      case "board_relation":
      case "dependency":
      case "vote":
        return (v as { ids?: string[] } | null)?.ids ?? [];
      case "checkbox":
        return [(v as { checked?: boolean } | null)?.checked ? "true" : "false"];
      default:
        return [valueToText(col, v, item, ctx).toLowerCase()];
    }
  })();
  const resolvedRuleVals = ruleVals.map((r) => (r === "__me__" && meId ? meId : r));
  switch (rule.op) {
    case "is":
      if (["text", "long_text", "email", "phone", "link", "location"].includes(col.type))
        return resolvedRuleVals.some((r) => itemKeys[0] === r.toLowerCase());
      return resolvedRuleVals.length === 0 || resolvedRuleVals.some((r) => itemKeys.includes(r));
    case "is_not":
      if (["text", "long_text", "email", "phone", "link", "location"].includes(col.type))
        return !resolvedRuleVals.some((r) => itemKeys[0] === r.toLowerCase());
      return !resolvedRuleVals.some((r) => itemKeys.includes(r));
    case "contains":
      return valueToText(col, v, item, ctx).toLowerCase().includes(String(rule.value ?? "").toLowerCase());
    case "not_contains":
      return !valueToText(col, v, item, ctx).toLowerCase().includes(String(rule.value ?? "").toLowerCase());
    case "gt":
    case "lt": {
      const n = numericValue(col, v, item, ctx);
      const target = parseFloat(String(rule.value));
      if (n === null || !isFinite(target)) return false;
      return rule.op === "gt" ? n > target : n < target;
    }
    case "before":
    case "after": {
      const d = col.type === "timeline" ? (v as { to?: string } | null)?.to : (v as { date?: string } | null)?.date;
      if (!d) return false;
      const target = resolveDateToken(rule.value, ctx.now);
      return rule.op === "before" ? d < target : d > target;
    }
  }
  return true;
}

export function matchFilters(item: Item, rules: FilterRule[] | undefined, mode: "and" | "or" = "and", columns: Column[], meId?: ID, ctx?: ValueContext) {
  if (!rules?.length) return true;
  return mode === "or" ? rules.some((r) => matchRule(r, item, columns, meId, ctx)) : rules.every((r) => matchRule(r, item, columns, meId, ctx));
}

export function newId(prefix = "", len = 12): string {
  const alphabet = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let s = "";
  for (const b of bytes) s += alphabet[b % alphabet.length];
  return prefix + s;
}

export function isOverdue(col: Column, v: unknown, item: Item, columns: Column[], now = Date.now()) {
  if (col.type !== "date" && col.type !== "timeline") return false;
  const d = col.type === "date" ? (v as { date?: string } | null)?.date : (v as { to?: string } | null)?.to;
  if (!d) return false;
  if (d >= todayISO(now)) return false;
  // not overdue if any status column marks the item done
  const done = columns.some((c) => c.type === "status" && statusLabel(c, item.vals[c.id])?.done);
  return !done;
}
