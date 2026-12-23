// Automations and filter rules in plain language: column titles, label text and emails instead of internal ids.
import { z } from "zod";
import type { AuthUser } from "../env";
import type { Automation, AutomationAction, AutomationTrigger, Column, ColumnType, FilterRule, Group } from "../../shared/types";
import { findColumn, findGroup, findPerson, PlainError, same, toStored, type Bundle, type Json, type Person } from "./plain";

/** The parts of a board that rules refer to. For dashboards, `columns` spans several boards. */
export type Names = Pick<Bundle, "columns" | "groups" | "members">;
const CREATOR = "__creator__";
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
const DAY_WORDS = ["today", "tomorrow", "yesterday", "next_week"];

// ---- Input shapes --------------------------------------------------------------

const ref = z.string().min(1).max(200);
/** Name, email, id, or the `{ id, name }` that responses use. */
const person = z.union([ref, z.looseObject({ id: ref }).transform((p) => p.id)]);
const people = z.array(person).min(1).max(50);
const message = z.string().max(5000);
const hour = z.number().int().min(0).max(23).default(8);
/** A list of variants told apart by `type`, with an error that names the choices. */
const variants = <T extends Record<string, z.ZodRawShape>>(what: string, shapes: T) =>
  z.discriminatedUnion("type", Object.entries(shapes).map(([type, shape]) => z.strictObject({ type: z.literal(type), ...shape })) as never, { error: (i) => (i.code === "invalid_union" ? `type isn't a known ${what}. Use one of: ${Object.keys(shapes).join(", ")}.` : undefined) }) as unknown as z.ZodType<Json & { type: keyof T & string }>;

export const triggerInput = variants("trigger", {
  status_changed: { column: ref, from: ref.optional(), to: ref.optional() },
  column_changed: { column: ref.optional() },
  person_assigned: { column: ref.optional(), person: person.optional() },
  item_created: { group: ref.optional() },
  subitem_created: {},
  item_moved_to_group: { group: ref.optional() },
  update_created: {},
  form_submitted: {},
  date_arrives: { column: ref, days: z.number().int().min(-365).max(365).default(0), hour },
  recurring: { every: z.enum(["day", "weekday", "week", "month"]), weekday: z.enum(WEEKDAYS).optional(), day_of_month: z.number().int().min(1).max(28).optional(), hour },
});
export const actionInput = variants("action", {
  set_status: { column: ref, value: ref },
  set_column: { column: ref, value: z.unknown().optional().describe("Required") },
  clear_column: { column: ref },
  set_date_today: { column: ref },
  assign_person: { column: ref, people },
  move_to_group: { group: ref },
  create_item: { name: z.string().trim().min(1).max(500), group: ref.optional() },
  create_subitem: { name: z.string().trim().min(1).max(500) },
  duplicate_item: {},
  archive_item: {},
  delete_item: {},
  notify: { people: people.optional(), people_column: ref.optional(), text: message.optional() },
  send_email: { people: people.optional(), people_column: ref.optional(), text: message.optional() },
  create_update: { text: message.min(1) },
  webhook: { url: z.url({ protocol: /^https$/, error: "must be a full https:// address" }) },
  ai_fill: { column: ref, prompt: z.string().trim().min(1).max(2000) },
  wait: { minutes: z.number().int().min(1).max(525_600) },
});
export const conditionInput = z.strictObject({
  column: ref.describe("Column title or id, or `name` or `group`"),
  op: z.enum(["is", "is_not", "contains", "not_contains", "gt", "lt", "before", "after", "empty", "not_empty", "me"]),
  value: z.union([z.string(), z.number(), z.boolean()]).optional(),
});
export interface RuleInput { trigger?: Json & { type: string }; conditions?: z.output<typeof conditionInput>[]; actions?: (Json & { type: string })[] }

// ---- Names ↔ ids ---------------------------------------------------------------

