// Board templates + a generic "instantiate a board from a spec" used by templates, AI board builder and imports.
import type { Env } from "../env";
import type { ColumnSettings, ColumnType, ViewType, AutomationTrigger, AutomationAction } from "../../shared/types";
import { COLUMN_TYPE_MAP, DEFAULT_STATUS_LABELS, GROUP_COLORS, PRIORITY_LABELS, newId } from "../../shared/columns";
import { now, nextPosition } from "./db";

export interface BoardSpec {
  name: string;
  description?: string;
  icon?: string;
  itemNoun?: string;
  groups: { name: string; color?: string }[];
  columns: { title: string; type: ColumnType; settings?: ColumnSettings; width?: number }[];
  items?: { group?: number; name: string; vals?: Record<string, unknown>; subitems?: string[] }[];
  views?: { name: string; type: ViewType; settings?: Record<string, unknown> }[]; // settings may reference column titles via "@Title"
  automations?: { name: string; trigger: AutomationTrigger; actions: AutomationAction[] }[]; // columnId may be "@Title"
}

const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const status = (labels = DEFAULT_STATUS_LABELS) => ({ labels: labels.map((l) => ({ ...l })) });
const opts = (...names: string[]) => ({ options: names.map((label, i) => ({ id: `o${i + 1}`, label, color: ["#579bfc", "#a25ddc", "#00c875", "#fdab3d", "#ff158a", "#0086c0"][i % 6] })) });

