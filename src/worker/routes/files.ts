import { Hono } from "hono";
import type { AppEnv } from "../env";
import { badRequest, first, notFound, now, run } from "../lib/db";
import { requireBoard, requireItem, requireWorkspace } from "../lib/perms";
import { newId } from "../../shared/columns";
import { getItem, setColumnValue } from "../lib/items";
import { logActivity } from "../lib/events";

const r = new Hono<AppEnv>();
const MAX = 100 * 1024 * 1024;

r.post("/", async (c) => {
  const uid = c.get("user").id;
  const form = await c.req.formData();
  const file = form.get("file") as unknown as File | null;
  if (!file || typeof file === "string") badRequest("No file");
  if (file.size > MAX) badRequest("Files are limited to 100MB");
  const itemId = (form.get("itemId") as string) || null;
  const columnId = (form.get("columnId") as string) || null;
  let boardId = (form.get("boardId") as string) || null;
  let workspaceId = (form.get("workspaceId") as string) || null;
  if (itemId) {
    const b = await requireItem(c.env, itemId, uid, "edit");
    boardId = b.id;
    workspaceId = b.workspace_id;
  } else if (boardId) {
    workspaceId = (await requireBoard(c.env, boardId, uid, "edit")).workspace_id;
  } else if (workspaceId) {
    await requireWorkspace(c.env, workspaceId, uid, "edit");
  } else badRequest("itemId, boardId or workspaceId required");
  const id = newId("file_");
  const key = `ws/${workspaceId}/${boardId ?? "_"}/${id}/${file.name.replace(/[^\w.\-]+/g, "_").slice(0, 120)}`;
  await c.env.FILES.put(key, file.stream(), {
    httpMetadata: { contentType: file.type || "application/octet-stream", contentDisposition: `inline; filename="${encodeURIComponent(file.name)}"` },
    customMetadata: { uploadedBy: uid, fileId: id },
  });
  const rec = { id, workspace_id: workspaceId, board_id: boardId, item_id: itemId, update_id: null, column_id: columnId, name: file.name.slice(0, 255), size: file.size, mime: file.type || "application/octet-stream", uploaded_by: uid, created_at: now() };
  await run(
    c.env.DB,
    "INSERT INTO files (id, workspace_id, board_id, item_id, column_id, r2_key, name, size, mime, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id, workspaceId, boardId, itemId, columnId, key, rec.name, rec.size, rec.mime, uid, rec.created_at,
  );
  if (itemId && columnId) {
    const item = await getItem(c.env, itemId);
    const ids = (item.vals[columnId] as { ids?: string[] } | undefined)?.ids ?? [];
    await setColumnValue(c.env, c.executionCtx, { userId: uid }, itemId, columnId, [...ids, id]);
  } else if (itemId && boardId) {
    logActivity(c.env, c.executionCtx, { boardId, itemId, userId: uid, action: "file_uploaded", newValue: rec.name });
  }
  return c.json(rec);
});

async function authorizeFile(c: { env: AppEnv["Bindings"]; get(k: "user"): { id: string } }, id: string) {
  const f = await first<{ r2_key: string; board_id: string | null; workspace_id: string; name: string; mime: string; item_id: string | null; column_id: string | null; uploaded_by: string }>(c.env.DB, "SELECT * FROM files WHERE id = ?", id);
  if (!f) notFound("File not found");
  if (f.board_id) await requireBoard(c.env, f.board_id, c.get("user").id);
  else await requireWorkspace(c.env, f.workspace_id, c.get("user").id);
  return f;
}

r.get("/:id", async (c) => {
  const f = await authorizeFile(c, c.req.param("id"));
  const range = c.req.header("Range");
  const obj = await c.env.FILES.get(f.r2_key, range ? { range: c.req.raw.headers } : undefined);
  if (!obj) notFound("File missing from storage");
  const h = new Headers();
  obj.writeHttpMetadata(h);
  h.set("ETag", obj.httpEtag);
  h.set("Cache-Control", "private, max-age=3600");
  h.set("X-Content-Type-Options", "nosniff");
  // Never render active content inline from our origin.
  const risky = /html|svg|xml|javascript/i.test(f.mime);
  const disp = c.req.query("download") === "1" || risky ? "attachment" : "inline";
  h.set("Content-Disposition", `${disp}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  if (risky) h.set("Content-Type", "application/octet-stream");
  return new Response("body" in obj ? obj.body : null, { status: range && "range" in obj && obj.range ? 206 : 200, headers: h });
});

r.delete("/:id", async (c) => {
  const f = await authorizeFile(c, c.req.param("id"));
  if (f.board_id) await requireBoard(c.env, f.board_id, c.get("user").id, "edit");
  await c.env.FILES.delete(f.r2_key);
  await run(c.env.DB, "DELETE FROM files WHERE id = ?", c.req.param("id"));
  if (f.item_id && f.column_id) {
    const item = await getItem(c.env, f.item_id).catch(() => null);
    const ids = (item?.vals[f.column_id] as { ids?: string[] } | undefined)?.ids ?? [];
    if (item) await setColumnValue(c.env, c.executionCtx, { userId: c.get("user").id }, f.item_id, f.column_id, ids.filter((x) => x !== c.req.param("id")));
  }
  return c.json({ ok: true });
});

export default r;