/** A column's title, or its id when the title alone would be ambiguous. */
export function columnRef(b: Names, id: string | undefined) {
  if (!id || id === "name" || id === "group") return id;
  const col = b.columns.find((c) => c.id === id);
  return !col || ["name", "group"].includes(col.title.trim().toLowerCase()) || findColumn(b as Bundle, col.title).id !== id ? id : col.title;
}
const groupRef = (b: Names, id: string | undefined) => {
  const g = b.groups.find((x: Group) => x.id === id);
  return g && b.groups.find((x: Group) => same(x.name, g.name)) === g ? g.name : id;
};
const personRef = (b: Names, id: string) => (id === CREATOR ? { id: "creator", name: "Item creator" } : { id, name: b.members.find((m: Person) => m.id === id)?.name ?? null });

function column(b: Names, title: unknown, types: ColumnType[] | undefined, what: string) {
  const col = findColumn(b as Bundle, String(title));
  if (types && !types.includes(col.type)) throw new PlainError(`${what} needs a ${types.join(" or ")} column, and ${col.title} is a ${col.type} column.`);
  return col;
}
const status = (b: Names, col: Column, v: unknown, me: AuthUser) => (toStored(b as Bundle, col, v, me, new Set()) as { label: string }).label;
const labelText = (col: Column | undefined, id: unknown) => col?.settings.labels?.find((l) => l.id === id)?.label ?? id;
const optionText = (col: Column | undefined, id: unknown) => col?.settings.options?.find((o) => o.id === id)?.label ?? id;
const persons = (b: Names, list: unknown, me: AuthUser) => [...new Set((list as string[]).map((p) => (same(p, "creator") ? CREATOR : findPerson(b as Bundle, p, me))))];

// ---- Conditions and filters -----------------------------------------------------

const TEXT_OPS = ["contains", "not_contains", "is", "is_not", "empty", "not_empty"];
const CHOICE_OPS = ["is", "is_not", "empty", "not_empty"];
const FILTERABLE: ColumnType[] = ["status", "people", "dropdown", "tags", "checkbox", "text", "numbers", "date"];

function opsFor(col: Column | "name" | "group", widget: boolean): string[] {
  if (col === "name") return ["contains", "not_contains", "is"];
  if (col === "group") return ["is", "is_not"];
  switch (col.type) {
    case "status": case "dropdown": case "tags": return CHOICE_OPS;
    case "people": return widget ? [...CHOICE_OPS, "me"] : CHOICE_OPS;
    case "numbers": case "rating": return ["gt", "lt", "empty", "not_empty"];
    case "date": case "timeline": return ["before", "after", "empty", "not_empty"];
    case "checkbox": return widget ? ["not_empty", "empty"] : ["is"];
    default: return TEXT_OPS;
  }
}

