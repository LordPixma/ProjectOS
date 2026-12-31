// Shared domain types used by both the Worker API and the React client.

export type ID = string;

export type Role = "owner" | "admin" | "member" | "viewer" | "guest";
export type BoardRole = "owner" | "editor" | "viewer";

export interface User {
  id: ID;
  email: string;
  name: string;
  color: string;
  title?: string | null;
  avatar_key?: string | null;
  created_at?: number;
  last_seen_at?: number | null;
}

export interface Workspace {
  id: ID;
  name: string;
  description?: string | null;
  icon?: string | null;
  color: string;
  owner_id: ID;
  role?: Role;
  created_at: number;
}

export interface Member extends User {
  role: Role;
}

export interface Team {
  id: ID;
  workspace_id: ID;
  name: string;
  color: string;
  member_ids: ID[];
}

export interface Folder {
  id: ID;
  workspace_id: ID;
  parent_id: ID | null;
  name: string;
  color?: string | null;
  position: number;
}

export type BoardKind = "public" | "private" | "shareable";

export interface BoardSummary {
  id: ID;
  workspace_id: ID;
  folder_id: ID | null;
  name: string;
  kind: BoardKind;
  icon?: string | null;
  position: number;
  is_template?: number;
  updated_at: number;
}

export interface Board extends BoardSummary {
  description?: string | null;
  item_noun: string;
  owner_id: ID;
  settings: BoardSettings;
  share_token?: string | null;
  created_at: number;
  archived_at?: number | null;
  my_role?: BoardRole;
  /** you are a guest here: no changes to columns, groups, views or automations */
  guest?: boolean;
}

export interface BoardSettings {
  [k: string]: unknown;
}

export interface Group {
  id: ID;
  board_id: ID;
  name: string;
  color: string;
  position: number;
  collapsed: number;
}

export type ColumnType =
  | "text"
  | "long_text"
  | "status"
  | "people"
  | "date"
  | "timeline"
  | "numbers"
  | "dropdown"
  | "tags"
  | "checkbox"
  | "link"
  | "email"
  | "phone"
  | "rating"
  | "progress"
  | "formula"
  | "files"
  | "time_tracking"
  | "board_relation"
  | "mirror"
  | "dependency"
  | "location"
  | "color"
  | "vote"
  | "creation_log"
  | "last_updated"
  | "item_id";

export interface StatusLabel {
  id: string;
  label: string;
  color: string;
  done?: boolean;
}

export interface ColumnSettings {
  labels?: StatusLabel[]; // status
  options?: { id: string; label: string; color?: string }[]; // dropdown / tags
  unit?: string; // numbers
  unitPosition?: "left" | "right";
  decimals?: number;
  summary?: "sum" | "avg" | "min" | "max" | "count" | "none";
  max?: number; // rating
  formula?: string; // formula
  boardIds?: ID[]; // board_relation
  relationColumnId?: ID; // mirror
  mirrorColumnId?: ID; // mirror
  statusColumnIds?: ID[]; // progress
  includeTime?: boolean; // date
  multiple?: boolean; // people
  [k: string]: unknown;
}

export interface Column {
  id: ID;
  board_id: ID;
  title: string;
  type: ColumnType;
  description?: string | null;
  settings: ColumnSettings;
  width: number;
  position: number;
  is_subitem: number;
}

// ---- Column value shapes -------------------------------------------------
export type StatusValue = { label: string } | null; // label id
export type PeopleValue = { ids: ID[] } | null;
export type DateValue = { date: string; time?: string } | null; // YYYY-MM-DD
export type TimelineValue = { from: string; to: string } | null;
export type DropdownValue = { ids: string[] } | null;
export type LinkValue = { url: string; text?: string } | null;
export type CheckboxValue = { checked: boolean } | null;
export type FilesValue = { ids: ID[] } | null;
export type TimeTrackingValue = { running: boolean; startedAt?: number; total: number } | null;
export type RelationValue = { ids: ID[] } | null;
export type DependencyValue = { ids: ID[] } | null;
export type LocationValue = { address: string; lat?: number; lng?: number } | null;
export type VoteValue = { ids: ID[] } | null;

export type ColumnValue = unknown;
export type ItemValues = Record<ID, ColumnValue>;

export interface Item {
  id: ID;
  board_id: ID;
  group_id: ID;
  parent_id: ID | null;
  name: string;
  vals: ItemValues;
  position: number;
  created_by: ID | null;
  created_at: number;
  updated_at: number;
  archived_at?: number | null;
  update_count?: number;
  // populated in cross-board contexts
  board_name?: string;
  group_name?: string;
}

export interface Update {
  id: ID;
  item_id: ID;
  board_id: ID;
  parent_id: ID | null;
  user_id: ID;
  body: string;
  pinned: number;
  created_at: number;
  edited_at: number | null;
  reactions: { emoji: string; user_ids: ID[] }[];
  seen_by?: ID[];
}

