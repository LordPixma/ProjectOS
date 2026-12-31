import type { Env } from "../env";
import type { Board, BoardRole, Role } from "../../shared/types";
import { first, forbidden, notFound, now, run, toBoard } from "./db";

export async function workspaceRole(env: Env, workspaceId: string, userId: string): Promise<Role | null> {
  const r = await first<{ role: Role }>(env.DB, "SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?", workspaceId, userId);
  return r?.role ?? null;
}

/** Guests only ever see the boards shared with them, so workspace-wide things refuse them unless `need` is "guest". */
export async function requireWorkspace(env: Env, workspaceId: string, userId: string, need: "guest" | "view" | "edit" | "admin" = "view") {
  const role = await workspaceRole(env, workspaceId, userId);
  if (!role) notFound("Workspace not found");
  if (need !== "guest" && role === "guest") forbidden("Guests can only open the boards shared with them");
  if (need === "admin" && role !== "owner" && role !== "admin") forbidden("Admins only");
  if (need === "edit" && role === "viewer") forbidden("Read-only access");
  return role;
}

/**
 * Effective board role:
 *  - workspace owner/admin → owner
 *  - not in the workspace → no access, whatever board_members says
 *  - guest → only boards with a board_members row, and never more than editor
 *  - board_members row → that role (private boards rely on this)
 *  - workspace member on a public/shareable board → editor; viewer → viewer
 */
export async function boardRole(env: Env, board: Board, userId: string): Promise<BoardRole | null> {
  const ws = await workspaceRole(env, board.workspace_id, userId);
  if (ws === "owner" || ws === "admin") return "owner";
  const bm = await first<{ role: BoardRole }>(env.DB, "SELECT role FROM board_members WHERE board_id = ? AND user_id = ?", board.id, userId);
  if (!ws) return null;
  if (ws === "guest") {
    board.guest = true;
    return bm ? (bm.role === "viewer" ? "viewer" : "editor") : null;
  }
  if (bm) return board.owner_id === userId ? "owner" : bm.role;
  if (board.owner_id === userId) return "owner";
  if (board.kind === "private") return null;
  return ws === "viewer" ? "viewer" : "editor";
}

/** "edit" is the items; "manage" is also the board itself (columns, groups, views, automations), which guests can't change. */
export async function requireBoard(env: Env, boardId: string, userId: string, need: "view" | "edit" | "manage" | "owner" = "view") {
  const row = await first(env.DB, "SELECT * FROM boards WHERE id = ?", boardId);
  if (!row) notFound("Board not found");
  const board = toBoard(row);
  const role = await boardRole(env, board, userId);
  if (!role) notFound("Board not found");
  if (need === "manage" && board.guest) forbidden("Guests can't change how the board is set up");
  if ((need === "edit" || need === "manage") && role === "viewer") forbidden("You have view-only access to this board");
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
          OR (wm.user_id IS NOT NULL AND bm.user_id IS NOT NULL)
          OR (wm.role IN ('member','viewer') AND b.kind != 'private')
        )`,
  )
    .bind(...(wsId ? [userId, wsId] : [userId]))
    .all<{ id: string }>();
  return rows.results.map((r) => r.id);
}

export type BoardGrant = { id: string; role: "viewer" | "editor" };

/** Adds someone to a workspace. Members keep the role they have; boards are for guests. */
export async function joinWorkspace(env: Env, workspaceId: string, userId: string, role: string, boards: BoardGrant[] = []) {
  await run(env.DB, "INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)", workspaceId, userId, role, now());
  if (!boards.length || (await workspaceRole(env, workspaceId, userId)) !== "guest") return;
  await env.DB.batch(
    boards.map((b) =>
      env.DB.prepare(
        "INSERT INTO board_members (board_id, user_id, role) SELECT id, ?, ? FROM boards WHERE id = ? AND workspace_id = ? ON CONFLICT(board_id, user_id) DO UPDATE SET role = excluded.role",
      ).bind(userId, b.role, b.id, workspaceId),
    ),
  );
}