/** `{ column: "Status", op: "is", value: "Done" }` → stored rule. `widget`: a dashboard filter rather than an automation condition. */
export function ruleIn(b: Names, r: z.output<typeof conditionInput>, me: AuthUser, widget = false): FilterRule {
  const key = r.column.trim().toLowerCase();
  const special = key === "name" || (key === "group" && !widget) ? (key as "name" | "group") : null;
  const col = special ?? findColumn(b as Bundle, r.column);
  const title = typeof col === "string" ? col : col.title;
  if (widget && typeof col !== "string" && !FILTERABLE.includes(col.type)) throw new PlainError(`Widgets can't filter by ${title}, a ${col.type} column.`);
  const ops = opsFor(col, widget);
  if (!ops.includes(r.op)) throw new PlainError(`"${r.op}" doesn't work with ${title}. Use one of: ${ops.join(", ")}.`);
  const columnId = typeof col === "string" ? col : col.id;
  const op = r.op as FilterRule["op"];
  if (["empty", "not_empty", "me"].includes(op)) return { columnId, op };
  if (r.value === undefined || r.value === "") throw new PlainError(`The rule on ${title} needs a value.`);
  const wrap = (id: string) => (widget ? [id] : id);
  if (col === "group") return { columnId, op, value: findGroup(b as Bundle, String(r.value)).id };
  if (col === "name") return { columnId, op, value: String(r.value) };
  switch (col.type) {
    case "status": return { columnId, op, value: wrap(status(b, col, r.value, me)) };
    case "dropdown":
    case "tags": {
      const o = col.settings.options?.find((x) => x.id === r.value || same(x.label, String(r.value)));
      if (!o) throw new PlainError(`"${r.value}" isn't an option of ${title}. Options: ${(col.settings.options ?? []).map((x) => x.label).join(", ") || "none yet"}.`);
      return { columnId, op, value: wrap(o.id) };
    }
    case "people": return { columnId, op, value: wrap(findPerson(b as Bundle, String(r.value), me)) };
    case "checkbox": return { columnId, op, value: /^(true|yes|checked|1)$/i.test(String(r.value)) ? "true" : "false" };
    case "date":
    case "timeline": {
      const word = String(r.value).trim().toLowerCase();
      return { columnId, op, value: DAY_WORDS.includes(word) ? word : (toStored(b as Bundle, { ...col, type: "date" }, r.value, me, new Set()) as { date: string }).date };
    }
    case "numbers":
    case "rating": return { columnId, op, value: String(toStored(b as Bundle, col, r.value, me, new Set())) };
    default: return { columnId, op, value: String(r.value) };
  }
}

export function ruleOut(b: Names, r: FilterRule) {
  const col = b.columns.find((c) => c.id === r.columnId);
  const v = Array.isArray(r.value) ? r.value[0] : r.value;
  const value =
    v === undefined || v === null || ["empty", "not_empty", "me"].includes(r.op) ? undefined
    : r.columnId === "group" ? groupRef(b, String(v))
    : col?.type === "status" ? labelText(col, v)
    : col?.type === "dropdown" || col?.type === "tags" ? optionText(col, v)
    : col?.type === "checkbox" ? String(v) === "true"
    : col?.type === "numbers" || col?.type === "rating" ? Number(v)
    : v;
  return { column: columnRef(b, r.columnId)!, op: r.op, ...(value === undefined ? {} : { value }) };
}

// ---- Automations ----------------------------------------------------------------

const SETTABLE: ColumnType[] = ["text", "long_text", "numbers", "date", "timeline", "dropdown", "tags", "checkbox", "link", "email", "phone", "rating", "location", "color"];
const AI_FILLABLE: ColumnType[] = ["text", "long_text", "status", "dropdown", "tags", "numbers", "rating", "date", "email", "phone", "link", "location"];
/** Actions that work without an item, so they can run on a schedule. */
const ITEMLESS = ["notify", "send_email", "webhook", "create_item", "wait"];

function triggerIn(b: Names, t: Json & { type: string }, me: AuthUser): AutomationTrigger {
  const type = t.type as AutomationTrigger["type"];
  switch (type) {
    case "status_changed": {
      const col = column(b, t.column, ["status"], type);
      return { type, columnId: col.id, ...(t.to ? { value: status(b, col, t.to, me) } : {}), ...(t.from ? { fromValue: status(b, col, t.from, me) } : {}) };
    }
    case "column_changed": return { type, ...(t.column ? { columnId: column(b, t.column, undefined, type).id } : {}) };
    case "person_assigned": return { type, ...(t.column ? { columnId: column(b, t.column, ["people"], type).id } : {}), ...(t.person ? { value: findPerson(b as Bundle, String(t.person), me) } : {}) };
    case "item_created":
    case "item_moved_to_group": return { type, ...(t.group ? { groupId: findGroup(b as Bundle, String(t.group)).id } : {}) };
    case "date_arrives": return { type, columnId: column(b, t.column, ["date", "timeline"], type).id, offsetDays: t.days as number, hour: t.hour as number };
    case "recurring": {
      if (t.weekday && t.every !== "week") throw new PlainError('trigger: weekday only applies when every is "week".');
      if (t.day_of_month && t.every !== "month") throw new PlainError('trigger: day_of_month only applies when every is "month".');
      return { type, every: t.every as AutomationTrigger["every"], hour: t.hour as number, ...(t.every === "week" ? { weekday: t.weekday ? WEEKDAYS.indexOf(t.weekday as (typeof WEEKDAYS)[number]) : 1 } : {}), ...(t.every === "month" ? { monthDay: (t.day_of_month as number) ?? 1 } : {}) };
    }
    default: return { type };
  }
}

