import type { Env } from "../env";
import type { Item } from "../../shared/types";
import { all, qs, toColumn, toItem } from "./db";
import { visibleBoardIds } from "./perms";

/** Everything assigned to a person, on the boards they can open. */
export async function assignedTo(env: Env, uid: string) {
  const boardIds = await visibleBoardIds(env, uid);
  const items: (Item & { board_name: string; group_name: string })[] = [];
  const columns: ReturnType<typeof toColumn>[] = [];
  const boards: { id: string; name: string; workspace_id: string }[] = [];
  for (let i = 0; i < boardIds.length; i += 80) {
    const chunk = boardIds.slice(i, i + 80);
    const cols = (await all(env.DB, `SELECT * FROM columns WHERE board_id IN (${qs(chunk.length)})`, ...chunk)).map(toColumn);
    columns.push(...cols);
    if (!cols.some((x) => x.type === "people")) continue;
    // json_each over the people column's ids array
    const rows = await all(
      env.DB,
      `SELECT DISTINCT i.*, b.name AS board_name, g.name AS group_name FROM items i
         JOIN boards b ON b.id = i.board_id JOIN groups_ g ON g.id = i.group_id
         JOIN columns col ON col.board_id = i.board_id AND col.type = 'people'
         JOIN json_each(json_extract(i.vals, '$."' || col.id || '".ids')) j
        WHERE i.board_id IN (${qs(chunk.length)}) AND i.deleted_at IS NULL AND i.archived_at IS NULL AND j.value = ?
        LIMIT 1000`,
      ...chunk,
      uid,
    );
    items.push(...(rows.map(toItem) as typeof items));
    boards.push(...(await all<{ id: string; name: string; workspace_id: string }>(env.DB, `SELECT id, name, workspace_id FROM boards WHERE id IN (${qs(chunk.length)})`, ...chunk)));
  }
  const used = new Set(items.map((i) => i.board_id));
  return { items, columns: columns.filter((c) => used.has(c.board_id)), boards: boards.filter((b) => used.has(b.id)) };
}
