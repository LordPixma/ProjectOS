import type { Env } from "../env";
import type { Board, BoardRole, Role } from "../../shared/types";
import { first, forbidden, notFound, toBoard } from "./db";

export async function workspaceRole(env: Env, workspaceId: string, userId: string): Promise<Role | null> {
  const r = await first<{ role: Role }>(env.DB, "SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?", workspaceId, userId);
  return r?.role ?? null;
}

export async function requireWorkspace(env: Env, workspaceId: string, userId: string, need: "view" | "edit" | "admin" = "view") {
  const role = await workspaceRole(env, workspaceId, userId);
  if (!role) notFound("Workspace not found");
  if (need === "admin" && role !== "owner" && role !== "admin") forbidden("Admins only");
  if (need === "edit" && (role === "viewer" || role === "guest")) forbidden("Read-only access");
  return role;
}

/**
 * Effective board role:
 *  - workspace owner/admin → owner
 *  - board_members row → that role (private boards and guests rely on this)
 *  - workspace member on a public/shareable board → editor; viewer → viewer
 */
export async function boardRole(env: Env, board: Board, userId: string): Promise<BoardRole | null> {
  const ws = await workspaceRole(env, board.workspace_id, userId);
  if (ws === "owner" || ws === "admin") return "owner";
  const bm = await first<{ role: BoardRole }>(env.DB, "SELECT role FROM board_members WHERE board_id = ? AND user_id = ?", board.id, userId);
  if (bm) return board.owner_id === userId ? "owner" : bm.role;
  if (board.owner_id === userId && ws) return "owner";
  if (!ws || ws === "guest") return null;
  if (board.kind === "private") return null;
  return ws === "viewer" ? "viewer" : "editor";
}

export async function requireBoard(env: Env, boardId: string, userId: string, need: "view" | "edit" | "owner" = "view") {
  const row = await first(env.DB, "SELECT * FROM boards WHERE id = ?", boardId);
  if (!row) notFound("Board not found");
  const board = toBoard(row);
  const role = await boardRole(env, board, userId);
  if (!role) notFound("Board not found");
  if (need === "edit" && role === "viewer") forbidden("You have view-only access to this board");
  if (need === "owner" && role !== "owner") forbidden("Only board owners can do that");
  board.my_role = role;
  return board;
}

export async function requireItem(env: Env, itemId: string, userId: string, need: "view" | "edit" = "view") {
  const it = await first<{ board_id: string }>(env.DB, "SELECT board_id FROM items WHERE id = ? AND deleted_at IS NULL", itemId);
  if (!it) notFound("Item not found");
  const board = await requireBoard(env, it.board_id, userId, need);
  return board;
}

/** Board ids a user can see in a workspace (or across all workspaces when wsId omitted). */
export async function visibleBoardIds(env: Env, userId: string, wsId?: string): Promise<string[]> {
  const rows = await env.DB.prepare(
    `SELECT b.id FROM boards b
       LEFT JOIN workspace_members wm ON wm.workspace_id = b.workspace_id AND wm.user_id = ?1
       LEFT JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = ?1
      WHERE b.archived_at IS NULL ${wsId ? "AND b.workspace_id = ?2" : ""}
        AND (
          wm.role IN ('owner','admin')
          OR bm.user_id IS NOT NULL
          OR (wm.role IN ('member','viewer') AND b.kind != 'private')
        )`,
  )
    .bind(...(wsId ? [userId, wsId] : [userId]))
    .all<{ id: string }>();
  return rows.results.map((r) => r.id);
}
