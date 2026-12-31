// New boards from elsewhere: a CSV file, or a board on monday.com.
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { first, badRequest, run } from "../lib/db";
import { requireWorkspace } from "../lib/perms";
import { indexBoardLater, logActivity, track } from "../lib/events";
import { CsvBody, importCsv } from "../lib/import-csv";
import { importMondayBoard, mondayBoards } from "../lib/import-monday";
import { instantiateBoard } from "../lib/templates";

const r = new Hono<AppEnv>();

const Place = z.object({ workspaceId: z.string(), folderId: z.string().nullable().optional(), kind: z.enum(["public", "private", "shareable"]).default("public") });
const token = z.string().trim().min(20, "That doesn't look like a monday.com token").max(2000).regex(/^[\x21-\x7e]+$/, "That doesn't look like a monday.com token");

async function checkPlace(c: { env: AppEnv["Bindings"]; get(k: "user"): { id: string } }, p: z.infer<typeof Place>) {
  await requireWorkspace(c.env, p.workspaceId, c.get("user").id, "edit");
  if (p.folderId && !(await first(c.env.DB, "SELECT 1 FROM folders WHERE id = ? AND workspace_id = ?", p.folderId, p.workspaceId))) badRequest("That folder isn't in this workspace");
}

r.post("/import/csv", async (c) => {
  const body = Place.extend(CsvBody.shape).extend({ name: z.string().trim().min(1).max(200) }).parse(await c.req.json());
  await checkPlace(c, body);
  const uid = c.get("user").id;
  const id = await instantiateBoard(c.env, body.workspaceId, uid, { name: body.name, groups: [{ name: "Items" }], columns: [] }, { folderId: body.folderId, kind: body.kind });
  try {
    const { created, skipped } = await importCsv(c.env, id, uid, body);
    if (!created) badRequest("No rows with a name were found in that file");
    if (body.mapping.includes("group")) await run(c.env.DB, "DELETE FROM groups_ WHERE board_id = ?1 AND name = 'Items' AND NOT EXISTS (SELECT 1 FROM items WHERE group_id = groups_.id) AND (SELECT COUNT(*) FROM groups_ WHERE board_id = ?1) > 1", id);
    logActivity(c.env, c.executionCtx, { boardId: id, userId: uid, action: "imported", newValue: `${created} items` });
    indexBoardLater(c.env, c.executionCtx, body.workspaceId, id);
    track(c.env, "board.created", [body.workspaceId, "csv"]);
    return c.json({ id, created, skipped });
  } catch (err) {
    await run(c.env.DB, "DELETE FROM boards WHERE id = ?", id); // no half boards
    throw err;
  }
});

r.post("/import/monday/boards", async (c) => c.json(await mondayBoards(z.object({ token }).parse(await c.req.json()).token)));

r.post("/import/monday", async (c) => {
  const body = Place.extend({ token, mondayBoardId: z.string().regex(/^\d{1,20}$/), comments: z.boolean().default(true) }).parse(await c.req.json());
  await checkPlace(c, body);
  const uid = c.get("user").id;
  const result = await importMondayBoard(c.env, uid, body);
  logActivity(c.env, c.executionCtx, { boardId: result.id, userId: uid, action: "imported", newValue: `${result.items} items from monday.com` });
  indexBoardLater(c.env, c.executionCtx, body.workspaceId, result.id);
  track(c.env, "board.created", [body.workspaceId, "monday"]);
  return c.json(result);
});

export default r;
