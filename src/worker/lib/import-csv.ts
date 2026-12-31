import type { Env } from "../env";
import type { Column, ColumnType } from "../../shared/types";
import { COLUMN_TYPE_MAP, GROUP_COLORS, newId } from "../../shared/columns";
import { CSV_TYPES, MAX_ROWS, parseCSV, parseDate, type DateOrder } from "../../shared/csv";
import { z } from "zod";
import { all, badRequest, nextPosition, now, run, toColumn } from "./db";

export const CsvBody = z.object({
  csv: z.string().min(1).max(5_000_000),
  /** for each CSV column: "" to skip it, "name", "group", a column id, or "new:<type>" */
  mapping: z.array(z.string().max(100)).max(200),
  hasHeader: z.boolean().default(true),
  dateOrder: z.enum(["dmy", "mdy"]).default("dmy"),
});

export interface Person { id: string; name: string; email: string }

export async function importCsv(env: Env, boardId: string, uid: string, body: z.infer<typeof CsvBody>) {
  const rows = parseCSV(body.csv);
  const header = body.hasHeader ? rows.shift() ?? [] : [];
  if (!body.mapping.includes("name")) badRequest("Choose the column that holds the item names");
  const columns = (await all(env.DB, "SELECT * FROM columns WHERE board_id = ?", boardId)).map(toColumn);
  const mapping = [...body.mapping];
  let position = await nextPosition(env.DB, "columns", "board_id = ?", boardId);
  for (let i = 0; i < mapping.length; i++) {
    if (mapping[i] !== "new" && !mapping[i].startsWith("new:")) continue;
    const type = (mapping[i].slice(4) || "text") as ColumnType;
    if (!CSV_TYPES.includes(type)) badRequest(`Can't import into a ${type} column`);
    const def = COLUMN_TYPE_MAP[type];
    const settings = { ...def?.defaultSettings?.(), ...(type === "status" ? { labels: [] } : {}), ...(type === "numbers" ? { decimals: decimals(rows.map((r) => r[i] ?? "")) } : {}) };
    const col = { id: `${type.slice(0, 6)}_${newId("", 6)}`, title: (header[i] ?? "").trim().slice(0, 200) || `Column ${i + 1}` };
    await run(env.DB, "INSERT INTO columns (id, board_id, title, type, settings, width, position) VALUES (?, ?, ?, ?, ?, ?, ?)", col.id, boardId, col.title, type, JSON.stringify(settings), def?.defaultWidth ?? 160, position);
    columns.push(toColumn({ ...col, board_id: boardId, type, settings: JSON.stringify(settings), width: 160, position } as unknown as Record<string, unknown>));
    position += 1024;
    mapping[i] = col.id;
  }
  const byId = new Map(columns.map((c) => [c.id, c]));
  const groups = await all<{ id: string; name: string }>(env.DB, "SELECT id, name FROM groups_ WHERE board_id = ? AND archived_at IS NULL ORDER BY position", boardId);
  const members = await all<Person>(env.DB, "SELECT u.id, u.name, u.email FROM users u JOIN boards b ON b.id = ? JOIN workspace_members wm ON wm.workspace_id = b.workspace_id AND wm.user_id = u.id", boardId);
  let created = 0;
  const stmts: D1PreparedStatement[] = [];
  const t = now();
  let pos = await nextPosition(env.DB, "items", "board_id = ?", boardId);
  let groupPos = await nextPosition(env.DB, "groups_", "board_id = ?", boardId);
  for (const row of rows.slice(0, MAX_ROWS)) {
    let name = "";
    let groupId = groups[0]?.id;
    const vals: Record<string, unknown> = {};
    mapping.forEach((target, i) => {
      const raw = (row[i] ?? "").trim();
      if (!raw || !target) return;
      if (target === "name") name = raw;
      else if (target === "group") {
        let g = groups.find((x) => x.name.toLowerCase() === raw.toLowerCase());
        if (!g) {
          g = { id: newId("g_"), name: raw };
          groups.push(g);
          stmts.push(env.DB.prepare("INSERT INTO groups_ (id, board_id, name, color, position) VALUES (?, ?, ?, ?, ?)").bind(g.id, boardId, raw.slice(0, 200), GROUP_COLORS[groups.length % GROUP_COLORS.length], groupPos));
          groupPos += 1024;
        }
        groupId = g.id;
      } else {
        const col = byId.get(target);
        const v = col && csvToValue(col, raw, members, body.dateOrder);
        if (v !== null && v !== undefined) vals[target] = v;
      }
    });
    if (!name || !groupId) continue;
    stmts.push(env.DB.prepare("INSERT INTO items (id, board_id, group_id, name, vals, position, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(newId("i_"), boardId, groupId, name.slice(0, 500), JSON.stringify(vals), pos, uid, t, t));
    pos += 1024;
    created++;
  }
  // with any labels and options the rows brought along
  for (const c of columns) if (c.settings.labels || c.settings.options) stmts.push(env.DB.prepare("UPDATE columns SET settings = ? WHERE id = ?").bind(JSON.stringify(c.settings), c.id));
  await inBatches(env, stmts);
  return { created, skipped: rows.length - created };
}

export async function inBatches(env: Env, stmts: D1PreparedStatement[]) {
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
}

const decimals = (values: string[]) => Math.min(2, Math.max(0, ...values.map((v) => /\.(\d+)/.exec(v)?.[1].replace(/0+$/, "").length ?? 0)));

const DONE = /^(done|complete|completed|finished|closed|resolved|shipped|approved|paid|won|live|published|✓|✔)\b/i;
/** Does a label mean the work is finished? */
export const meansDone = (label: string) => DONE.test(label.trim());

/** The label's id, adding the label to the column if it's new. */
export function labelId(col: Column, label: string, color?: string, done?: boolean) {
  const labels = (col.settings.labels ??= []);
  let l = labels.find((x) => x.label.toLowerCase() === label.toLowerCase());
  if (!l) labels.push((l = { id: newId("l", 5), label, color: color ?? GROUP_COLORS[labels.length % GROUP_COLORS.length], ...(done ?? meansDone(label) ? { done: true } : {}) }));
  return l.id;
}

export function optionId(col: Column, label: string) {
  const options = (col.settings.options ??= []);
  let o = options.find((x) => x.label.toLowerCase() === label.toLowerCase());
  if (!o) options.push((o = { id: newId("o", 5), label, color: GROUP_COLORS[options.length % GROUP_COLORS.length] }));
  return o.id;
}

const parts = (raw: string) => raw.split(/[,;]/).map((s) => s.trim()).filter(Boolean);

function csvToValue(col: Column, raw: string, members: Person[], order: DateOrder): unknown {
  switch (col.type) {
    case "numbers":
    case "rating": {
      const n = parseFloat(raw.replace(/[^0-9.\-]/g, ""));
      return isFinite(n) ? n : null;
    }
    case "status":
      return { label: labelId(col, raw.slice(0, 100)) };
    case "dropdown":
    case "tags": {
      const ids = [...new Set(parts(raw).map((label) => optionId(col, label.slice(0, 100))))];
      return ids.length ? { ids } : null;
    }
    case "people": {
      const ids = parts(raw).map((s) => s.toLowerCase()).map((s) => members.find((m) => m.name.toLowerCase() === s || m.email.toLowerCase() === s)?.id).filter(Boolean) as string[];
      return ids.length ? { ids } : null;
    }
    case "date": {
      const date = parseDate(raw, order);
      return date && { date };
    }
    case "timeline": {
      const [a, b] = raw.split(/\s*(?:→|->|–| - | to )\s*/);
      const from = parseDate(a, order), to = parseDate(b ?? a, order);
      return from && { from, to: to && to >= from ? to : from };
    }
    case "checkbox":
      return /^(true|yes|1|✓|✔|v|x|done)$/i.test(raw) ? { checked: true } : null;
    case "link":
      return { url: raw };
    case "location":
      return { address: raw };
    case "time_tracking": // comes from time entries
      return null;
    default:
      return raw;
  }
}