function triggerOut(b: Names, t: AutomationTrigger): Json {
  const col = b.columns.find((c) => c.id === t.columnId);
  const about = { ...(t.columnId ? { column: columnRef(b, t.columnId) } : {}), ...(t.groupId ? { group: groupRef(b, t.groupId) } : {}) };
  switch (t.type) {
    case "status_changed": return { type: t.type, ...about, ...(t.fromValue ? { from: labelText(col, t.fromValue) } : {}), ...(t.value ? { to: labelText(col, t.value) } : {}) };
    case "person_assigned": return { type: t.type, ...about, ...(t.value ? { person: personRef(b, String(t.value)) } : {}) };
    case "date_arrives": return { type: t.type, ...about, days: t.offsetDays ?? 0, hour: t.hour ?? 8 };
    case "recurring": return { type: t.type, every: t.every ?? "day", ...(t.every === "week" ? { weekday: WEEKDAYS[t.weekday ?? 1] } : {}), ...(t.every === "month" ? { day_of_month: t.monthDay ?? 1 } : {}), hour: t.hour ?? 8 };
    default: return { type: t.type, ...about };
  }
}

function actionIn(b: Names, a: Json & { type: string }, me: AuthUser, tags: Set<Column>): AutomationAction {
  const type = a.type as AutomationAction["type"];
  switch (type) {
    case "set_status": {
      const col = column(b, a.column, ["status"], type);
      return { type, columnId: col.id, value: status(b, col, a.value, me) };
    }
    case "set_column": {
      const col = column(b, a.column, undefined, type);
      if (col.type === "status" || col.type === "people") throw new PlainError(`${col.title} is a ${col.type} column. Use ${col.type === "status" ? "set_status" : "assign_person"} for it.`);
      if (!SETTABLE.includes(col.type)) throw new PlainError(`${col.title} is a ${col.type} column and can't be set by an automation.`);
      const v = toStored(b as Bundle, col, a.value ?? null, me, tags);
      if (v === null || v === undefined) throw new PlainError(`set_column needs a value for ${col.title}. Use clear_column to empty it.`);
      // the shapes the app's own editor saves
      const value = ["dropdown", "tags"].includes(col.type) ? (v as { ids: string[] }).ids : col.type === "checkbox" ? (v as { checked: boolean }).checked : col.type === "date" ? (v as { date: string }).date : col.type === "location" ? (v as { address: string }).address : v;
      return { type, columnId: col.id, value };
    }
    case "clear_column": {
      const col = column(b, a.column, undefined, type);
      if (![...SETTABLE, "status", "people"].includes(col.type)) throw new PlainError(`${col.title} is a ${col.type} column and can't be cleared by an automation.`);
      return { type, columnId: col.id };
    }
    case "set_date_today": return { type, columnId: column(b, a.column, ["date"], type).id };
    case "assign_person": return { type, columnId: column(b, a.column, ["people"], type).id, userIds: persons(b, a.people, me) };
    case "ai_fill": return { type, columnId: column(b, a.column, AI_FILLABLE, type).id, prompt: a.prompt as string };
    case "move_to_group": return { type, groupId: findGroup(b as Bundle, String(a.group)).id };
    case "create_item": return { type, name: a.name as string, groupId: a.group ? findGroup(b as Bundle, String(a.group)).id : b.groups[0]?.id };
    case "create_subitem": return { type, name: a.name as string };
    case "notify":
    case "send_email":
      if (!a.people && !a.people_column) throw new PlainError(`${type} needs people, people_column or both.`);
      return { type, userIds: a.people ? persons(b, a.people, me) : [], ...(a.people_column ? { peopleColumnId: column(b, a.people_column, ["people"], type).id } : {}), text: (a.text as string) ?? "" };
    case "create_update": return { type, text: a.text as string };
    case "webhook": return { type, url: a.url as string };
    case "wait": return { type, minutes: a.minutes as number };
    default: return { type };
  }
}