export interface FileRecord {
  id: ID;
  board_id: ID | null;
  item_id: ID | null;
  update_id: ID | null;
  column_id: ID | null;
  name: string;
  size: number;
  mime: string;
  uploaded_by: ID | null;
  created_at: number;
}

export interface Activity {
  id: ID;
  board_id: ID;
  item_id: ID | null;
  user_id: ID | null;
  action: string;
  column_id: ID | null;
  old_value: string | null;
  new_value: string | null;
  created_at: number;
  item_name?: string;
}

export interface Notification {
  id: ID;
  user_id: ID;
  actor_id: ID | null;
  type: string;
  workspace_id: ID | null;
  board_id: ID | null;
  item_id: ID | null;
  update_id: ID | null;
  text: string;
  read_at: number | null;
  created_at: number;
}

export type ViewType = "table" | "kanban" | "calendar" | "timeline" | "chart" | "form" | "files" | "workload";

export interface FilterRule {
  columnId: ID; // "name" | "group" | column id
  op:
    | "is"
    | "is_not"
    | "contains"
    | "not_contains"
    | "empty"
    | "not_empty"
    | "gt"
    | "lt"
    | "before"
    | "after"
    | "me";
  value?: unknown;
}

export interface ViewSettings {
  filters?: FilterRule[];
  filterMode?: "and" | "or";
  search?: string;
  sort?: { columnId: ID; dir: "asc" | "desc" }[];
  hiddenColumns?: ID[];
  cardColumns?: ID[] | null; // kanban
  calendarMode?: "month" | "week"; // calendar
  timelineZoom?: "days" | "weeks" | "months"; // timeline
  effortColumnId?: ID | null; // workload
  capacity?: number; // workload
  workloadIncludeDone?: boolean; // workload
  groupBy?: ID | null; // kanban / table regrouping
  dateColumnId?: ID; // calendar
  timelineColumnId?: ID; // timeline
  personColumnId?: ID; // workload
  chart?: { type: "bar" | "pie" | "donut" | "line"; xColumnId: ID; yColumnId?: ID; agg?: "count" | "sum" | "avg" };
  form?: FormSettings;
  [k: string]: unknown;
}

export interface FormSettings {
  title: string;
  description?: string;
  fields: { columnId: ID; label?: string; required?: boolean; help?: string }[];
  groupId?: ID;
  submitText?: string;
  successMessage?: string;
  isPublic?: boolean;
}

export interface View {
  id: ID;
  board_id: ID;
  name: string;
  type: ViewType;
  settings: ViewSettings;
  owner_id: ID | null;
  position: number;
  public_token?: string | null;
}

export interface BoardBundle {
  board: Board;
  groups: Group[];
  columns: Column[];
  items: Item[];
  views: View[];
  members: Member[];
  // items from related boards referenced by board_relation / dependency columns
  related: Record<ID, { id: ID; name: string; board_id: ID; vals: ItemValues }>;
  relatedColumns: Column[];
}

// ---- Automations --------------------------------------------------------
export type TriggerType =
  | "item_created"
  | "column_changed"
  | "status_changed"
  | "person_assigned"
  | "item_moved_to_group"
  | "update_created"
  | "date_arrives"
  | "recurring"
  | "subitem_created"
  | "form_submitted";

export interface AutomationTrigger {
  type: TriggerType;
  columnId?: ID;
  value?: unknown; // e.g. status label id for status_changed (to)
  fromValue?: unknown;
  groupId?: ID;
  offsetDays?: number; // date_arrives: negative = before
  hour?: number; // date_arrives / recurring hour (UTC)
  every?: "day" | "weekday" | "week" | "month";
  weekday?: number; // 0-6
  monthDay?: number;
}

export interface AutomationCondition {
  columnId: ID;
  op: FilterRule["op"];
  value?: unknown;
}

export type ActionType =
  | "set_column"
  | "set_status"
  | "assign_person"
  | "clear_column"
  | "set_date_today"
  | "move_to_group"
  | "move_to_board"
  | "create_item"
  | "create_subitem"
  | "duplicate_item"
  | "archive_item"
  | "delete_item"
  | "notify"
  | "create_update"
  | "send_email"
  | "webhook"
  | "ai_fill"
  | "wait";

export interface AutomationAction {
  type: ActionType;
  columnId?: ID;
  value?: unknown;
  groupId?: ID;
  boardId?: ID;
  userIds?: ID[];
  peopleColumnId?: ID; // notify / email people in this column
  text?: string; // templated: {item.name}, {column:<id>}, {board.name}, {user.name}
  url?: string;
  prompt?: string; // ai_fill
  minutes?: number; // wait
  name?: string; // create_item
}

