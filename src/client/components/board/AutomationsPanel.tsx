// Board automations: list, monday-style sentence builder, one-click recipes, AI "describe it" and run log.
// Semantics mirror src/worker/lib/automations.ts exactly (trigger matching, action params, UTC hours).
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import {
  AlertCircle, ArrowDown, ArrowLeft, ArrowUp, CheckCircle2, Clock, Loader2, MinusCircle, Pencil, Play, Plus, RefreshCw, Sparkles, Trash2, Workflow, X, Zap,
} from "lucide-react";
import type {
  ActionType, Automation, AutomationAction, AutomationCondition, AutomationTrigger, Column, ColumnType, FilterRule, Group, Member, TriggerType,
} from "../../../shared/types";
import { COLUMN_TYPE_MAP, isComputed } from "../../../shared/columns";
import { useBoardCtx } from "../../lib/board";
import { useApp } from "../../lib/app";
import { useCellEnv } from "../../cells/useCellEnv";
import { OptionsEditor, PeoplePicker, StatusEditor } from "../../cells/Cell";
import type { CellEnv } from "../../cells/Cell";
import { api } from "../../lib/api";
import { toast, toastError } from "../../lib/toast";
import { cn, textOn, timeAgo } from "../../lib/util";
import { Avatar, Dropdown, EmptyState, Icon, MenuDivider, MenuLabel, Spinner, Switch, Tabs, confirmDialog } from "../ui";

// ---------------------------------------------------------------------------
// Types & board context helpers
// ---------------------------------------------------------------------------

export interface Draft {
  id?: string;
  name: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  conditions: AutomationCondition[];
  actions: AutomationAction[];
}

interface Run {
  id: string;
  automation_id: string;
  item_id: string | null;
  status: "queued" | "running" | "success" | "failed" | "skipped" | string;
  detail: string | null;
  created_at: number;
  finished_at: number | null;
  automation_name: string;
  item_name: string | null;
}

interface Ctx {
  columns: Column[];
  groups: Group[];
  members: Member[];
  col: (id?: string) => Column | undefined;
  group: (id?: string) => Group | undefined;
  user: (id?: string) => Member | undefined;
  ofType: (...types: ColumnType[]) => Column[];
  boardName: string;
  meId?: string;
}

const CREATOR = "__creator__";

function useCtx(): Ctx {
  const b = useBoardCtx();
  const { me } = useApp();
  return useMemo(() => {
    const columns = b.derived.columns.filter((c) => !c.is_subitem);
    const groups = b.derived.groups;
    const members = b.bundle.members;
    return {
      columns,
      groups,
      members,
      col: (id) => columns.find((c) => c.id === id),
      group: (id) => groups.find((g) => g.id === id),
      user: (id) => members.find((m) => m.id === id),
      ofType: (...types) => columns.filter((c) => types.includes(c.type)),
      boardName: b.bundle.board.name,
      meId: me?.id,
    };
  }, [b.derived.columns, b.derived.groups, b.bundle.members, b.bundle.board.name, me?.id]);
}

// ---------------------------------------------------------------------------
// Catalogues
// ---------------------------------------------------------------------------

const TRIGGERS: { type: TriggerType; label: string; icon: string; needs?: ColumnType[] }[] = [
  { type: "status_changed", label: "Status changes", icon: "CircleDot", needs: ["status"] },
  { type: "item_created", label: "Item is created", icon: "PlusSquare" },
  { type: "column_changed", label: "Column changes", icon: "PenLine" },
  { type: "person_assigned", label: "Person is assigned", icon: "UserPlus", needs: ["people"] },
  { type: "item_moved_to_group", label: "Item moves to group", icon: "MoveRight" },
  { type: "date_arrives", label: "Date arrives", icon: "CalendarClock", needs: ["date", "timeline"] },
  { type: "recurring", label: "Every time period", icon: "Repeat" },
  { type: "update_created", label: "Update is posted", icon: "MessageSquare" },
  { type: "subitem_created", label: "Subitem is created", icon: "ListTree" },
  { type: "form_submitted", label: "Form is submitted", icon: "ClipboardList" },
];

const SETTABLE: ColumnType[] = ["text", "long_text", "numbers", "date", "timeline", "dropdown", "tags", "checkbox", "link", "email", "phone", "rating", "location", "color"];
const AI_FILLABLE: ColumnType[] = ["text", "long_text", "status", "dropdown", "tags", "numbers", "rating", "date", "email", "phone", "link", "location"];

const ACTIONS: { type: ActionType; label: string; icon: string; needs?: ColumnType[]; noItem?: boolean; group: string }[] = [
  { type: "notify", label: "Notify", icon: "Bell", noItem: true, group: "Communicate" },
  { type: "send_email", label: "Send an email", icon: "Mail", noItem: true, group: "Communicate" },
  { type: "create_update", label: "Post an update", icon: "MessageSquare", group: "Communicate" },
  { type: "webhook", label: "Send a webhook", icon: "Webhook", noItem: true, group: "Communicate" },
  { type: "set_status", label: "Change status", icon: "CircleDot", needs: ["status"], group: "Update item" },
  { type: "set_column", label: "Set a column value", icon: "PenLine", needs: SETTABLE, group: "Update item" },
  { type: "assign_person", label: "Assign people", icon: "UserPlus", needs: ["people"], group: "Update item" },
  { type: "set_date_today", label: "Set date to today", icon: "CalendarCheck", needs: ["date"], group: "Update item" },
  { type: "clear_column", label: "Clear a column", icon: "Eraser", group: "Update item" },
  { type: "ai_fill", label: "Fill with AI", icon: "Sparkles", needs: AI_FILLABLE, group: "Update item" },
  { type: "move_to_group", label: "Move to group", icon: "MoveRight", group: "Organise" },
  { type: "create_item", label: "Create an item", icon: "PlusSquare", noItem: true, group: "Organise" },
  { type: "create_subitem", label: "Create a subitem", icon: "ListTree", group: "Organise" },
  { type: "duplicate_item", label: "Duplicate item", icon: "Copy", group: "Organise" },
  { type: "archive_item", label: "Archive item", icon: "Archive", group: "Organise" },
  { type: "delete_item", label: "Delete item", icon: "Trash2", group: "Organise" },
  { type: "wait", label: "Wait", icon: "Hourglass", noItem: true, group: "Flow" },
];
const ACTION_DEF = Object.fromEntries(ACTIONS.map((a) => [a.type, a])) as Record<ActionType, (typeof ACTIONS)[number]>;

const OP_LABEL: Record<FilterRule["op"], string> = {
  is: "is",
  is_not: "is not",
  contains: "contains",
  not_contains: "doesn't contain",
  empty: "is empty",
  not_empty: "is not empty",
  gt: "is greater than",
  lt: "is less than",
  before: "is before",
  after: "is after",
  me: "is me",
};
const NO_VALUE_OPS: FilterRule["op"][] = ["empty", "not_empty"];

function opsFor(columnId: string, col?: Column): FilterRule["op"][] {
  if (columnId === "name") return ["contains", "not_contains", "is"];
  if (columnId === "group") return ["is", "is_not"];
  switch (col?.type) {
    case "status":
    case "dropdown":
    case "tags":
    case "people":
      return ["is", "is_not", "empty", "not_empty"];
    case "numbers":
    case "rating":
      return ["gt", "lt", "empty", "not_empty"];
    case "date":
    case "timeline":
      return ["before", "after", "empty", "not_empty"];
    case "checkbox":
      return ["is"];
    default:
      return ["contains", "not_contains", "is", "is_not", "empty", "not_empty"];
  }
}

const DATE_TOKENS: { id: string; label: string }[] = [
  { id: "today", label: "today" },
  { id: "tomorrow", label: "tomorrow" },
  { id: "yesterday", label: "yesterday" },
  { id: "next_week", label: "one week from now" },
];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const EVERY_LABEL: Record<NonNullable<AutomationTrigger["every"]>, string> = { day: "day", weekday: "weekday", week: "week", month: "month" };

const fmtHour = (h = 8) => `${((h + 11) % 12) + 1}:00 ${h < 12 ? "AM" : "PM"} UTC`;
const localHour = (utcHour: number) => {
  const d = new Date();
  d.setUTCHours(utcHour, 0, 0, 0);
  return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
};
const ordinal = (n: number) => `${n}${["th", "st", "nd", "rd"][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10 < 4 ? n % 10 : 0]}`;

function fmtWait(min = 0) {
  if (min && min % 1440 === 0) return `${min / 1440} day${min === 1440 ? "" : "s"}`;
  if (min && min % 60 === 0) return `${min / 60} hour${min === 60 ? "" : "s"}`;
  return `${min} minute${min === 1 ? "" : "s"}`;
}

function fmtOffset(o = 0) {
  if (!o) return "on the day";
  const n = Math.abs(o);
  return `${n} day${n === 1 ? "" : "s"} ${o < 0 ? "before" : "after"}`;
}

// ---------------------------------------------------------------------------
// Human-readable descriptions
// ---------------------------------------------------------------------------

function labelName(col: Column | undefined, id: unknown) {
  if (!col || id === undefined || id === null || id === "") return undefined;
  return col.settings.labels?.find((l) => l.id === id)?.label ?? String(id);
}

function fmtColumnValue(col: Column | undefined, v: unknown, ctx: Ctx): string {
  if (v === undefined || v === null || v === "") return "empty";
  if (!col) return String(v);
  switch (col.type) {
    case "status":
      return labelName(col, typeof v === "object" ? (v as { label?: string }).label : v) ?? "";
    case "dropdown":
    case "tags": {
      const ids = Array.isArray(v) ? (v as string[]) : (v as { ids?: string[] }).ids ?? [String(v)];
      return ids.map((id) => col.settings.options?.find((o) => o.id === id)?.label ?? id).join(", ") || "nothing";
    }
    case "people": {
      const ids = Array.isArray(v) ? (v as string[]) : typeof v === "string" ? [v] : (v as { ids?: string[] }).ids ?? [];
      return ids.map((id) => ctx.user(id)?.name ?? "someone").join(", ");
    }
    case "checkbox":
      return v === true || v === "true" || (v as { checked?: boolean }).checked ? "checked" : "unchecked";
    case "date":
      if (typeof v === "string") return DATE_TOKENS.find((t) => t.id === v)?.label ?? v;
      return (v as { date?: string }).date ?? "";
    case "timeline": {
      const t = v as { from?: string; to?: string };
      return typeof v === "string" ? (DATE_TOKENS.find((x) => x.id === v)?.label ?? v) : `${t.from} → ${t.to}`;
    }
    case "link":
      return typeof v === "string" ? v : (v as { url?: string }).url ?? "";
    default:
      return typeof v === "object" ? JSON.stringify(v) : String(v);
  }
}