function actionOut(b: Names, a: AutomationAction): Json {
  const col = b.columns.find((c) => c.id === a.columnId);
  const ids = Array.isArray(a.value) ? a.value : ((a.value as { ids?: string[] } | null)?.ids ?? []);
  const value =
    a.type === "set_status" ? labelText(col, a.value)
    : col?.type === "dropdown" || col?.type === "tags" ? ids.map((id) => optionText(col, id))
    : col?.type === "checkbox" && a.value && typeof a.value === "object" ? !!(a.value as { checked?: boolean }).checked
    : a.value;
  return {
    type: a.type,
    ...(a.columnId ? { column: columnRef(b, a.columnId) } : {}),
    ...(a.value !== undefined && ["set_status", "set_column"].includes(a.type) ? { value } : {}),
    ...(a.name !== undefined ? { name: a.name } : {}),
    ...(a.groupId ? { group: groupRef(b, a.groupId) } : {}),
    ...(a.boardId ? { board_id: a.boardId } : {}),
    ...(a.userIds?.length ? { people: a.userIds.map((id) => personRef(b, id)) } : {}),
    ...(a.peopleColumnId ? { people_column: columnRef(b, a.peopleColumnId) } : {}),
    ...(a.text !== undefined ? { text: a.text } : {}),
    ...(a.url ? { url: a.url } : {}),
    ...(a.prompt ? { prompt: a.prompt } : {}),
    ...(a.minutes ? { minutes: a.minutes } : {}),
  };
}

export const automationOut = (b: Bundle, a: Automation) => ({
  id: a.id,
  board_id: a.board_id,
  name: a.name,
  enabled: !!a.enabled,
  trigger: triggerOut(b, a.trigger),
  conditions: a.conditions.map((c) => ruleOut(b, c)),
  actions: a.actions.map((x) => actionOut(b, x)),
  run_count: a.run_count,
  last_run_at: a.last_run_at ? new Date(a.last_run_at).toISOString() : null,
  created_at: new Date(a.created_at).toISOString(),
});

/** Checks the parts that were sent, together with the saved ones, and converts them. New tags are added to `tags`. */
export function automationIn(b: Bundle, input: RuleInput, me: AuthUser, tags: Set<Column>, saved?: Automation) {
  const out = {
    ...(input.trigger ? { trigger: triggerIn(b, input.trigger, me) } : {}),
    ...(input.conditions ? { conditions: input.conditions.map((c) => ruleIn(b, c, me)) } : {}),
    ...(input.actions ? { actions: input.actions.map((a) => actionIn(b, a, me, tags)) } : {}),
  };
  const trigger = out.trigger ?? saved?.trigger;
  const actions = out.actions ?? saved?.actions ?? [];
  if (Object.keys(out).length && trigger?.type === "recurring") {
    const bad = actions.find((a) => !ITEMLESS.includes(a.type));
    if (bad) throw new PlainError(`${bad.type} needs an item, so it can't run on a schedule. A recurring automation can use: ${ITEMLESS.join(", ")}.`);
    if (actions.some((a) => ["notify", "send_email"].includes(a.type) && !a.userIds?.some((u) => u !== CREATOR))) throw new PlainError("A recurring automation has no item to read people from, so name them in people.");
    if ((out.conditions ?? saved?.conditions)?.length) throw new PlainError("A recurring automation has no item to check, so it can't have conditions.");
  }
  if (out.actions?.every((a) => a.type === "wait")) throw new PlainError("Add an action besides wait.");
  return out;
}