/** Built on each call: in a Worker the clock stands at zero until a request arrives, so dates can't be worked out at startup. */
export const templates = (): Record<string, BoardSpec & { category: string; summary: string }> => ({
  project: {
    category: "Project management",
    summary: "Plan, track and deliver projects with owners, timelines and priorities.",
    name: "Project plan",
    icon: "🚀",
    itemNoun: "task",
    groups: [{ name: "This sprint", color: "#579bfc" }, { name: "Next up", color: "#a25ddc" }, { name: "Done", color: "#00c875" }],
    columns: [
      { title: "Owner", type: "people" },
      { title: "Status", type: "status", settings: status() },
      { title: "Priority", type: "status", settings: status(PRIORITY_LABELS) },
      { title: "Timeline", type: "timeline" },
      { title: "Due date", type: "date" },
      { title: "Estimate (h)", type: "numbers", settings: { summary: "sum", decimals: 0 } },
      { title: "Progress", type: "progress", settings: { statusColumnIds: ["@Status"] } },
      { title: "Files", type: "files" },
    ],
    items: [
      { group: 0, name: "Kick-off meeting", vals: { Status: "done", Priority: "high", "Due date": day(-2), "Estimate (h)": 2 } },
      { group: 0, name: "Define project scope", vals: { Status: "working", Priority: "critical", Timeline: { from: day(-1), to: day(4) }, "Due date": day(4), "Estimate (h)": 8 }, subitems: ["Gather requirements", "Stakeholder review"] },
      { group: 0, name: "Design mock-ups", vals: { Status: "stuck", Priority: "medium", Timeline: { from: day(2), to: day(9) }, "Due date": day(9), "Estimate (h)": 16 } },
      { group: 1, name: "Build MVP", vals: { Status: "todo", Priority: "high", Timeline: { from: day(10), to: day(24) }, "Due date": day(24), "Estimate (h)": 60 } },
      { group: 1, name: "QA & launch plan", vals: { Status: "todo", Priority: "low", Timeline: { from: day(20), to: day(28) }, "Due date": day(28), "Estimate (h)": 12 } },
    ],
    views: [
      { name: "Kanban", type: "kanban", settings: { groupBy: "@Status" } },
      { name: "Timeline", type: "timeline", settings: { timelineColumnId: "@Timeline" } },
      { name: "Calendar", type: "calendar", settings: { dateColumnId: "@Due date" } },
    ],
    automations: [
      { name: "Move done items to Done group", trigger: { type: "status_changed", columnId: "@Status", value: "done" }, actions: [{ type: "move_to_group", groupId: "#2" }] },
      { name: "Notify owner when stuck", trigger: { type: "status_changed", columnId: "@Status", value: "stuck" }, actions: [{ type: "notify", peopleColumnId: "@Owner", text: "⚠️ {item.name} is stuck" }] },
    ],
  },
  crm: {
    category: "Sales & CRM",
    summary: "Track leads and deals through your pipeline with values and close dates.",
    name: "Sales pipeline",
    icon: "💼",
    itemNoun: "deal",
    groups: [{ name: "Leads", color: "#579bfc" }, { name: "Negotiation", color: "#fdab3d" }, { name: "Won", color: "#00c875" }, { name: "Lost", color: "#df2f4a" }],
    columns: [
      { title: "Owner", type: "people" },
      { title: "Stage", type: "status", settings: { labels: [
        { id: "new", label: "New lead", color: "#579bfc" },
        { id: "qualified", label: "Qualified", color: "#a25ddc" },
        { id: "proposal", label: "Proposal", color: "#fdab3d" },
        { id: "won", label: "Won", color: "#00c875", done: true },
        { id: "lost", label: "Lost", color: "#df2f4a" },
      ] } },
      { title: "Deal value", type: "numbers", settings: { unit: "$", unitPosition: "left", summary: "sum", decimals: 0 } },
      { title: "Probability", type: "numbers", settings: { unit: "%", summary: "avg", decimals: 0 } },
      { title: "Forecast", type: "formula", settings: { formula: "ROUND({Deal value} * {Probability} / 100, 0)" } },
      { title: "Close date", type: "date" },
      { title: "Contact email", type: "email" },
      { title: "Phone", type: "phone" },
      { title: "Source", type: "dropdown", settings: opts("Website", "Referral", "Outbound", "Event") },
    ],
    items: [
      { group: 0, name: "Acme Corp", vals: { Stage: "new", "Deal value": 12000, Probability: 20, "Close date": day(30), Source: ["o1"] } },
      { group: 0, name: "Globex", vals: { Stage: "qualified", "Deal value": 45000, Probability: 40, "Close date": day(21), Source: ["o2"] } },
      { group: 1, name: "Initech", vals: { Stage: "proposal", "Deal value": 28000, Probability: 65, "Close date": day(10), Source: ["o3"] } },
      { group: 2, name: "Umbrella", vals: { Stage: "won", "Deal value": 60000, Probability: 100, "Close date": day(-5), Source: ["o4"] } },
    ],
    views: [{ name: "Pipeline", type: "kanban", settings: { groupBy: "@Stage" } }, { name: "Revenue chart", type: "chart", settings: { chart: { type: "bar", xColumnId: "@Stage", yColumnId: "@Deal value", agg: "sum" } } }],
    automations: [{ name: "Won deals move to Won", trigger: { type: "status_changed", columnId: "@Stage", value: "won" }, actions: [{ type: "move_to_group", groupId: "#2" }] }],
  },
  bugs: {
    category: "Software development",
    summary: "Triage, prioritise and squash bugs with severity and sprint tracking.",
    name: "Bug tracker",
    icon: "🐞",
    itemNoun: "bug",
    groups: [{ name: "New", color: "#df2f4a" }, { name: "In progress", color: "#fdab3d" }, { name: "Resolved", color: "#00c875" }],
    columns: [
      { title: "Reporter", type: "people" },
      { title: "Assignee", type: "people" },
      { title: "Status", type: "status", settings: { labels: [
        { id: "triage", label: "Triage", color: "#c4c4c4" },
        { id: "progress", label: "In progress", color: "#fdab3d" },
        { id: "review", label: "In review", color: "#a25ddc" },
        { id: "fixed", label: "Fixed", color: "#00c875", done: true },
        { id: "wontfix", label: "Won't fix", color: "#333333", done: true },
      ] } },
      { title: "Severity", type: "status", settings: status(PRIORITY_LABELS) },
      { title: "Component", type: "tags", settings: opts("API", "Web", "Mobile", "Infra") },
      { title: "Story points", type: "numbers", settings: { summary: "sum" } },
      { title: "Time spent", type: "time_tracking" },
      { title: "Steps to reproduce", type: "long_text" },
    ],
    items: [
      { group: 0, name: "Login button unresponsive on Safari", vals: { Status: "triage", Severity: "high", Component: ["o2"], "Story points": 3 } },
      { group: 1, name: "API returns 500 on empty payload", vals: { Status: "progress", Severity: "critical", Component: ["o1"], "Story points": 5 } },
      { group: 2, name: "Typo in onboarding email", vals: { Status: "fixed", Severity: "low", "Story points": 1 } },
    ],
    views: [{ name: "Board", type: "kanban", settings: { groupBy: "@Status" } }, { name: "Workload", type: "workload", settings: { personColumnId: "@Assignee" } }],
    automations: [{ name: "Notify assignee", trigger: { type: "person_assigned", columnId: "@Assignee" }, actions: [{ type: "notify", peopleColumnId: "@Assignee", text: "🐞 You were assigned {item.name}" }] }],
  },
  content: {
    category: "Marketing",
    summary: "Plan and publish content across channels on a shared calendar.",
    name: "Content calendar",
    icon: "📝",
    itemNoun: "post",
    groups: [{ name: "Ideas", color: "#a25ddc" }, { name: "In production", color: "#fdab3d" }, { name: "Published", color: "#00c875" }],
    columns: [
      { title: "Writer", type: "people" },
      { title: "Status", type: "status", settings: { labels: [
        { id: "idea", label: "Idea", color: "#c4c4c4" },
        { id: "draft", label: "Drafting", color: "#fdab3d" },
        { id: "review", label: "Review", color: "#a25ddc" },
        { id: "scheduled", label: "Scheduled", color: "#579bfc" },
        { id: "published", label: "Published", color: "#00c875", done: true },
      ] } },
      { title: "Channel", type: "dropdown", settings: opts("Blog", "LinkedIn", "Newsletter", "YouTube", "X") },
      { title: "Publish date", type: "date" },
      { title: "Link", type: "link" },
      { title: "Rating", type: "rating", settings: { max: 5 } },
    ],
    items: [
      { group: 0, name: "10 tips for remote teams", vals: { Status: "idea", Channel: ["o1"], "Publish date": day(14) } },
      { group: 1, name: "Product launch announcement", vals: { Status: "review", Channel: ["o1", "o2"], "Publish date": day(3) } },
      { group: 2, name: "Customer story: Globex", vals: { Status: "published", Channel: ["o3"], "Publish date": day(-7), Rating: 4 } },
    ],
    views: [{ name: "Calendar", type: "calendar", settings: { dateColumnId: "@Publish date" } }],
  },
  hiring: {
    category: "HR",
    summary: "Move candidates from application to offer with a clear pipeline.",
    name: "Recruiting pipeline",
    icon: "🧑‍💼",
    itemNoun: "candidate",
    groups: [{ name: "Applied", color: "#579bfc" }, { name: "Interviewing", color: "#fdab3d" }, { name: "Offer", color: "#00c875" }],
    columns: [
      { title: "Role", type: "dropdown", settings: opts("Engineer", "Designer", "PM", "Sales") },
      { title: "Stage", type: "status", settings: { labels: [
        { id: "screen", label: "Screening", color: "#579bfc" },
        { id: "interview", label: "Interview", color: "#fdab3d" },
        { id: "offer", label: "Offer sent", color: "#a25ddc" },
        { id: "hired", label: "Hired", color: "#00c875", done: true },
        { id: "rejected", label: "Rejected", color: "#df2f4a", done: true },
      ] } },
      { title: "Interviewer", type: "people" },
      { title: "Email", type: "email" },
      { title: "Score", type: "rating", settings: { max: 5 } },
      { title: "CV", type: "files" },
      { title: "Interview date", type: "date" },
    ],
    items: [
      { group: 0, name: "Jordan Lee", vals: { Role: ["o1"], Stage: "screen" } },
      { group: 1, name: "Sam Rivera", vals: { Role: ["o2"], Stage: "interview", "Interview date": day(2), Score: 4 } },
    ],
    views: [{ name: "Pipeline", type: "kanban", settings: { groupBy: "@Stage" } }, { name: "Application form", type: "form" }],
  },
  okr: {
    category: "Strategy",
    summary: "Set objectives and key results and track them to completion.",
    name: "OKRs",
    icon: "🎯",
    itemNoun: "key result",
    groups: [{ name: "Objective: Delight customers", color: "#00c875" }, { name: "Objective: Grow revenue", color: "#579bfc" }],
    columns: [
      { title: "Owner", type: "people" },
      { title: "Confidence", type: "status", settings: { labels: [
        { id: "on", label: "On track", color: "#00c875" },
        { id: "risk", label: "At risk", color: "#fdab3d" },
        { id: "off", label: "Off track", color: "#df2f4a" },
        { id: "done", label: "Achieved", color: "#037f4c", done: true },
      ] } },
      { title: "Current", type: "numbers" },
      { title: "Target", type: "numbers" },
      { title: "Attainment", type: "formula", settings: { formula: "IF({Target} > 0, ROUND({Current} / {Target} * 100, 0) & \"%\", \"\")" } },
      { title: "Quarter end", type: "date" },
    ],
    items: [
      { group: 0, name: "Raise NPS to 50", vals: { Confidence: "on", Current: 42, Target: 50, "Quarter end": day(60) } },
      { group: 1, name: "Close $1M new ARR", vals: { Confidence: "risk", Current: 380000, Target: 1000000, "Quarter end": day(60) } },
    ],
  },
  blank: {
    category: "Basic",
    summary: "Start from scratch with a simple status board.",
    name: "New board",
    icon: "📋",
    groups: [{ name: "Group title", color: "#579bfc" }, { name: "Group title", color: "#a25ddc" }],
    columns: [
      { title: "Person", type: "people" },
      { title: "Status", type: "status", settings: status() },
      { title: "Date", type: "date" },
    ],
    items: [{ group: 0, name: "Item 1" }, { group: 0, name: "Item 2" }, { group: 1, name: "Item 3" }],
  },
});