function describeTrigger(t: AutomationTrigger, ctx: Ctx): string {
  const c = ctx.col(t.columnId);
  const cn_ = c?.title ?? "a column";
  switch (t.type) {
    case "item_created":
      return `When an item is created${t.groupId ? ` in ${ctx.group(t.groupId)?.name ?? "a group"}` : ""}`;
    case "subitem_created":
      return "When a subitem is created";
    case "form_submitted":
      return "When a form is submitted";
    case "update_created":
      return "When an update is posted";
    case "column_changed":
      return t.columnId ? `When ${cn_} changes` : "When any column changes";
    case "status_changed": {
      const to = labelName(c, t.value);
      const from = labelName(c, t.fromValue);
      return `When ${cn_} changes${from ? ` from ${from}` : ""}${to ? ` to ${to}` : ""}`;
    }
    case "person_assigned":
      return `When ${t.value ? ctx.user(String(t.value))?.name ?? "someone" : "someone"} is assigned to ${t.columnId ? cn_ : "a people column"}`;
    case "item_moved_to_group":
      return `When an item is moved to ${t.groupId ? ctx.group(t.groupId)?.name ?? "a group" : "any group"}`;
    case "date_arrives":
      return `When ${cn_} arrives${t.offsetDays ? ` (${fmtOffset(t.offsetDays)})` : ""} at ${fmtHour(t.hour)}`;
    case "recurring": {
      const every = t.every ?? "day";
      const when = every === "week" ? ` on ${WEEKDAYS[t.weekday ?? 1]}` : every === "month" ? ` on the ${ordinal(t.monthDay ?? 1)}` : "";
      return `Every ${EVERY_LABEL[every]}${when} at ${fmtHour(t.hour)}`;
    }
  }
  return "When something happens";
}

function describeCondition(c: AutomationCondition, ctx: Ctx) {
  const col = ctx.col(c.columnId);
  const name = c.columnId === "name" ? "Name" : c.columnId === "group" ? "Group" : col?.title ?? "a column";
  if (NO_VALUE_OPS.includes(c.op)) return `${name} ${OP_LABEL[c.op]}`;
  if (col?.type === "checkbox") return `${name} is ${fmtColumnValue(col, c.value, ctx)}`;
  const v = c.columnId === "group" ? ctx.group(String(c.value))?.name ?? "a group" : col ? fmtColumnValue(col, c.value, ctx) : String(c.value ?? "…");
  return `${name} ${OP_LABEL[c.op]} ${v}`;
}

function recipients(a: AutomationAction, ctx: Ctx) {
  const parts: string[] = [];
  for (const id of a.userIds ?? []) parts.push(id === CREATOR ? "the item creator" : ctx.user(id)?.name ?? "someone");
  if (a.peopleColumnId) parts.push(`people in ${ctx.col(a.peopleColumnId)?.title ?? "a column"}`);
  return parts.length ? parts.join(", ") : "nobody";
}