export interface Automation {
  id: ID;
  board_id: ID;
  name: string;
  enabled: number;
  trigger: AutomationTrigger;
  conditions: AutomationCondition[];
  actions: AutomationAction[];
  created_by: ID | null;
  created_at: number;
  run_count: number;
  last_run_at: number | null;
}

export interface Dashboard {
  id: ID;
  workspace_id: ID;
  name: string;
  board_ids: ID[];
  created_by: ID | null;
  position: number;
  created_at: number;
}

export type WidgetType = "number" | "chart" | "battery" | "workload" | "list" | "text" | "goal" | "countdown";

export interface Widget {
  id: ID;
  dashboard_id: ID;
  type: WidgetType;
  title: string;
  settings: {
    boardIds?: ID[];
    columnId?: ID;
    agg?: "count" | "sum" | "avg" | "min" | "max";
    chartType?: "bar" | "pie" | "donut" | "line";
    groupByColumnId?: ID;
    filters?: FilterRule[];
    text?: string;
    goalId?: ID;
    date?: string;
    limit?: number;
    [k: string]: unknown;
  };
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Doc {
  id: ID;
  workspace_id: ID;
  folder_id: ID | null;
  item_id: ID | null;
  title: string;
  icon?: string | null;
  content: string;
  created_by: ID | null;
  updated_by: ID | null;
  position: number;
  created_at: number;
  updated_at: number;
}

export interface Goal {
  id: ID;
  workspace_id: ID;
  parent_id: ID | null;
  title: string;
  description?: string | null;
  owner_id: ID | null;
  due_date: string | null;
  target: {
    kind: "number" | "percent" | "boolean" | "items";
    start?: number;
    target?: number;
    current?: number;
    unit?: string;
    boardId?: ID;
    statusColumnId?: ID;
  };
  status: "on_track" | "at_risk" | "off_track" | "done";
  created_at: number;
  updated_at: number;
  progress?: number;
}

// ---- Realtime -----------------------------------------------------------
export type RealtimeEvent =
  | { t: "item.upsert"; item: Item }
  | { t: "item.delete"; id: ID }
  | { t: "items.reorder"; items: { id: ID; group_id: ID; position: number }[] }
  | { t: "group.upsert"; group: Group }
  | { t: "group.delete"; id: ID }
  | { t: "column.upsert"; column: Column }
  | { t: "column.delete"; id: ID }
  | { t: "board.update"; board: Partial<Board> & { id: ID } }
  | { t: "view.upsert"; view: View }
  | { t: "view.delete"; id: ID }
  | { t: "update.upsert"; update: Update }
  | { t: "update.delete"; id: ID; item_id: ID }
  | { t: "presence"; users: PresenceEntry[] }
  | { t: "notification"; notification: Notification }
  | { t: "doc.update"; id: ID; title: string; content: string; by: ID; updated_at: number }
  | { t: "automation.run"; automation_id: ID; status: string; item_id?: ID | null }
  | { t: "typing" | "cursor"; userId: ID; name: string; color: string; [k: string]: unknown };

export interface PresenceEntry {
  userId: ID;
  name: string;
  color: string;
  itemId?: ID | null;
  connId: string;
}

// ---- Domain events (Queue) ---------------------------------------------
/** A notification on its way to someone's devices. */
export interface PushMessage {
  userId: ID;
  id: ID; // of the notification
  title: string;
  body: string;
  url: string;
  attempt: number;
  only?: ID[]; // retries: just the devices that didn't get it
}

export interface DomainEvent {
  type:
    | "item.created"
    | "item.updated"
    | "item.moved"
    | "item.deleted"
    | "update.created"
    | "form.submitted"
    | "column.changed"
    | "board.index" // internal: (re)embed every item on a board after bulk creation
    | "webhook.deliver" // internal: one webhook delivery (first test, or a retry)
    | "push.deliver" // internal: one notification to a person's devices
    | "calendar.sync"; // internal: bring userId's connected calendars up to date
  workspaceId: ID;
  boardId: ID;
  itemId?: ID;
  userId?: ID | null;
  columnId?: ID;
  oldValue?: unknown;
  newValue?: unknown;
  groupId?: ID;
  fromGroupId?: ID;
  updateId?: ID;
  parentId?: ID | null;
  depth?: number; // automation chain depth (loop guard)
  webhook?: { id: ID; delivery: ID; event: string; body: string; attempt: number }; // webhook.deliver only
  push?: PushMessage; // push.deliver only
  at: number;
}

export interface TimeEntry {
  id: ID;
  item_id: ID;
  column_id: ID;
  /** null: tracked before entries recorded who did it */
  user_id: ID | null;
  started_at: number;
  /** null while the timer runs */
  seconds: number | null;
  note: string | null;
  item_name: string;
  board_id: ID;
  board_name: string;
  user_name: string | null;
}
