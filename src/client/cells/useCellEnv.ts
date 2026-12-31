import { useMemo } from "react";
import type { BoardBundle, Column } from "../../shared/types";
import { useBoardCtx } from "../lib/board";
import { useApp } from "../lib/app";
import { api } from "../lib/api";
import type { CellEnv } from "./Cell";

const relCache = new Map<string, Promise<{ id: string; name: string; board_id: string }[]>>();

export function loadBoardItemsLite(boardId: string) {
  if (!relCache.has(boardId)) {
    relCache.set(
      boardId,
      api.get<BoardBundle>(`/boards/${boardId}`).then((b) => b.items.filter((i) => !i.parent_id).map((i) => ({ id: i.id, name: i.name, board_id: i.board_id }))),
    );
    setTimeout(() => relCache.delete(boardId), 30000);
  }
  return relCache.get(boardId)!;
}

/** CellEnv wired to the current board context. */
export function useCellEnv(): CellEnv {
  const b = useBoardCtx();
  const { me } = useApp();
  return useMemo<CellEnv>(
    () => ({
      members: b.bundle.members,
      users: b.derived.users,
      ctx: b.derived.ctx,
      columns: b.derived.columns,
      readOnly: b.readOnly,
      meId: me?.id,
      setValue: (itemId, columnId, value) => void b.actions.setValue(itemId, columnId, value).catch(() => undefined),
      updateColumnSettings: !b.canManage ? undefined : (columnId, settings) => void b.actions.updateColumn(columnId, { settings }),
      loadRelationItems: async (col: Column) => {
        if (col.type === "dependency") return b.derived.topItems.map((i) => ({ id: i.id, name: i.name, board_id: i.board_id }));
        const lists = await Promise.all((col.settings.boardIds ?? []).map(loadBoardItemsLite));
        return lists.flat();
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [b.bundle, b.derived, b.readOnly, b.canManage, me?.id],
  );
}