function describeAction(a: AutomationAction, ctx: Ctx): string {
  const c = ctx.col(a.columnId);
  const cn_ = c?.title ?? "a column";
  switch (a.type) {
    case "set_status":
      return `set ${cn_} to ${labelName(c, a.value) ?? "…"}`;
    case "set_column":
      return `set ${cn_} to ${fmtColumnValue(c, a.value, ctx)}`;
    case "assign_person":
      return `assign ${recipients({ ...a, peopleColumnId: undefined }, ctx)} to ${cn_}`;
    case "clear_column":
      return `clear ${cn_}`;
    case "set_date_today":
      return `set ${cn_} to today`;
    case "move_to_group":
      return `move item to ${ctx.group(a.groupId)?.name ?? "a group"}`;
    case "move_to_board":
      return "move item to another board";
    case "create_item":
      return `create an item “${a.name || "New item"}”${a.groupId ? ` in ${ctx.group(a.groupId)?.name ?? "a group"}` : ""}`;
    case "create_subitem":
      return `create a subitem “${a.name || "Subitem"}”`;
    case "duplicate_item":
      return "duplicate the item";
    case "archive_item":
      return "archive the item";
    case "delete_item":
      return "delete the item";
    case "notify":
      return `notify ${recipients(a, ctx)}`;
    case "create_update":
      return "post an update";
    case "send_email":
      return `email ${recipients(a, ctx)}`;
    case "webhook":
      return `send a webhook${a.url ? ` to ${a.url.replace(/^https?:\/\//, "").slice(0, 40)}` : ""}`;
    case "ai_fill":
      return `fill ${cn_} with AI`;
    case "wait":
      return `wait ${fmtWait(a.minutes)}`;
  }
  return a.type;
}

export function describeAutomation(a: Pick<Draft, "trigger" | "conditions" | "actions">, ctx: Ctx) {
  const conds = a.conditions?.length ? ` and only if ${a.conditions.map((c) => describeCondition(c, ctx)).join(" and ")}` : "";
  const acts = (a.actions ?? []).map((x) => describeAction(x, ctx));
  return `${describeTrigger(a.trigger, ctx)}${conds}, ${acts.join(", then ")}`;
}

// ---------------------------------------------------------------------------
// Defaults, validation, AI sanitising
// ---------------------------------------------------------------------------

function defaultTrigger(type: TriggerType, ctx: Ctx, prev?: AutomationTrigger): AutomationTrigger {
  const keepCol = (types: ColumnType[]) => {
    const c = ctx.col(prev?.columnId);
    return c && types.includes(c.type) ? c.id : ctx.ofType(...types)[0]?.id;
  };
  switch (type) {
    case "status_changed":
      return { type, columnId: keepCol(["status"]) };
    case "person_assigned":
      return { type, columnId: keepCol(["people"]) };
    case "date_arrives":
      return { type, columnId: keepCol(["date", "timeline"]), offsetDays: 0, hour: 8 };
    case "recurring":
      return { type, every: "week", weekday: 1, hour: 8 };
    case "column_changed":
      return { type };
    default:
      return { type };
  }
}

function defaultAction(type: ActionType, ctx: Ctx, prev?: AutomationAction): AutomationAction {
  const firstOf = (types: ColumnType[]) => {
    const c = ctx.col(prev?.columnId);
    return c && types.includes(c.type) ? c.id : ctx.ofType(...types)[0]?.id;
  };
  switch (type) {
    case "set_status":
      return { type, columnId: firstOf(["status"]) };
    case "set_column":
      return { type, columnId: firstOf(SETTABLE) };
    case "assign_person":
      return { type, columnId: firstOf(["people"]), userIds: [] };
    case "clear_column":
      return { type, columnId: firstOf(ctx.columns.filter((c) => !isComputed(c.type)).map((c) => c.type)) };
    case "set_date_today":
      return { type, columnId: firstOf(["date"]) };
    case "ai_fill":
      return { type, columnId: firstOf(AI_FILLABLE), prompt: "" };
    case "move_to_group":
      return { type, groupId: ctx.groups[ctx.groups.length - 1]?.id };
    case "create_item":
      return { type, name: "New item", groupId: ctx.groups[0]?.id };
    case "create_subitem":
      return { type, name: "Follow up on {item.name}" };
    case "notify": {
      const people = ctx.ofType("people")[0];
      return { type, userIds: people ? [] : [CREATOR], peopleColumnId: people?.id, text: "" };
    }
    case "send_email": {
      const people = ctx.ofType("people")[0];
      return { type, userIds: people ? [] : [CREATOR], peopleColumnId: people?.id, text: "" };
    }
    case "create_update":
      return { type, text: "" };
    case "webhook":
      return { type, url: "https://" };
    case "wait":
      return { type, minutes: 1440 };
    default:
      return { type };
  }
}

function validate(d: Draft, ctx: Ctx): string | null {
  const t = d.trigger;
  const needCol = ["status_changed", "date_arrives"].includes(t.type);
  if (needCol && !ctx.col(t.columnId)) return "Pick a column for the trigger";
  if (t.type === "person_assigned" && t.columnId && !ctx.col(t.columnId)) return "Pick a people column for the trigger";
  if (!d.actions.length) return "Add at least one action";
  if (d.actions.every((a) => a.type === "wait")) return "Add an action after the wait";
  const itemless = t.type === "recurring";
  for (const c of d.conditions) {
    if (c.columnId !== "name" && c.columnId !== "group" && !ctx.col(c.columnId)) return "A condition refers to a missing column";
    if (!NO_VALUE_OPS.includes(c.op) && (c.value === undefined || c.value === "")) return "Fill in every condition value";
  }
  for (const a of d.actions) {
    const def = ACTION_DEF[a.type];
    const label = def?.label ?? a.type;
    if (itemless && def && !def.noItem) return `“${label}” needs an item, so it can't run on a schedule — use “Create an item” or “Notify” instead`;
    if (def?.needs && !ctx.col(a.columnId)) return `Pick a column for “${label}”`;
    if (a.type === "clear_column" && !ctx.col(a.columnId)) return "Pick a column to clear";
    switch (a.type) {
      case "set_status":
        if (!a.value) return "Pick the status to set";
        break;
      case "assign_person":
        if (!a.userIds?.length) return "Pick who to assign";
        break;
      case "move_to_group":
        if (!ctx.group(a.groupId)) return "Pick the group to move to";
        break;
      case "notify":
      case "send_email":
        if (!a.userIds?.length && !a.peopleColumnId) return `Pick who to ${a.type === "notify" ? "notify" : "email"}`;
        if (itemless && !a.userIds?.length) return "Scheduled notifications need specific people (there's no item to read a column from)";
        break;
      case "create_update":
        if (!a.text?.trim()) return "Write the update text";
        break;
      case "webhook":
        if (!/^https:\/\/[^/\s]+\.[^\s]+/.test(a.url ?? "")) return "Webhook URL must start with https://";
        break;
      case "ai_fill":
        if (!a.prompt?.trim()) return "Tell the AI what to fill in";
        break;
      case "wait":
        if (!a.minutes || a.minutes < 1) return "Wait must be at least 1 minute";
        break;
    }
  }
  return null;
}

/** AI drafts sometimes use titles/labels instead of ids — map them back onto this board. */
function sanitize(raw: Partial<Draft>, ctx: Ctx): Draft {
  const colId = (v: unknown) => {
    if (!v) return undefined;
    const s = String(v);
    return (ctx.columns.find((c) => c.id === s) ?? ctx.columns.find((c) => c.title.toLowerCase() === s.toLowerCase()))?.id ?? s;
  };
  const grpId = (v: unknown) => {
    if (!v) return undefined;
    const s = String(v);
    return (ctx.groups.find((g) => g.id === s) ?? ctx.groups.find((g) => g.name.toLowerCase() === s.toLowerCase()))?.id ?? s;
  };
  const labelId = (columnId: string | undefined, v: unknown) => {
    if (v === undefined || v === null || v === "") return undefined;
    const raw = typeof v === "object" ? (v as { label?: string }).label : String(v);
    const col = ctx.col(columnId);
    const l = col?.settings.labels?.find((x) => x.id === raw) ?? col?.settings.labels?.find((x) => x.label.toLowerCase() === String(raw).toLowerCase());
    return l?.id ?? raw;
  };
  const userId = (v: string) => (v === CREATOR ? v : (ctx.members.find((m) => m.id === v) ?? ctx.members.find((m) => m.name.toLowerCase() === v.toLowerCase()))?.id ?? v);

  const t = { ...(raw.trigger ?? { type: "item_created" }) } as AutomationTrigger;
  if (!TRIGGERS.some((x) => x.type === t.type)) t.type = "item_created";
  t.columnId = colId(t.columnId);
  t.groupId = grpId(t.groupId);
  if (t.type === "status_changed") {
    t.value = labelId(t.columnId, t.value);
    t.fromValue = labelId(t.columnId, t.fromValue);
  }
  if (t.type === "person_assigned" && t.value) t.value = userId(String(t.value));
  if ((t.type === "date_arrives" || t.type === "recurring") && t.hour === undefined) t.hour = 8;

  const conditions = (Array.isArray(raw.conditions) ? raw.conditions : [])
    .filter((c): c is AutomationCondition => !!c && typeof c === "object" && "columnId" in c)
    .map((c) => {
      const columnId = c.columnId === "name" || c.columnId === "group" ? c.columnId : colId(c.columnId) ?? c.columnId;
      const col = ctx.col(columnId);
      const op = (Object.keys(OP_LABEL) as FilterRule["op"][]).includes(c.op) ? c.op : "is";
      let value = c.value;
      if (col?.type === "status") value = labelId(columnId, value);
      if (columnId === "group") value = grpId(value);
      return { columnId, op, value };
    });

  const actions = (Array.isArray(raw.actions) ? raw.actions : [])
    .filter((a): a is AutomationAction => !!a && typeof a === "object" && ACTIONS.some((x) => x.type === (a as AutomationAction).type))
    .map((a) => {
      const out: AutomationAction = { ...a, columnId: colId(a.columnId), groupId: grpId(a.groupId), peopleColumnId: colId(a.peopleColumnId) };
      if (a.type === "set_status") out.value = labelId(out.columnId, a.value);
      if (a.userIds) out.userIds = a.userIds.map(String).map(userId);
      if (a.type === "wait") out.minutes = Math.max(1, Math.round(Number(a.minutes) || 60));
      return out;
    });

  return { id: raw.id, name: String(raw.name ?? "").slice(0, 300), enabled: raw.enabled ?? true, trigger: t, conditions, actions };
}

// ---------------------------------------------------------------------------
// Recipes
// ---------------------------------------------------------------------------

interface Recipe {
  id: string;
  icon: string;
  title: (ctx: Ctx) => string;
  build: (ctx: Ctx) => Draft | string; // string = why it can't be used on this board
}

const doneLabel = (c?: Column) => c?.settings.labels?.find((l) => l.done) ?? c?.settings.labels?.find((l) => /done|complete/i.test(l.label));
const stuckLabel = (c?: Column) => c?.settings.labels?.find((l) => /stuck|block/i.test(l.label)) ?? c?.settings.labels?.find((l) => l.color === "#df2f4a");
const startLabel = (c?: Column) => c?.settings.labels?.find((l) => /not started|to ?do|new/i.test(l.label)) ?? c?.settings.labels?.find((l) => !l.done);
const doneGroup = (ctx: Ctx) => ctx.groups.find((g) => /done|complete|closed|finished/i.test(g.name)) ?? ctx.groups[ctx.groups.length - 1];
const draft = (name: string, trigger: AutomationTrigger, actions: AutomationAction[], conditions: AutomationCondition[] = []): Draft => ({ name, enabled: true, trigger, conditions, actions });

const RECIPES: Recipe[] = [
  {
    id: "done-notify-creator",
    icon: "🎉",
    title: (ctx) => `When ${ctx.ofType("status")[0]?.title ?? "status"} changes to ${doneLabel(ctx.ofType("status")[0])?.label ?? "Done"}, notify the item creator`,
    build: (ctx) => {
      const s = ctx.ofType("status")[0];
      if (!s) return "Needs a Status column";
      return draft("Tell the creator when it's done", { type: "status_changed", columnId: s.id, value: doneLabel(s)?.id }, [
        { type: "notify", userIds: [CREATOR], text: "✅ {item.name} is done!" },
      ]);
    },
  },
  {
    id: "done-move-group",
    icon: "📦",
    title: (ctx) => `When ${ctx.ofType("status")[0]?.title ?? "status"} changes to ${doneLabel(ctx.ofType("status")[0])?.label ?? "Done"}, move the item to ${doneGroup(ctx)?.name ?? "a group"}`,
    build: (ctx) => {
      const s = ctx.ofType("status")[0];
      if (!s) return "Needs a Status column";
      if (ctx.groups.length < 2) return "Needs at least two groups";
      return draft("Move finished items", { type: "status_changed", columnId: s.id, value: doneLabel(s)?.id }, [{ type: "move_to_group", groupId: doneGroup(ctx)?.id }]);
    },
  },
  {
    id: "created-assign-creator",
    icon: "🙋",
    title: (ctx) => `When an item is created, assign the creator to ${ctx.ofType("people")[0]?.title ?? "Owner"}`,
    build: (ctx) => {
      const p = ctx.ofType("people")[0];
      if (!p) return "Needs a People column";
      return draft("Creator owns new items", { type: "item_created" }, [{ type: "assign_person", columnId: p.id, userIds: [CREATOR] }]);
    },
  },
  {
    id: "date-not-done-notify",
    icon: "⏰",
    title: (ctx) => `When ${ctx.ofType("date", "timeline")[0]?.title ?? "date"} arrives and status is not ${doneLabel(ctx.ofType("status")[0])?.label ?? "Done"}, notify ${ctx.ofType("people")[0]?.title ?? "the owner"}`,
    build: (ctx) => {
      const d = ctx.ofType("date", "timeline")[0];
      if (!d) return "Needs a Date column";
      const s = ctx.ofType("status")[0];
      const p = ctx.ofType("people")[0];
      const done = doneLabel(s);
      return draft(
        "Overdue reminder",
        { type: "date_arrives", columnId: d.id, offsetDays: 0, hour: 8 },
        [{ type: "notify", peopleColumnId: p?.id, userIds: p ? [] : [CREATOR], text: `⏰ {item.name} is due today${s ? ` and is still {${s.title}}` : ""}` }],
        s && done ? [{ columnId: s.id, op: "is_not", value: done.id }] : [],
      );
    },
  },
  {
    id: "date-before-remind",
    icon: "📅",
    title: (ctx) => `1 day before ${ctx.ofType("date", "timeline")[0]?.title ?? "date"} arrives, remind ${ctx.ofType("people")[0]?.title ?? "the owner"}`,
    build: (ctx) => {
      const d = ctx.ofType("date", "timeline")[0];
      if (!d) return "Needs a Date column";
      const p = ctx.ofType("people")[0];
      return draft("Due tomorrow reminder", { type: "date_arrives", columnId: d.id, offsetDays: -1, hour: 8 }, [
        { type: "notify", peopleColumnId: p?.id, userIds: p ? [] : [CREATOR], text: "Heads up: {item.name} is due tomorrow" },
      ]);
    },
  },
  {
    id: "weekly-create",
    icon: "🔁",
    title: () => "Every Monday at 9am, create an item",
    build: (ctx) => draft("Weekly check-in", { type: "recurring", every: "week", weekday: 1, hour: 9 }, [{ type: "create_item", groupId: ctx.groups[0]?.id, name: "Weekly check-in" }]),
  },
  {
    id: "stuck-wait-notify",
    icon: "🚧",
    title: (ctx) => `When ${ctx.ofType("status")[0]?.title ?? "status"} changes to ${stuckLabel(ctx.ofType("status")[0])?.label ?? "Stuck"}, wait 1 day, then notify ${ctx.ofType("people")[0]?.title ?? "the owner"}`,
    build: (ctx) => {
      const s = ctx.ofType("status")[0];
      if (!s) return "Needs a Status column";
      const st = stuckLabel(s);
      const p = ctx.ofType("people")[0];
      return draft(
        "Follow up on stuck items",
        { type: "status_changed", columnId: s.id, value: st?.id },
        [
          { type: "wait", minutes: 1440 },
          { type: "notify", peopleColumnId: p?.id, userIds: p ? [] : [CREATOR], text: `🚧 {item.name} has been ${st?.label ?? "stuck"} for a day — can we unblock it?` },
        ],
        st ? [{ columnId: s.id, op: "is", value: st.id }] : [],
      );
    },
  },
  {
    id: "created-ai-categorise",
    icon: "✨",
    title: (ctx) => `When an item is created, AI-categorise it into ${ctx.ofType("dropdown", "tags", "status")[0]?.title ?? "a dropdown"}`,
    build: (ctx) => {
      const c = ctx.ofType("dropdown", "tags")[0] ?? ctx.ofType("status").find((x) => x.title.toLowerCase().includes("categ") || x.title.toLowerCase().includes("type") || x.title.toLowerCase().includes("priority")) ?? ctx.ofType("status")[0];
      if (!c) return "Needs a Dropdown or Status column";
      return draft("AI categorise new items", { type: "item_created" }, [
        { type: "ai_fill", columnId: c.id, prompt: `Pick the best ${c.title} for this item based on its name and details.` },
      ]);
    },
  },
  {
    id: "created-ai-summary",
    icon: "📝",
    title: (ctx) => `When an item is created, AI-write a summary into ${ctx.ofType("long_text", "text")[0]?.title ?? "a text column"}`,
    build: (ctx) => {
      const c = ctx.ofType("long_text", "text")[0];
      if (!c) return "Needs a Text or Long text column";
      return draft("AI summary for new items", { type: "item_created" }, [
        { type: "ai_fill", columnId: c.id, prompt: "Write a one-sentence summary of what this item is about and the likely next step." },
      ]);
    },
  },
  {
    id: "assigned-notify",
    icon: "👋",
    title: (ctx) => `When someone is assigned to ${ctx.ofType("people")[0]?.title ?? "Owner"}, notify them`,
    build: (ctx) => {
      const p = ctx.ofType("people")[0];
      if (!p) return "Needs a People column";
      return draft("Welcome new assignees", { type: "person_assigned", columnId: p.id }, [
        { type: "notify", peopleColumnId: p.id, text: "You've been assigned to {item.name}" },
      ]);
    },
  },
  {
    id: "done-date-today",
    icon: "🏁",
    title: (ctx) => `When ${ctx.ofType("status")[0]?.title ?? "status"} changes to ${doneLabel(ctx.ofType("status")[0])?.label ?? "Done"}, set ${ctx.ofType("date")[0]?.title ?? "a date"} to today`,
    build: (ctx) => {
      const s = ctx.ofType("status")[0];
      const d = ctx.ofType("date")[0];
      if (!s || !d) return "Needs a Status and a Date column";
      return draft("Stamp the completion date", { type: "status_changed", columnId: s.id, value: doneLabel(s)?.id }, [{ type: "set_date_today", columnId: d.id }]);
    },
  },
  {
    id: "created-set-status",
    icon: "🚦",
    title: (ctx) => `When an item is created, set ${ctx.ofType("status")[0]?.title ?? "status"} to ${startLabel(ctx.ofType("status")[0])?.label ?? "Not started"}`,
    build: (ctx) => {
      const s = ctx.ofType("status")[0];
      if (!s) return "Needs a Status column";
      return draft("Default status for new items", { type: "item_created" }, [{ type: "set_status", columnId: s.id, value: startLabel(s)?.id }]);
    },
  },
  {
    id: "form-notify-me",
    icon: "📥",
    title: () => "When a form is submitted, notify me",
    build: (ctx) => {
      if (!ctx.meId) return "Sign in first";
      return draft("New form response", { type: "form_submitted" }, [{ type: "notify", userIds: [ctx.meId], text: "📥 New form response: {item.name}" }]);
    },
  },
  {
    id: "update-notify-owner",
    icon: "💬",
    title: (ctx) => `When an update is posted, notify ${ctx.ofType("people")[0]?.title ?? "the item creator"}`,
    build: (ctx) => {
      const p = ctx.ofType("people")[0];
      return draft("Updates reach the owner", { type: "update_created" }, [
        { type: "notify", peopleColumnId: p?.id, userIds: p ? [] : [CREATOR], text: "New update on {item.name}" },
      ]);
    },
  },
];

// ---------------------------------------------------------------------------
// Sentence primitives
// ---------------------------------------------------------------------------

function Blank({ value, placeholder, children, width, keyword, invalid }: { value?: ReactNode; placeholder: string; children: (close: () => void) => ReactNode; width?: number; keyword?: boolean; invalid?: boolean }) {
  return (
    <Dropdown
      width={width}
      trigger={({ toggle, ref, open }) => (
        <button
          ref={ref}
          type="button"
          onClick={toggle}
          className={cn(
            "inline rounded px-0.5 -mx-0.5 underline underline-offset-[5px] decoration-2 transition-colors text-left",
            keyword ? "font-bold text-fg decoration-fg/30 hover:bg-hover" : value ? "font-semibold text-primary decoration-primary/40 hover:bg-primary-soft" : "font-semibold text-fg-3 decoration-dashed decoration-fg-3/60 hover:bg-hover",
            invalid && "text-danger decoration-danger/50",
            open && "bg-primary-soft",
          )}
        >
          {value ?? placeholder}
        </button>
      )}
    >
      {(close) => children(close)}
    </Dropdown>
  );
}

interface PickItem<T extends string> {
  id: T;
  label: ReactNode;
  icon?: ReactNode;
  hint?: string;
  disabled?: boolean;
  section?: string;
}

function PickList<T extends string>({ items, value, onPick, empty = "Nothing to pick" }: { items: PickItem<T>[]; value?: string; onPick: (id: T) => void; empty?: string }) {
  let lastSection: string | undefined;
  return (
    <div className="menu max-h-[320px] overflow-y-auto">
      {!items.length && <div className="px-3 py-2 text-xs text-fg-3">{empty}</div>}
      {items.map((it) => {
        const header = it.section && it.section !== lastSection ? <MenuLabel key={`s-${it.section}`}>{it.section}</MenuLabel> : null;
        lastSection = it.section;
        return (
          <div key={it.id}>
            {header}
            <button type="button" disabled={it.disabled} className={cn("menu-item disabled:opacity-40 disabled:cursor-not-allowed", value === it.id && "bg-selected")} onClick={() => onPick(it.id)}>
              {it.icon && <span className="w-4 flex justify-center text-fg-2 shrink-0">{it.icon}</span>}
              <span className="flex-1 truncate">{it.label}</span>
              {it.hint && <span className="text-[11px] text-fg-3 shrink-0">{it.hint}</span>}
            </button>
          </div>
        );
      })}
    </div>
  );
}

function ColumnBlank({ ctx, columnId, types, onPick, placeholder = "column", anyLabel }: { ctx: Ctx; columnId?: string; types?: ColumnType[]; onPick: (id: string | undefined) => void; placeholder?: string; anyLabel?: string }) {
  const cols = (types ? ctx.ofType(...types) : ctx.columns.filter((c) => !isComputed(c.type)));
  const c = ctx.col(columnId);
  const items: PickItem<string>[] = cols.map((x) => ({ id: x.id, label: x.title, icon: <Icon name={COLUMN_TYPE_MAP[x.type]?.icon ?? "Square"} size={14} /> }));
  if (anyLabel) items.unshift({ id: "__any__", label: anyLabel, icon: <Zap size={14} /> });
  return (
    <Blank value={c ? c.title : anyLabel && !columnId ? anyLabel : undefined} placeholder={placeholder} invalid={!!columnId && !c}>
      {(close) => (
        <PickList
          items={items}
          value={columnId ?? (anyLabel ? "__any__" : undefined)}
          empty={types ? `No ${types.map((t) => COLUMN_TYPE_MAP[t]?.label ?? t).join(" / ")} columns on this board` : "No columns"}
          onPick={(id) => {
            onPick(id === "__any__" ? undefined : id);
            close();
          }}
        />
      )}
    </Blank>
  );
}

function GroupBlank({ ctx, groupId, onPick, anyLabel, placeholder = "group" }: { ctx: Ctx; groupId?: string; onPick: (id: string | undefined) => void; anyLabel?: string; placeholder?: string }) {
  const g = ctx.group(groupId);
  const items: PickItem<string>[] = ctx.groups.map((x) => ({ id: x.id, label: x.name, icon: <span className="w-2.5 h-2.5 rounded-full" style={{ background: x.color }} /> }));
  if (anyLabel) items.unshift({ id: "__any__", label: anyLabel });
  return (
    <Blank value={g ? <span style={{ color: g.color }}>{g.name}</span> : anyLabel && !groupId ? anyLabel : undefined} placeholder={placeholder}>
      {(close) => (
        <PickList
          items={items}
          value={groupId ?? (anyLabel ? "__any__" : undefined)}
          onPick={(id) => {
            onPick(id === "__any__" ? undefined : id);
            close();
          }}
        />
      )}
    </Blank>
  );
}

function LabelPill({ col, id }: { col?: Column; id: unknown }) {
  const l = col?.settings.labels?.find((x) => x.id === id);
  if (!l) return <>{String(id)}</>;
  return (
    <span className="inline-block rounded px-1.5 py-px text-[13px] no-underline" style={{ background: l.color, color: textOn(l.color) }}>
      {l.label || "—"}
    </span>
  );
}

function StatusBlank({ ctx, col, value, onPick, placeholder = "anything", env }: { ctx: Ctx; col?: Column; value: unknown; onPick: (id: string | undefined) => void; placeholder?: string; env: CellEnv }) {
  void ctx;
  return (
    <Blank value={value ? <LabelPill col={col} id={value} /> : undefined} placeholder={placeholder}>
      {(close) =>
        col ? (
          <StatusEditor
            column={col}
            env={env}
            current={value ? String(value) : undefined}
            onPick={(id) => {
              onPick(id ?? undefined);
              close();
            }}
          />
        ) : (
          <div className="menu px-3 py-2 text-xs text-fg-3">Pick the column first</div>
        )
      }
    </Blank>
  );
}

function HourBlank({ hour = 8, onChange }: { hour?: number; onChange: (h: number) => void }) {
  return (
    <Blank value={fmtHour(hour)} placeholder="time">
      {(close) => (
        <div className="menu w-[220px] max-h-[320px] overflow-y-auto">
          <MenuLabel>Time (UTC)</MenuLabel>
          {Array.from({ length: 24 }, (_, h) => (
            <button
              key={h}
              type="button"
              className={cn("menu-item", h === hour && "bg-selected")}
              onClick={() => {
                onChange(h);
                close();
              }}
            >
              <span className="flex-1">{fmtHour(h)}</span>
              <span className="text-[11px] text-fg-3">{localHour(h)} local</span>
            </button>
          ))}
        </div>
      )}
    </Blank>
  );
}

function TextBlank({ value, onChange, placeholder, ctx, multiline = true, hints = true, label }: { value?: string; onChange: (v: string) => void; placeholder: string; ctx: Ctx; multiline?: boolean; hints?: boolean; label?: string }) {
  const [v, setV] = useState(value ?? "");
  useEffect(() => setV(value ?? ""), [value]);
  const shown = value?.trim() ? (value.length > 48 ? `“${value.slice(0, 46)}…”` : `“${value}”`) : undefined;
  const tokens = ["{item.name}", "{board.name}", ...ctx.columns.filter((c) => !["files"].includes(c.type)).slice(0, 10).map((c) => `{${c.title}}`)];
  return (
    <Blank value={shown} placeholder={placeholder} width={340}>
      {(close) => (
        <div className="menu p-3 w-[340px]">
          {label && <div className="label">{label}</div>}
          {multiline ? (
            <textarea autoFocus className="input min-h-[90px] resize-y" value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={() => onChange(v)} />
          ) : (
            <input autoFocus className="input" value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={() => onChange(v)} onKeyDown={(e) => e.key === "Enter" && (onChange(v), close())} />
          )}
          {hints && (
            <>
              <div className="text-[11px] text-fg-3 mt-2 mb-1">Insert a placeholder — it's replaced with the item's value when the automation runs:</div>
              <div className="flex flex-wrap gap-1">
                {tokens.map((t) => (
                  <button key={t} type="button" className="chip bg-surface-3 hover:bg-hover text-fg-2 font-mono text-[11px]" onMouseDown={(e) => e.preventDefault()} onClick={() => setV((cur) => `${cur}${cur && !cur.endsWith(" ") ? " " : ""}${t}`)}>
                    {t}
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="flex justify-end mt-3">
            <button
              type="button"
              className="btn-primary btn-sm"
              onClick={() => {
                onChange(v);
                close();
              }}
            >
              Done
            </button>
          </div>
        </div>
      )}
    </Blank>
  );
}

function PeopleBlank({ ctx, env, userIds = [], peopleColumnId, onChange, allowColumn = true, placeholder = "someone" }: { ctx: Ctx; env: CellEnv; userIds?: string[]; peopleColumnId?: string; onChange: (p: { userIds: string[]; peopleColumnId?: string }) => void; allowColumn?: boolean; placeholder?: string }) {
  const peopleCols = ctx.ofType("people");
  const realIds = userIds.filter((u) => u !== CREATOR);
  const hasCreator = userIds.includes(CREATOR);
  const shown = recipients({ type: "notify", userIds, peopleColumnId: allowColumn ? peopleColumnId : undefined }, ctx);
  return (
    <Blank value={userIds.length || (allowColumn && peopleColumnId) ? shown : undefined} placeholder={placeholder} width={280}>
      {() => (
        <div className="menu w-[280px] p-0 overflow-hidden">
          <div className="p-2 border-b border-line-soft grid gap-1">
            <label className="menu-item rounded cursor-pointer">
              <input type="checkbox" checked={hasCreator} onChange={(e) => onChange({ userIds: e.target.checked ? [...realIds, CREATOR] : realIds, peopleColumnId })} />
              <span className="flex-1">The item creator</span>
            </label>
            {allowColumn &&
              peopleCols.map((c) => (
                <label key={c.id} className="menu-item rounded cursor-pointer">
                  <input type="checkbox" checked={peopleColumnId === c.id} onChange={(e) => onChange({ userIds, peopleColumnId: e.target.checked ? c.id : undefined })} />
                  <span className="flex-1 truncate">People in “{c.title}”</span>
                </label>
              ))}
          </div>
          <div className="[&>.menu]:shadow-none [&>.menu]:border-0 [&>.menu]:w-full">
            <PeoplePicker env={env} selected={realIds} onChange={(ids) => onChange({ userIds: hasCreator ? [...ids, CREATOR] : ids, peopleColumnId })} />
          </div>
        </div>
      )}
    </Blank>
  );
}

/** Value input for "set column to …" (column-value shapes accepted by normaliseValue). */
function ColumnValueBlank({ ctx, col, value, onChange, env }: { ctx: Ctx; col?: Column; value: unknown; onChange: (v: unknown) => void; env: CellEnv }) {
  if (!col) return <span className="text-fg-3">…</span>;
  const shown = value === undefined || value === null || value === "" ? undefined : fmtColumnValue(col, value, ctx);
  switch (col.type) {
    case "dropdown":
    case "tags": {
      const ids = Array.isArray(value) ? (value as string[]) : [];
      return (
        <Blank value={ids.length ? shown : undefined} placeholder="value">
          {() => <OptionsEditor column={col} env={env} selected={ids} onChange={(next) => onChange(next)} />}
        </Blank>
      );
    }
    case "checkbox":
      return (
        <Blank value={value === undefined ? undefined : value ? "checked" : "unchecked"} placeholder="value">
          {(close) => (
            <PickList
              items={[{ id: "true", label: "Checked ✓" }, { id: "false", label: "Unchecked" }]}
              value={value === undefined ? undefined : String(!!value)}
              onPick={(id) => {
                onChange(id === "true");
                close();
              }}
            />
          )}
        </Blank>
      );
    case "date":
      return (
        <Blank value={shown} placeholder="date">
          {(close) => (
            <div className="menu p-3 w-[240px]">
              <input autoFocus type="date" className="input" value={typeof value === "string" ? value : ""} onChange={(e) => { onChange(e.target.value); close(); }} />
              <div className="text-[11px] text-fg-3 mt-2">Tip: “Set date to today” is its own action.</div>
            </div>
          )}
        </Blank>
      );
    case "timeline": {
      const t = (value as { from?: string; to?: string } | null) ?? {};
      return (
        <Blank value={t.from ? `${t.from} → ${t.to}` : undefined} placeholder="dates">
          {() => (
            <div className="menu p-3 w-[260px] grid gap-2">
              <label className="label">Start<input type="date" className="input mt-1" value={t.from ?? ""} onChange={(e) => onChange({ from: e.target.value, to: t.to && t.to >= e.target.value ? t.to : e.target.value })} /></label>
              <label className="label">End<input type="date" className="input mt-1" min={t.from} value={t.to ?? ""} onChange={(e) => onChange({ from: t.from || e.target.value, to: e.target.value })} /></label>
            </div>
          )}
        </Blank>
      );
    }
    case "numbers":
    case "rating":
      return (
        <Blank value={shown} placeholder="number">
          {() => (
            <div className="menu p-3 w-[200px]">
              <input autoFocus type="number" className="input" value={typeof value === "number" ? value : ""} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />
            </div>
          )}
        </Blank>
      );
    case "color":
      return (
        <Blank value={typeof value === "string" ? <span className="inline-block w-4 h-4 rounded align-middle" style={{ background: value }} /> : undefined} placeholder="colour">
          {() => (
            <div className="menu p-3">
              <input type="color" className="w-24 h-10" value={typeof value === "string" ? value : "#579bfc"} onChange={(e) => onChange(e.target.value)} />
            </div>
          )}
        </Blank>
      );
    default:
      return <TextBlank ctx={ctx} value={typeof value === "string" ? value : ""} onChange={(v) => onChange(v)} placeholder="value" multiline={col.type === "long_text"} />;
  }
}

/** Value input for conditions (rule-value shapes understood by matchRule). */
function ConditionValueBlank({ ctx, cond, onChange, env }: { ctx: Ctx; cond: AutomationCondition; onChange: (v: unknown) => void; env: CellEnv }) {
  const col = ctx.col(cond.columnId);
  const v = cond.value;
  if (cond.columnId === "group") return <GroupBlank ctx={ctx} groupId={v ? String(v) : undefined} onPick={(id) => onChange(id)} />;
  if (cond.columnId === "name" || !col) return <TextBlank ctx={ctx} value={typeof v === "string" ? v : ""} onChange={onChange} placeholder="text" multiline={false} hints={false} />;
  switch (col.type) {
    case "status":
      return <StatusBlank ctx={ctx} col={col} value={v} onPick={(id) => onChange(id)} placeholder="value" env={env} />;
    case "dropdown":
    case "tags": {
      const opts = col.settings.options ?? [];
      return (
        <Blank value={v ? fmtColumnValue(col, [String(v)], ctx) : undefined} placeholder="value">
          {(close) => <PickList items={opts.map((o) => ({ id: o.id, label: o.label, icon: <span className="w-2.5 h-2.5 rounded-full" style={{ background: o.color ?? "#c4c4c4" }} /> }))} value={v ? String(v) : undefined} empty="No options yet" onPick={(id) => { onChange(id); close(); }} />}
        </Blank>
      );
    }
    case "people":
      return (
        <Blank value={v ? ctx.user(String(v))?.name ?? "someone" : undefined} placeholder="person">
          {(close) => <PickList items={ctx.members.map((m) => ({ id: m.id, label: m.name, icon: <Avatar user={m} size={18} /> }))} value={v ? String(v) : undefined} onPick={(id) => { onChange(id); close(); }} />}
        </Blank>
      );
    case "checkbox":
      return (
        <Blank value={v === undefined ? undefined : v === "true" ? "checked" : "unchecked"} placeholder="checked">
          {(close) => <PickList items={[{ id: "true", label: "checked" }, { id: "false", label: "unchecked" }]} value={v === undefined ? undefined : String(v)} onPick={(id) => { onChange(id); close(); }} />}
        </Blank>
      );
    case "date":
    case "timeline":
      return (
        <Blank value={v ? fmtColumnValue(col, v, ctx) : undefined} placeholder="date">
          {(close) => (
            <div className="menu p-2 w-[230px]">
              {DATE_TOKENS.map((t) => (
                <button key={t.id} type="button" className={cn("menu-item rounded", v === t.id && "bg-selected")} onClick={() => { onChange(t.id); close(); }}>
                  {t.label}
                </button>
              ))}
              <MenuDivider />
              <div className="px-1 pt-1">
                <input type="date" className="input" value={typeof v === "string" && /^\d{4}-/.test(v) ? v : ""} onChange={(e) => { onChange(e.target.value); close(); }} />
              </div>
            </div>
          )}
        </Blank>
      );
    case "numbers":
    case "rating":
      return (
        <Blank value={v !== undefined && v !== "" ? String(v) : undefined} placeholder="number">
          {() => (
            <div className="menu p-3 w-[180px]">
              <input autoFocus type="number" className="input" value={v === undefined ? "" : String(v)} onChange={(e) => onChange(e.target.value)} />
            </div>
          )}
        </Blank>
      );
    default:
      return <TextBlank ctx={ctx} value={typeof v === "string" ? v : ""} onChange={onChange} placeholder="text" multiline={false} hints={false} />;
  }
}

// ---------------------------------------------------------------------------
// Sentences
// ---------------------------------------------------------------------------

function TriggerSentence({ t, set, ctx, env }: { t: AutomationTrigger; set: (t: AutomationTrigger) => void; ctx: Ctx; env: CellEnv }) {
  const p = (patch: Partial<AutomationTrigger>) => set({ ...t, ...patch });
  const def = TRIGGERS.find((x) => x.type === t.type);
  const typeBlank = (
    <Blank keyword value={t.type === "recurring" ? "Every" : "When"} placeholder="When">
      {(close) => (
        <PickList
          items={TRIGGERS.map((x) => {
            const ok = !x.needs || ctx.ofType(...x.needs).length > 0;
            return { id: x.type, label: x.label, icon: <Icon name={x.icon} size={14} />, disabled: !ok, hint: ok ? undefined : `needs ${x.needs!.map((n) => COLUMN_TYPE_MAP[n]?.label).join("/")}` };
          })}
          value={t.type}
          onPick={(type) => {
            set(defaultTrigger(type, ctx, t));
            close();
          }}
        />
      )}
    </Blank>
  );
  const col = ctx.col(t.columnId);
  let rest: ReactNode;
  switch (t.type) {
    case "item_created":
      rest = <>an item is created in <GroupBlank ctx={ctx} groupId={t.groupId} anyLabel="any group" onPick={(groupId) => p({ groupId })} /></>;
      break;
    case "subitem_created":
      rest = <>a subitem is created</>;
      break;
    case "form_submitted":
      rest = <>a form is submitted</>;
      break;
    case "update_created":
      rest = <>an update is posted</>;
      break;
    case "column_changed":
      rest = <><ColumnBlank ctx={ctx} columnId={t.columnId} anyLabel="any column" onPick={(columnId) => p({ columnId })} /> changes</>;
      break;
    case "status_changed":
      rest = (
        <>
          <ColumnBlank ctx={ctx} columnId={t.columnId} types={["status"]} placeholder="status" onPick={(columnId) => p({ columnId, value: undefined, fromValue: undefined })} /> changes from{" "}
          <StatusBlank ctx={ctx} col={col} value={t.fromValue} env={env} onPick={(fromValue) => p({ fromValue })} /> to <StatusBlank ctx={ctx} col={col} value={t.value} env={env} onPick={(value) => p({ value })} />
        </>
      );
      break;
    case "person_assigned":
      rest = (
        <>
          <Blank value={t.value ? ctx.user(String(t.value))?.name ?? "someone" : "anyone"} placeholder="anyone">
            {(close) => (
              <PickList
                items={[{ id: "__any__", label: "anyone" }, ...ctx.members.map((m) => ({ id: m.id, label: m.name, icon: <Avatar user={m} size={18} /> }))]}
                value={t.value ? String(t.value) : "__any__"}
                onPick={(id) => {
                  p({ value: id === "__any__" ? undefined : id });
                  close();
                }}
              />
            )}
          </Blank>{" "}
          is assigned to <ColumnBlank ctx={ctx} columnId={t.columnId} types={["people"]} anyLabel="any people column" onPick={(columnId) => p({ columnId })} />
        </>
      );
      break;
    case "item_moved_to_group":
      rest = <>an item is moved to <GroupBlank ctx={ctx} groupId={t.groupId} anyLabel="any group" onPick={(groupId) => p({ groupId })} /></>;
      break;
    case "date_arrives":
      rest = (
        <>
          <ColumnBlank ctx={ctx} columnId={t.columnId} types={["date", "timeline"]} placeholder="date" onPick={(columnId) => p({ columnId })} /> arrives{" "}
          <Blank value={fmtOffset(t.offsetDays)} placeholder="on the day">
            {() => <OffsetEditor value={t.offsetDays ?? 0} onChange={(offsetDays) => p({ offsetDays })} />}
          </Blank>{" "}
          at <HourBlank hour={t.hour} onChange={(hour) => p({ hour })} />
          {col?.type === "timeline" && <span className="text-fg-3 text-xs"> (uses the end date)</span>}
        </>
      );
      break;
    case "recurring": {
      const every = t.every ?? "day";
      rest = (
        <>
          <Blank value={EVERY_LABEL[every]} placeholder="day">
            {(close) => (
              <PickList
                items={(["day", "weekday", "week", "month"] as const).map((e) => ({ id: e, label: e === "weekday" ? "weekday (Mon–Fri)" : e }))}
                value={every}
                onPick={(e) => {
                  p({ every: e });
                  close();
                }}
              />
            )}
          </Blank>
          {every === "week" && (
            <>
              {" "}on{" "}
              <Blank value={WEEKDAYS[t.weekday ?? 1]} placeholder="Monday">
                {(close) => <PickList items={WEEKDAYS.map((d, i) => ({ id: String(i), label: d }))} value={String(t.weekday ?? 1)} onPick={(d) => { p({ weekday: Number(d) }); close(); }} />}
              </Blank>
            </>
          )}
          {every === "month" && (
            <>
              {" "}on the{" "}
              <Blank value={ordinal(t.monthDay ?? 1)} placeholder="1st">
                {(close) => (
                  <div className="menu p-2 w-[248px] grid grid-cols-7 gap-1">
                    {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                      <button key={d} type="button" className={cn("h-8 rounded text-sm hover:bg-hover", (t.monthDay ?? 1) === d && "bg-primary text-white hover:bg-primary")} onClick={() => { p({ monthDay: d }); close(); }}>
                        {d}
                      </button>
                    ))}
                  </div>
                )}
              </Blank>
            </>
          )}{" "}
          at <HourBlank hour={t.hour} onChange={(hour) => p({ hour })} />
        </>
      );
      break;
    }
  }
  return (
    <div className="flex items-start gap-2.5">
      <span className="w-7 h-7 rounded-md bg-primary-soft text-primary flex items-center justify-center shrink-0 mt-0.5">
        <Icon name={def?.icon ?? "Zap"} size={15} />
      </span>
      <div className="text-[15px] leading-8">
        {typeBlank} {rest}
      </div>
    </div>
  );
}

function OffsetEditor({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const n = Math.abs(value);
  const dir = value < 0 ? "before" : value > 0 ? "after" : "on";
  return (
    <div className="menu p-3 w-[250px] grid gap-2">
      <div className="flex gap-1">
        {(["before", "on", "after"] as const).map((d) => (
          <button key={d} type="button" className={cn("btn-sm flex-1", dir === d ? "btn-primary" : "btn-outline")} onClick={() => onChange(d === "on" ? 0 : (d === "before" ? -1 : 1) * Math.max(1, n))}>
            {d === "on" ? "On the day" : d}
          </button>
        ))}
      </div>
      {dir !== "on" && (
        <label className="flex items-center gap-2 text-sm">
          <input type="number" min={1} max={365} className="input w-20" value={n} onChange={(e) => onChange((dir === "before" ? -1 : 1) * Math.max(1, Math.min(365, Number(e.target.value) || 1)))} />
          day(s) {dir}
        </label>
      )}
    </div>
  );
}

function WaitEditor({ minutes = 60, onChange }: { minutes?: number; onChange: (m: number) => void }) {
  const unit = minutes % 1440 === 0 ? 1440 : minutes % 60 === 0 ? 60 : 1;
  const n = Math.round(minutes / unit);
  return (
    <div className="menu p-3 w-[240px] flex items-center gap-2">
      <input autoFocus type="number" min={1} className="input w-20" value={n} onChange={(e) => onChange(Math.max(1, Number(e.target.value) || 1) * unit)} />
      <select className="input" value={unit} onChange={(e) => onChange(n * Number(e.target.value))}>
        <option value={1}>minutes</option>
        <option value={60}>hours</option>
        <option value={1440}>days</option>
      </select>
    </div>
  );
}

function ActionSentence({ a, set, ctx, env, first, trigger }: { a: AutomationAction; set: (a: AutomationAction) => void; ctx: Ctx; env: CellEnv; first: boolean; trigger: AutomationTrigger }) {
  const p = (patch: Partial<AutomationAction>) => set({ ...a, ...patch });
  const def = ACTION_DEF[a.type];
  const itemless = trigger.type === "recurring";
  const sections = [...new Set(ACTIONS.map((x) => x.group))];
  const typeBlank = (
    <Blank value={def?.label.toLowerCase() ?? a.type} placeholder="do something" width={260}>
      {(close) => (
        <PickList
          items={sections.flatMap((s) =>
            ACTIONS.filter((x) => x.group === s).map((x) => {
              const missing = x.needs && !ctx.ofType(...x.needs).length;
              const noItem = itemless && !x.noItem;
              return { id: x.type, label: x.label, section: s, icon: <Icon name={x.icon} size={14} />, disabled: !!missing || noItem, hint: missing ? "no column" : noItem ? "needs an item" : undefined };
            }),
          )}
          value={a.type}
          onPick={(type) => {
            set(defaultAction(type, ctx, a));
            close();
          }}
        />
      )}
    </Blank>
  );
  const col = ctx.col(a.columnId);
  let rest: ReactNode = null;
  switch (a.type) {
    case "set_status":
      rest = <><ColumnBlank ctx={ctx} columnId={a.columnId} types={["status"]} onPick={(columnId) => p({ columnId, value: undefined })} /> to <StatusBlank ctx={ctx} col={col} value={a.value} placeholder="status" env={env} onPick={(value) => p({ value })} /></>;
      break;
    case "set_column":
      rest = <><ColumnBlank ctx={ctx} columnId={a.columnId} types={SETTABLE} onPick={(columnId) => p({ columnId, value: undefined })} /> to <ColumnValueBlank ctx={ctx} col={col} value={a.value} env={env} onChange={(value) => p({ value })} /></>;
      break;
    case "assign_person":
      rest = <><PeopleBlank ctx={ctx} env={env} allowColumn={false} userIds={a.userIds} onChange={({ userIds }) => p({ userIds })} /> to <ColumnBlank ctx={ctx} columnId={a.columnId} types={["people"]} onPick={(columnId) => p({ columnId })} /></>;
      break;
    case "clear_column":
      rest = <ColumnBlank ctx={ctx} columnId={a.columnId} onPick={(columnId) => p({ columnId })} />;
      break;
    case "set_date_today":
      rest = <><ColumnBlank ctx={ctx} columnId={a.columnId} types={["date"]} onPick={(columnId) => p({ columnId })} /> to today</>;
      break;
    case "move_to_group":
      rest = <>to <GroupBlank ctx={ctx} groupId={a.groupId} onPick={(groupId) => p({ groupId })} /></>;
      break;
    case "create_item":
      rest = <>named <TextBlank ctx={ctx} value={a.name} onChange={(name) => p({ name })} placeholder="item name" multiline={false} hints={!itemless} /> in <GroupBlank ctx={ctx} groupId={a.groupId} anyLabel="the top group" onPick={(groupId) => p({ groupId })} /></>;
      break;
    case "create_subitem":
      rest = <>named <TextBlank ctx={ctx} value={a.name} onChange={(name) => p({ name })} placeholder="subitem name" multiline={false} /></>;
      break;
    case "notify":
      rest = <><PeopleBlank ctx={ctx} env={env} userIds={a.userIds} peopleColumnId={a.peopleColumnId} onChange={(x) => p(x)} /> with <TextBlank ctx={ctx} value={a.text} onChange={(text) => p({ text })} placeholder="a message" hints={!itemless} label="Notification text" /></>;
      break;
    case "send_email":
      rest = <>to <PeopleBlank ctx={ctx} env={env} userIds={a.userIds} peopleColumnId={a.peopleColumnId} onChange={(x) => p(x)} /> saying <TextBlank ctx={ctx} value={a.text} onChange={(text) => p({ text })} placeholder="a message" hints={!itemless} label="Email body" /></>;
      break;
    case "create_update":
      rest = <><TextBlank ctx={ctx} value={a.text} onChange={(text) => p({ text })} placeholder="update text" label="Update (markdown supported)" /> on the item</>;
      break;
    case "webhook":
      rest = <>to <TextBlank ctx={ctx} value={a.url} onChange={(url) => p({ url: url.trim() })} placeholder="https://…" multiline={false} hints={false} label="HTTPS endpoint — receives a JSON POST with the item and event" /></>;
      break;
    case "ai_fill":
      rest = <><ColumnBlank ctx={ctx} columnId={a.columnId} types={AI_FILLABLE} onPick={(columnId) => p({ columnId })} /> by asking <TextBlank ctx={ctx} value={a.prompt} onChange={(prompt) => p({ prompt })} placeholder="a prompt" label="What should the AI work out?" hints={false} /></>;
      break;
    case "wait":
      rest = <Blank value={fmtWait(a.minutes)} placeholder="1 day">{() => <WaitEditor minutes={a.minutes} onChange={(minutes) => p({ minutes })} />}</Blank>;
      break;
  }
  return (
    <div className="text-[15px] leading-8">
      <span className="font-bold">{first ? "then" : "and then"}</span> {typeBlank} {rest}
      {a.type === "wait" && <div className="text-xs text-fg-3 leading-snug">Runs as a durable workflow — the next steps happen after the wait, even across deploys.</div>}
      {a.type === "ai_fill" && col && (col.type === "status" || col.type === "dropdown" || col.type === "tags") && (
        <div className="text-xs text-fg-3 leading-snug">The AI picks one of: {(col.settings.labels ?? col.settings.options ?? []).map((l) => l.label).join(", ") || "(no options yet)"}</div>
      )}
    </div>
  );
}

function ConditionRow({ c, set, remove, ctx, env }: { c: AutomationCondition; set: (c: AutomationCondition) => void; remove: () => void; ctx: Ctx; env: CellEnv }) {
  const col = ctx.col(c.columnId);
  const ops = opsFor(c.columnId, col);
  const items: PickItem<string>[] = [
    { id: "name", label: "Name", icon: <Icon name="Type" size={14} /> },
    { id: "group", label: "Group", icon: <Icon name="Rows3" size={14} /> },
    ...ctx.columns.filter((x) => !isComputed(x.type) && x.type !== "files").map((x) => ({ id: x.id, label: x.title, icon: <Icon name={COLUMN_TYPE_MAP[x.type]?.icon ?? "Square"} size={14} /> })),
  ];
  const colLabel = c.columnId === "name" ? "Name" : c.columnId === "group" ? "Group" : col?.title;
  return (
    <div className="flex items-start gap-2 group/cond">
      <div className="flex-1 text-[15px] leading-8">
        <span className="font-bold">and only if</span>{" "}
        <Blank value={colLabel} placeholder="column" invalid={!colLabel}>
          {(close) => (
            <PickList
              items={items}
              value={c.columnId}
              onPick={(id) => {
                const nc = ctx.col(id);
                const op = opsFor(id, nc)[0];
                set({ columnId: id, op, value: nc?.type === "checkbox" ? "true" : undefined });
                close();
              }}
            />
          )}
        </Blank>{" "}
        {col?.type === "checkbox" ? (
          "is"
        ) : (
          <Blank value={OP_LABEL[c.op]} placeholder="is">
            {(close) => (
              <PickList
                items={ops.map((o) => ({ id: o, label: OP_LABEL[o] }))}
                value={c.op}
                onPick={(op) => {
                  set({ ...c, op, value: NO_VALUE_OPS.includes(op) ? undefined : c.value });
                  close();
                }}
              />
            )}
          </Blank>
        )}{" "}
        {!NO_VALUE_OPS.includes(c.op) && <ConditionValueBlank ctx={ctx} cond={c} env={env} onChange={(value) => set({ ...c, value })} />}
      </div>
      <button type="button" className="icon-btn w-7 h-7 mt-0.5 opacity-0 group-hover/cond:opacity-100" onClick={remove} aria-label="Remove condition">
        <X size={14} />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

function Builder({ initial, ctx, env, onCancel, onSaved }: { initial: Draft; ctx: Ctx; env: CellEnv; onCancel: () => void; onSaved: (a: Automation) => void }) {
  const b = useBoardCtx();
  const [d, setD] = useState<Draft>(initial);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const error = validate(d, ctx);
  const sentence = describeAutomation(d, ctx);

  const setAction = (i: number, a: AutomationAction) => setD((x) => ({ ...x, actions: x.actions.map((y, j) => (j === i ? a : y)) }));
  const moveAction = (i: number, dir: -1 | 1) =>
    setD((x) => {
      const j = i + dir;
      if (j < 0 || j >= x.actions.length) return x;
      const next = [...x.actions];
      [next[i], next[j]] = [next[j], next[i]];
      return { ...x, actions: next };
    });

  const save = async () => {
    setTried(true);
    if (error) return;
    setBusy(true);
    const body = { name: d.name.trim() || sentence.slice(0, 280), enabled: d.enabled, trigger: d.trigger, conditions: d.conditions, actions: d.actions };
    try {
      const saved = d.id ? await api.patch<Automation>(`/automations/${d.id}`, body) : await api.post<Automation>(`/boards/${b.boardId}/automations`, body);
      toast(d.id ? "Automation updated" : "Automation is live", { kind: "success", icon: "⚡" });
      onSaved(saved);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col min-h-0 flex-1">
      <div className="px-5 py-3 border-b border-line-soft flex items-center gap-2">
        <button className="icon-btn" onClick={onCancel} aria-label="Back">
          <ArrowLeft size={18} />
        </button>
        <input className="flex-1 bg-transparent outline-none text-base font-semibold px-1 rounded hover:bg-hover focus:bg-surface-2 h-8" value={d.name} placeholder="Name this automation" onChange={(e) => setD({ ...d, name: e.target.value })} />
        <Switch checked={d.enabled} onChange={(enabled) => setD({ ...d, enabled })} />
      </div>
      <div className="flex-1 overflow-y-auto p-5">
        <div className="rounded-xl border border-line-soft bg-surface-2 p-4 grid gap-3">
          <TriggerSentence t={d.trigger} set={(trigger) => setD({ ...d, trigger })} ctx={ctx} env={env} />
          {d.conditions.map((c, i) => (
            <div key={i} className="pl-9">
              <ConditionRow
                c={c}
                ctx={ctx}
                env={env}
                set={(nc) => setD((x) => ({ ...x, conditions: x.conditions.map((y, j) => (j === i ? nc : y)) }))}
                remove={() => setD((x) => ({ ...x, conditions: x.conditions.filter((_, j) => j !== i) }))}
              />
            </div>
          ))}
          <div className="pl-9">
            <button
              type="button"
              className="text-xs text-fg-2 hover:text-primary inline-flex items-center gap-1"
              onClick={() => {
                const c = ctx.ofType("status")[0];
                setD((x) => ({ ...x, conditions: [...x.conditions, c ? { columnId: c.id, op: "is", value: undefined } : { columnId: "name", op: "contains", value: "" }] }));
              }}
            >
              <Plus size={13} /> Add condition
            </button>
          </div>
        </div>

        <div className="flex justify-center py-1.5">
          <div className="w-px h-5 bg-line" />
        </div>

        <div className="grid gap-0">
          {d.actions.map((a, i) => (
            <div key={i}>
              {i > 0 && (
                <div className="flex justify-center py-1">
                  <div className="w-px h-4 bg-line" />
                </div>
              )}
              <div className={cn("rounded-xl border p-4 flex items-start gap-2.5 group/act", a.type === "wait" ? "border-dashed border-warning/60 bg-warning/5" : "border-line-soft bg-surface")}>
                <span className={cn("w-7 h-7 rounded-md flex items-center justify-center shrink-0 mt-0.5", a.type === "wait" ? "bg-warning/20 text-[#a35f00] dark:text-warning" : a.type === "ai_fill" ? "bg-brand/15 text-brand" : "bg-success/15 text-[#007a48] dark:text-success")}>
                  {a.type === "wait" ? <Clock size={15} /> : <Icon name={ACTION_DEF[a.type]?.icon ?? "Zap"} size={15} />}
                </span>
                <div className="flex-1 min-w-0">
                  <ActionSentence a={a} set={(na) => setAction(i, na)} ctx={ctx} env={env} first={i === 0} trigger={d.trigger} />
                </div>
                <div className="flex flex-col opacity-0 group-hover/act:opacity-100 focus-within:opacity-100">
                  <button type="button" className="icon-btn w-7 h-7" onClick={() => setD((x) => ({ ...x, actions: x.actions.filter((_, j) => j !== i) }))} aria-label="Remove action">
                    <X size={14} />
                  </button>
                  {d.actions.length > 1 && (
                    <>
                      <button type="button" className="icon-btn w-7 h-6" disabled={i === 0} onClick={() => moveAction(i, -1)} aria-label="Move up">
                        <ArrowUp size={13} />
                      </button>
                      <button type="button" className="icon-btn w-7 h-6" disabled={i === d.actions.length - 1} onClick={() => moveAction(i, 1)} aria-label="Move down">
                        <ArrowDown size={13} />
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
        {d.actions.length < 10 && (
          <button
            type="button"
            className="mt-3 w-full h-10 rounded-xl border border-dashed border-line text-sm text-fg-2 hover:bg-hover hover:text-fg inline-flex items-center justify-center gap-1.5"
            onClick={() => setD((x) => ({ ...x, actions: [...x.actions, defaultAction(d.trigger.type === "recurring" ? "create_item" : "notify", ctx)] }))}
          >
            <Plus size={15} /> Add action
          </button>
        )}

        <div className="mt-5 rounded-lg bg-surface-2 px-3 py-2.5 text-sm text-fg-2">
          <div className="text-[11px] uppercase tracking-wide font-semibold text-fg-3 mb-1">In plain words</div>
          {sentence}.
        </div>
        {(d.trigger.type === "recurring" || d.trigger.type === "date_arrives") && <p className="text-xs text-fg-3 mt-2">Scheduled automations are checked hourly; times are in UTC.</p>}
      </div>
      <div className="px-5 py-3 border-t border-line-soft flex items-center gap-2">
        {tried && error ? (
          <span className="text-danger text-sm flex items-center gap-1.5 flex-1 min-w-0">
            <AlertCircle size={15} className="shrink-0" /> <span className="truncate" title={error}>{error}</span>
          </span>
        ) : (
          <span className="flex-1" />
        )}
        <button className="btn-ghost" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn-primary" disabled={busy} onClick={save}>
          {busy ? <Loader2 size={15} className="animate-spin" /> : null}
          {d.id ? "Save changes" : "Create automation"}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Describe it (AI)
// ---------------------------------------------------------------------------

function DescribeIt({ ctx, onDraft }: { ctx: Ctx; onDraft: (d: Draft) => void }) {
  const b = useBoardCtx();
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (prompt.trim().length < 3) return;
    setBusy(true);
    try {
      const raw = await api.post<Partial<Draft>>("/ai/automation", { boardId: b.boardId, prompt: prompt.trim() });
      const d = sanitize(raw, ctx);
      if (!d.actions.length) throw new Error("The AI couldn't work out an action — try rephrasing");
      if (!d.name) d.name = prompt.trim().slice(0, 120);
      onDraft(d);
      setPrompt("");
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-xl p-[1.5px] bg-gradient-to-r from-brand via-primary to-[#ff158a]">
      <div className="rounded-[10px] bg-surface p-3">
        <div className="flex items-center gap-1.5 text-sm font-semibold mb-2">
          <Sparkles size={15} className="text-brand" /> Describe an automation
        </div>
        <div className="flex gap-2">
          <input
            className="input"
            value={prompt}
            disabled={busy}
            placeholder="e.g. When a bug is marked Stuck, tell the owner and move it to Blocked"
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && go()}
          />
          <button className="btn-primary shrink-0" disabled={busy || prompt.trim().length < 3} onClick={go}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />} Build
          </button>
        </div>
        <div className="text-[11px] text-fg-3 mt-1.5">You'll review the draft before anything is saved.</div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// List, recipes and run log
// ---------------------------------------------------------------------------

function RunNow({ a, onRan }: { a: Automation; onRan: () => void }) {
  const b = useBoardCtx();
  const [q, setQ] = useState("");
  const run = async (itemId: string | null) => {
    try {
      await api.post(`/automations/${a.id}/run`, { itemId });
      toast("Automation started — check the run log", { icon: "▶️" });
      onRan();
    } catch (e) {
      toastError(e);
    }
  };
  if (a.trigger.type === "recurring")
    return (
      <button className="btn-ghost btn-sm" onClick={() => run(null)} title="Run now">
        <Play size={13} /> Run now
      </button>
    );
  const items = b.derived.topItems.filter((i) => i.name.toLowerCase().includes(q.toLowerCase())).slice(0, 40);
  return (
    <Dropdown
      placement="bottom-end"
      width={280}
      trigger={({ toggle, ref }) => (
        <button ref={ref} className="btn-ghost btn-sm" onClick={toggle} title="Test this automation on an item">
          <Play size={13} /> Run now
        </button>
      )}
    >
      {(close) => (
        <div className="menu w-[280px] p-2">
          <div className="text-xs text-fg-2 px-1 pb-1.5">Run on which {b.bundle.board.item_noun || "item"}?</div>
          <input autoFocus className="input h-8 mb-1" placeholder="Search items" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="max-h-[220px] overflow-y-auto">
            {items.map((i) => (
              <button key={i.id} className="menu-item rounded" onClick={() => { close(); void run(i.id); }}>
                <span className="truncate">{i.name}</span>
              </button>
            ))}
            {!items.length && <div className="text-xs text-fg-3 p-2">No items match</div>}
          </div>
          <MenuDivider />
          <button className="menu-item rounded text-fg-2" onClick={() => { close(); void run(null); }}>
            Run without an item
          </button>
        </div>
      )}
    </Dropdown>
  );
}

function AutomationCard({ a, ctx, readOnly, onEdit, onToggle, onDelete, onRan }: { a: Automation; ctx: Ctx; readOnly: boolean; onEdit: () => void; onToggle: (v: boolean) => void; onDelete: () => void; onRan: () => void }) {
  const tdef = TRIGGERS.find((t) => t.type === a.trigger.type);
  return (
    <div className={cn("rounded-xl border border-line-soft bg-surface p-4 transition-opacity group/card", !a.enabled && "opacity-70")}>
      <div className="flex items-start gap-3">
        <span className={cn("w-8 h-8 rounded-lg flex items-center justify-center shrink-0", a.enabled ? "bg-primary-soft text-primary" : "bg-surface-3 text-fg-3")}>
          <Icon name={tdef?.icon ?? "Zap"} size={16} />
        </span>
        <div className="flex-1 min-w-0">
          <div className="font-semibold truncate" title={a.name}>{a.name}</div>
          <p className="text-sm text-fg-2 mt-0.5 leading-snug">{describeAutomation(a, ctx)}</p>
        </div>
        <span title={readOnly ? "View-only" : a.enabled ? "On" : "Off"} className={cn(readOnly && "pointer-events-none opacity-60")}>
          <Switch checked={!!a.enabled} onChange={onToggle} />
        </span>
      </div>
      <div className="flex items-center gap-1 mt-3 pl-11 text-xs text-fg-3">
        <span className="flex items-center gap-1">
          <Zap size={12} /> {a.run_count} run{a.run_count === 1 ? "" : "s"}
        </span>
        {a.last_run_at && <span>· last {timeAgo(a.last_run_at)}{timeAgo(a.last_run_at) === "just now" ? "" : " ago"}</span>}
        <div className="flex-1" />
        {!readOnly && (
          <div className="flex items-center gap-0.5 opacity-70 group-hover/card:opacity-100">
            <RunNow a={a} onRan={onRan} />
            <button className="btn-ghost btn-sm" onClick={onEdit}>
              <Pencil size={13} /> Edit
            </button>
            <button className="icon-btn w-7 h-7 hover:text-danger" onClick={onDelete} aria-label="Delete automation">
              <Trash2 size={14} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

const RUN_STYLE: Record<string, { icon: ReactNode; cls: string; label: string }> = {
  success: { icon: <CheckCircle2 size={15} />, cls: "text-success", label: "Success" },
  failed: { icon: <AlertCircle size={15} />, cls: "text-danger", label: "Failed" },
  running: { icon: <Loader2 size={15} className="animate-spin" />, cls: "text-primary", label: "Running" },
  queued: { icon: <Clock size={15} />, cls: "text-primary", label: "Queued" },
  skipped: { icon: <MinusCircle size={15} />, cls: "text-fg-3", label: "Skipped" },
};

function RunLog({ runs, loading, reload, onOpenItem }: { runs: Run[] | null; loading: boolean; reload: () => void; onOpenItem?: (id: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "failed">("all");
  const list = (runs ?? []).filter((r) => filter === "all" || r.status === "failed");
  const failed = (runs ?? []).filter((r) => r.status === "failed").length;
  return (
    <div className="p-5 grid gap-3 content-start">
      <div className="flex items-center gap-2">
        <div className="flex rounded-md border border-line overflow-hidden text-xs">
          {(["all", "failed"] as const).map((f) => (
            <button key={f} className={cn("px-3 h-7", filter === f ? "bg-primary text-white" : "hover:bg-hover")} onClick={() => setFilter(f)}>
              {f === "all" ? "All runs" : `Failed${failed ? ` (${failed})` : ""}`}
            </button>
          ))}
        </div>
        <div className="flex-1" />
        <button className="btn-ghost btn-sm" onClick={reload} disabled={loading}>
          <RefreshCw size={13} className={cn(loading && "animate-spin")} /> Refresh
        </button>
      </div>
      {!runs && <div className="py-10 flex justify-center"><Spinner /></div>}
      {runs && !list.length && <EmptyState icon="📜" title={filter === "failed" ? "No failed runs" : "No runs yet"}>Runs appear here when automations fire.</EmptyState>}
      <div className="rounded-xl border border-line-soft divide-y divide-line-soft overflow-hidden">
        {list.map((r) => {
          const st = RUN_STYLE[r.status] ?? RUN_STYLE.queued;
          const expanded = open === r.id;
          const dur = r.finished_at ? Math.max(0, r.finished_at - r.created_at) : null;
          return (
            <div key={r.id} className="bg-surface">
              <button className="w-full flex items-start gap-2.5 px-3 py-2.5 text-left hover:bg-hover" onClick={() => setOpen(expanded ? null : r.id)}>
                <span className={cn("mt-0.5", st.cls)} title={st.label}>{st.icon}</span>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium truncate">{r.automation_name}</div>
                  <div className="text-xs text-fg-2 truncate">
                    {r.item_name ? <>on <span className="text-fg">{r.item_name}</span></> : r.item_id ? "on a deleted item" : "no item"}
                    {dur !== null && <span className="text-fg-3"> · {dur < 1000 ? `${dur}ms` : `${(dur / 1000).toFixed(1)}s`}</span>}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className={cn("text-xs font-medium", st.cls)}>{st.label}</div>
                  <div className="text-[11px] text-fg-3" title={new Date(r.created_at).toLocaleString()}>{timeAgo(r.created_at)}</div>
                </div>
              </button>
              {expanded && (
                <div className="px-3 pb-3 pl-9 text-xs grid gap-1.5">
                  <div className="text-fg-3">Started {new Date(r.created_at).toLocaleString()}{r.finished_at ? ` · finished ${new Date(r.finished_at).toLocaleTimeString()}` : ""}</div>
                  {r.detail ? <pre className="whitespace-pre-wrap break-words bg-surface-2 rounded-md p-2 text-[12px] text-danger font-mono">{r.detail}</pre> : <div className="text-fg-3">{r.status === "failed" ? "No error details." : r.status === "queued" || r.status === "running" ? "Still in progress (waits run as durable workflows)." : "Completed without errors."}</div>}
                  {r.item_id && r.item_name && onOpenItem && (
                    <button className="text-primary hover:underline justify-self-start" onClick={() => onOpenItem(r.item_id!)}>Open item</button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Recipes({ ctx, onPick, readOnly }: { ctx: Ctx; onPick: (d: Draft) => void; readOnly: boolean }) {
  return (
    <div className="grid gap-2">
      {RECIPES.map((r) => {
        const built = r.build(ctx);
        const ok = typeof built !== "string";
        return (
          <button
            key={r.id}
            disabled={!ok || readOnly}
            onClick={() => ok && onPick(built)}
            className="text-left rounded-xl border border-line-soft bg-surface hover:border-primary hover:shadow-card p-3.5 flex items-start gap-3 transition disabled:opacity-50 disabled:hover:border-line-soft disabled:cursor-not-allowed group/recipe"
          >
            <span className="text-xl leading-none mt-0.5">{r.icon}</span>
            <div className="flex-1 min-w-0">
              <div className="text-sm leading-snug">{r.title(ctx)}</div>
              {!ok && <div className="text-[11px] text-fg-3 mt-1">{built}</div>}
            </div>
            {ok && !readOnly && <span className="text-xs text-primary font-medium opacity-0 group-hover/recipe:opacity-100 shrink-0 mt-0.5">Use →</span>}
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

type TabId = "board" | "recipes" | "log";

export default function AutomationsPanel({ onClose }: { onClose: () => void }) {
  const b = useBoardCtx();
  const ctx = useCtx();
  const baseEnv = useCellEnv();
  const env = useMemo<CellEnv>(() => ({ ...baseEnv, updateColumnSettings: undefined, readOnly: false }), [baseEnv]);
  const readOnly = !b.canManage;
  const [tab, setTab] = useState<TabId>("board");
  const [list, setList] = useState<Automation[] | null>(null);
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [runsLoading, setRunsLoading] = useState(false);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [, setParams] = useSearchParams();

  const load = useCallback(async () => {
    try {
      setList(await api.get<Automation[]>(`/boards/${b.boardId}/automations`));
    } catch (e) {
      toastError(e);
      setList([]);
    }
  }, [b.boardId]);

  const loadRuns = useCallback(async () => {
    setRunsLoading(true);
    try {
      setRuns(await api.get<Run[]>(`/boards/${b.boardId}/automation-runs`));
    } catch (e) {
      toastError(e);
      setRuns([]);
    } finally {
      setRunsLoading(false);
    }
  }, [b.boardId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (tab !== "log") return;
    loadRuns();
    const t = setInterval(loadRuns, 8000);
    return () => clearInterval(t);
  }, [tab, loadRuns]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !editing && !document.querySelector("[data-popover]")) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [editing, onClose]);

  const toggle = async (a: Automation, enabled: boolean) => {
    setList((l) => l?.map((x) => (x.id === a.id ? { ...x, enabled: enabled ? 1 : 0 } : x)) ?? l);
    try {
      await api.patch(`/automations/${a.id}`, { enabled });
    } catch (e) {
      toastError(e);
      load();
    }
  };
  const remove = async (a: Automation) => {
    if (!(await confirmDialog(`Delete the automation “${a.name}”? This can't be undone.`, { danger: true, ok: "Delete" }))) return;
    setList((l) => l?.filter((x) => x.id !== a.id) ?? l);
    try {
      await api.del(`/automations/${a.id}`);
    } catch (e) {
      toastError(e);
      load();
    }
  };
  const openItem = (id: string) =>
    setParams((p) => {
      p.set("item", id);
      return p;
    });

  const [editKey, setEditKey] = useState(0);
  const edit = (d: Draft) => {
    setEditKey((k) => k + 1);
    setEditing(d);
  };
  const enabledCount = list?.filter((a) => a.enabled).length ?? 0;

  return (
    <div className="safe-right fixed right-0 top-0 bottom-0 z-30 w-[560px] max-w-full bg-surface border-l border-line-soft shadow-pop animate-slide flex flex-col">
      <div className="px-5 pt-4 pb-0 flex items-center gap-2.5">
        <span className="w-8 h-8 rounded-lg bg-gradient-to-br from-primary to-brand text-white flex items-center justify-center">
          <Workflow size={17} />
        </span>
        <div className="flex-1 min-w-0">
          <h2 className="text-lg font-semibold leading-tight">Automations</h2>
          <div className="text-xs text-fg-2 truncate">
            {ctx.boardName} · {list ? `${enabledCount} active` : "loading…"}
          </div>
        </div>
        {!readOnly && !editing && (
          <button className="btn-primary btn-sm" onClick={() => edit(draft("", defaultTrigger(ctx.ofType("status").length ? "status_changed" : "item_created", ctx), [defaultAction("notify", ctx)]))}>
            <Plus size={14} /> Create
          </button>
        )}
        <button className="icon-btn" onClick={onClose} aria-label="Close">
          <X size={18} />
        </button>
      </div>

      {editing ? (
        <Builder
          key={editKey}
          initial={editing}
          ctx={ctx}
          env={env}
          onCancel={() => setEditing(null)}
          onSaved={(a) => {
            setList((l) => (l ? (l.some((x) => x.id === a.id) ? l.map((x) => (x.id === a.id ? a : x)) : [...l, a]) : [a]));
            setEditing(null);
            setTab("board");
          }}
        />
      ) : (
        <>
          <Tabs<TabId>
            className="px-4 mt-2"
            value={tab}
            onChange={setTab}
            tabs={[
              { id: "board", label: "Board automations", count: list?.length },
              { id: "recipes", label: "Recipes" },
              { id: "log", label: "Run log" },
            ]}
          />
          <div className="flex-1 overflow-y-auto">
            {tab === "board" && (
              <div className="p-5 grid gap-3 content-start">
                {!readOnly && <DescribeIt ctx={ctx} onDraft={edit} />}
                {readOnly && <div className="text-xs text-fg-2 bg-surface-2 rounded-md px-3 py-2">You have view-only access — ask a board editor to change automations.</div>}
                {!list && <div className="py-10 flex justify-center"><Spinner /></div>}
                {list && !list.length && (
                  <EmptyState
                    icon="⚡"
                    title="Automate the busywork"
                    action={!readOnly && <button className="btn-outline" onClick={() => setTab("recipes")}>Browse recipes</button>}
                  >
                    Let ProjectOS move items, notify teammates, fill columns with AI and more — whenever something happens on this board.
                  </EmptyState>
                )}
                {list?.map((a) => (
                  <AutomationCard
                    key={a.id}
                    a={a}
                    ctx={ctx}
                    readOnly={readOnly}
                    onToggle={(v) => toggle(a, v)}
                    onDelete={() => remove(a)}
                    onEdit={() => edit({ id: a.id, name: a.name, enabled: !!a.enabled, trigger: a.trigger, conditions: a.conditions ?? [], actions: a.actions })}
                    onRan={() => setTimeout(load, 1500)}
                  />
                ))}
              </div>
            )}
            {tab === "recipes" && (
              <div className="p-5 grid gap-4 content-start">
                {!readOnly && <DescribeIt ctx={ctx} onDraft={edit} />}
                <div>
                  <div className="flex items-center gap-1.5 mb-2">
                    <Zap size={14} className="text-warning" />
                    <h3 className="text-sm font-semibold">Popular recipes</h3>
                    <span className="text-xs text-fg-3">— filled in with this board's columns</span>
                  </div>
                  <Recipes ctx={ctx} readOnly={readOnly} onPick={edit} />
                </div>
              </div>
            )}
            {tab === "log" && <RunLog runs={runs} loading={runsLoading} reload={loadRuns} onOpenItem={openItem} />}
          </div>
        </>
      )}
    </div>
  );
}