export function templateList() {
  return Object.entries(templates()).map(([id, t]) => ({ id, name: t.name, icon: t.icon, category: t.category, summary: t.summary, columns: t.columns.map((c) => c.type) }));
}

/** Create a whole board (groups, columns, items, views, automations) in one D1 batch. */
export async function instantiateBoard(env: Env, wsId: string, ownerId: string, spec: BoardSpec, opts: { folderId?: string | null; kind?: string; withItems?: boolean } = {}) {
  const t = now();
  const boardId = newId("b_");
  const position = await nextPosition(env.DB, "boards", "workspace_id = ?", wsId);
  const stmts: D1PreparedStatement[] = [];
  stmts.push(
    env.DB.prepare(
      "INSERT INTO boards (id, workspace_id, folder_id, name, description, kind, icon, item_noun, owner_id, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(boardId, wsId, opts.folderId ?? null, spec.name.slice(0, 200), spec.description ?? null, opts.kind ?? "public", spec.icon ?? null, spec.itemNoun ?? "item", ownerId, position, t, t),
    env.DB.prepare("INSERT INTO board_members (board_id, user_id, role) VALUES (?, ?, 'owner')").bind(boardId, ownerId),
  );
  const groupIds = spec.groups.map(() => newId("g_"));
  spec.groups.forEach((g, i) =>
    stmts.push(env.DB.prepare("INSERT INTO groups_ (id, board_id, name, color, position) VALUES (?, ?, ?, ?, ?)").bind(groupIds[i], boardId, g.name, g.color ?? GROUP_COLORS[i % GROUP_COLORS.length], (i + 1) * 1024)),
  );
  // "@Title" → column id, "#n" → group id
  const resolveRef = (v: unknown): unknown => {
    if (typeof v === "string" && v.startsWith("@")) return colIds[v.slice(1)] ?? v;
    if (typeof v === "string" && /^#\d+$/.test(v)) return groupIds[parseInt(v.slice(1), 10)] ?? v;
    if (Array.isArray(v)) return v.map(resolveRef);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveRef(x)]));
    return v;
  };
  const colIds: Record<string, string> = {};
  for (const c of spec.columns) colIds[c.title] = `${c.type.slice(0, 6)}_${newId("", 6)}`;
  spec.columns.forEach((c, i) => {
    const id = colIds[c.title];
    const def = COLUMN_TYPE_MAP[c.type];
    const settings = resolveRef({ ...(def?.defaultSettings?.() ?? {}), ...(c.settings ?? {}) });
    stmts.push(
      env.DB.prepare("INSERT INTO columns (id, board_id, title, type, settings, width, position) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(id, boardId, c.title, c.type, JSON.stringify(settings), c.width ?? def?.defaultWidth ?? 150, (i + 1) * 1024),
    );
  });
  if (opts.withItems !== false) {
    let p = 0;
    for (const it of spec.items ?? []) {
      const vals: Record<string, unknown> = {};
      for (const [title, raw] of Object.entries(it.vals ?? {})) {
        const col = spec.columns.find((c) => c.title === title);
        if (!col) continue;
        let v: unknown = raw;
        if (col.type === "status") v = { label: raw };
        else if (col.type === "date") v = { date: raw };
        else if (["dropdown", "tags", "people"].includes(col.type)) v = { ids: raw };
        vals[colIds[title]] = v;
      }
      const itemId = newId("i_");
      const gid = groupIds[it.group ?? 0] ?? groupIds[0];
      stmts.push(
        env.DB.prepare("INSERT INTO items (id, board_id, group_id, name, vals, position, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(itemId, boardId, gid, it.name, JSON.stringify(vals), (++p) * 1024, ownerId, t, t),
      );
      (it.subitems ?? []).forEach((s, j) =>
        stmts.push(
          env.DB.prepare("INSERT INTO items (id, board_id, group_id, parent_id, name, vals, position, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, '{}', ?, ?, ?, ?)").bind(newId("i_"), boardId, gid, itemId, s, (j + 1) * 1024, ownerId, t, t),
        ),
      );
    }
  }
  // default table view first
  stmts.push(env.DB.prepare("INSERT INTO views (id, board_id, name, type, settings, position, created_at) VALUES (?, ?, 'Main table', 'table', '{}', 0, ?)").bind(newId("v_"), boardId, t));
  (spec.views ?? []).forEach((v, i) => {
    let settings = resolveRef(v.settings ?? {}) as Record<string, unknown>;
    let token: string | null = null;
    if (v.type === "form") {
      token = newId("", 20);
      settings = { form: { title: spec.name, description: "", fields: spec.columns.filter((c) => !["formula", "progress", "mirror", "files"].includes(c.type)).map((c) => ({ columnId: colIds[c.title] })), isPublic: true } };
    }
    stmts.push(
      env.DB.prepare("INSERT INTO views (id, board_id, name, type, settings, position, public_token, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(newId("v_"), boardId, v.name, v.type, JSON.stringify(settings), (i + 1) * 1024, token, t),
    );
  });
  for (const a of spec.automations ?? []) {
    stmts.push(
      env.DB.prepare("INSERT INTO automations (id, board_id, name, trigger, conditions, actions, created_by, created_at) VALUES (?, ?, ?, ?, '[]', ?, ?, ?)").bind(
        newId("au_"),
        boardId,
        a.name,
        JSON.stringify(resolveRef(a.trigger)),
        JSON.stringify(resolveRef(a.actions)),
        ownerId,
        t,
      ),
    );
  }
  await env.DB.batch(stmts);
  return boardId;
}
