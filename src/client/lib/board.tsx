// useBoard: loads a board bundle, keeps it live via the board's Durable Object room,
// and exposes optimistic mutation helpers. BoardContext shares it with views and cells.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Board, BoardBundle, Column, Group, Item, Member, RealtimeEvent, Update, View, ViewSettings } from "../../shared/types";
import { api, ApiError } from "./api";
import { useRoom } from "./realtime";
import { toast, toastError } from "./toast";
import { matchFilters, sortKey, type ValueContext } from "../../shared/columns";
import { withComputed } from "../../shared/derived";
import { between } from "./util";

export type BoardState = ReturnType<typeof useBoard>;

// A brand-new update (not an edit / reaction / pin on an older one) bumps the item's bubble count.
const isFresh = (u: Update) => !u.edited_at && !u.reactions.length && !u.pinned && Date.now() - u.created_at < 60_000;

export function useBoard(boardId: string | undefined, opts: { publicToken?: string } = {}) {
  const [bundle, setBundle] = useState<BoardBundle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const updateListeners = useRef(new Set<(u: Update | { deleted: string; item_id: string }) => void>());

  const loaded = useRef(false);
  loaded.current = !!bundle;
  const load = useCallback(async () => {
    if (!boardId && !opts.publicToken) return;
    try {
      const b = opts.publicToken ? await api.get<BoardBundle>(`/public/boards/${opts.publicToken}`) : await api.get<BoardBundle>(`/boards/${boardId}`);
      setBundle(b);
      setError(null);
    } catch (e) {
      // Keep showing the board we have if this was only a bad connection.
      if (loaded.current && e instanceof ApiError && e.temporary) return;
      setError((e as Error).message);
    }
  }, [boardId, opts.publicToken]);

  useEffect(() => {
    setBundle(null);
    setError(null);
    loaded.current = false;
    load();
  }, [load]);

  const patch = useCallback((fn: (b: BoardBundle) => BoardBundle) => setBundle((b) => (b ? fn(b) : b)), []);

  const apply = useCallback(
    (e: RealtimeEvent) => {
      switch (e.t) {
        case "item.upsert":
          patch((b) => {
            const exists = b.items.some((i) => i.id === e.item.id);
            const prev = b.items.find((i) => i.id === e.item.id);
            const item = { ...e.item, update_count: e.item.update_count ?? prev?.update_count ?? 0 };
            return { ...b, items: exists ? b.items.map((i) => (i.id === item.id ? item : i)) : [...b.items, item] };
          });
          break;
        case "item.delete":
          patch((b) => ({ ...b, items: b.items.filter((i) => i.id !== e.id && i.parent_id !== e.id) }));
          break;
        case "items.reorder":
          patch((b) => ({ ...b, items: b.items.map((i) => { const m = e.items.find((x) => x.id === i.id); return m ? { ...i, group_id: m.group_id, position: m.position } : i; }) }));
          break;
        case "group.upsert":
          patch((b) => ({ ...b, groups: b.groups.some((g) => g.id === e.group.id) ? b.groups.map((g) => (g.id === e.group.id ? e.group : g)) : [...b.groups, e.group] }));
          break;
        case "group.delete":
          patch((b) => ({ ...b, groups: b.groups.filter((g) => g.id !== e.id), items: b.items.filter((i) => i.group_id !== e.id) }));
          break;
        case "column.upsert":
          patch((b) => ({ ...b, columns: b.columns.some((c) => c.id === e.column.id) ? b.columns.map((c) => (c.id === e.column.id ? e.column : c)) : [...b.columns, e.column] }));
          break;
        case "column.delete":
          patch((b) => ({ ...b, columns: b.columns.filter((c) => c.id !== e.id) }));
          break;
        case "board.update":
          patch((b) => ({ ...b, board: { ...b.board, ...e.board } }));
          break;
        case "view.upsert":
          patch((b) => ({ ...b, views: b.views.some((v) => v.id === e.view.id) ? b.views.map((v) => (v.id === e.view.id ? e.view : v)) : [...b.views, e.view] }));
          break;
        case "view.delete":
          patch((b) => ({ ...b, views: b.views.filter((v) => v.id !== e.id) }));
          break;
        case "update.upsert":
          patch((b) => ({ ...b, items: b.items.map((i) => (i.id === e.update.item_id && !updateSeen.current.has(e.update.id) && isFresh(e.update) ? { ...i, update_count: (i.update_count ?? 0) + 1 } : i)) }));
          updateSeen.current.add(e.update.id);
          updateListeners.current.forEach((l) => l(e.update));
          break;
        case "update.delete":
          patch((b) => ({ ...b, items: b.items.map((i) => (i.id === e.item_id ? { ...i, update_count: Math.max(0, (i.update_count ?? 1) - 1) } : i)) }));
          updateListeners.current.forEach((l) => l({ deleted: e.id, item_id: e.item_id }));
          break;
        case "automation.run":
          if (e.status === "failed") toast("An automation failed — see the run log", { kind: "error", icon: "⚙️" });
          break;
      }
    },
    [patch],
  );
  const updateSeen = useRef(new Set<string>());

  const room = useRoom(boardId && !opts.publicToken ? `board/${boardId}` : null, apply as (e: unknown) => void);

  // Re-sync after reconnects (we may have missed events).
  const wasConnected = useRef(false);
  useEffect(() => {
    if (room.connected && wasConnected.current === false && (bundle || error)) load();
    wasConnected.current = room.connected;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room.connected]);

  const run = async <T,>(p: Promise<T>, rollback?: () => void) => {
    try {
      return await p;
    } catch (e) {
      rollback?.();
      toastError(e);
      throw e;
    }
  };

  const snapshot = () => bundle;
  const restore = (s: BoardBundle | null) => () => s && setBundle(s);

  const readOnly = !!opts.publicToken || bundle?.board.my_role === "viewer";
  /** may change the board itself: columns, groups, views, automations. Guests may only change items. */
  const canManage = !readOnly && !bundle?.board.guest;

  const actions = {
    reload: load,
    setValue: (itemId: string, columnId: string, value: unknown) => {
      const s = snapshot();
      patch((b) => ({ ...b, items: b.items.map((i) => (i.id === itemId ? { ...i, vals: { ...i.vals, [columnId]: value }, updated_at: Date.now() } : i)) }));
      return run(api.put<Item>(`/items/${itemId}/values/${columnId}`, { value }), restore(s)).then((item) => apply({ t: "item.upsert", item }));
    },
    renameItem: (itemId: string, name: string) => {
      patch((b) => ({ ...b, items: b.items.map((i) => (i.id === itemId ? { ...i, name } : i)) }));
      return run(api.patch(`/items/${itemId}`, { name }));
    },
    addItem: async (input: { groupId?: string; name: string; vals?: Record<string, unknown>; parentId?: string | null; top?: boolean }) => {
      const item = await run(api.post<Item>("/items", { boardId, ...input }));
      apply({ t: "item.upsert", item });
      return item;
    },
    moveItem: (itemId: string, groupId: string, position: number) => {
      patch((b) => ({ ...b, items: b.items.map((i) => (i.id === itemId ? { ...i, group_id: groupId, position } : i)) }));
      return run(api.post("/items/reorder", { boardId, moves: [{ id: itemId, groupId, position }] }));
    },
    bulk: async (ids: string[], action: "set" | "move" | "archive" | "delete" | "duplicate" | "restore", extra: { columnId?: string; value?: unknown; groupId?: string; boardId?: string } = {}) => {
      if (action === "delete" || action === "archive") patch((b) => ({ ...b, items: b.items.filter((i) => !ids.includes(i.id)) }));
      await run(api.post("/items/bulk", { ids, action, ...extra }));
    },
    deleteItem: (itemId: string) => {
      const s = snapshot();
      patch((b) => ({ ...b, items: b.items.filter((i) => i.id !== itemId && i.parent_id !== itemId) }));
      return run(api.del(`/items/${itemId}`), restore(s));
    },
    archiveItem: (itemId: string) => {
      patch((b) => ({ ...b, items: b.items.filter((i) => i.id !== itemId) }));
      return run(api.post(`/items/${itemId}/archive`)).then(() =>
        toast("Item archived", { icon: "🗄️", action: { label: "Undo", run: () => api.post(`/items/${itemId}/restore`).then(load) } }),
      );
    },
    duplicateItem: (itemId: string) => run(api.post<Item>(`/items/${itemId}/duplicate`)).then((item) => apply({ t: "item.upsert", item })),
    addGroup: (name = "New group", top = true) => run(api.post<Group>(`/boards/${boardId}/groups`, { name, top })).then((group) => apply({ t: "group.upsert", group })),
    updateGroup: (groupId: string, p: Partial<Pick<Group, "name" | "color" | "position" | "collapsed">>) => {
      patch((b) => ({ ...b, groups: b.groups.map((g) => (g.id === groupId ? { ...g, ...p } : g)) }));
      if (!canManage && Object.keys(p).every((k) => k === "collapsed")) return Promise.resolve(); // just for you
      return run(api.patch(`/boards/${boardId}/groups/${groupId}`, p));
    },
    deleteGroup: (groupId: string) => run(api.del(`/boards/${boardId}/groups/${groupId}`)).then(() => apply({ t: "group.delete", id: groupId })),
    duplicateGroup: (groupId: string) => run(api.post(`/boards/${boardId}/groups/${groupId}/duplicate`)),
    addColumn: (input: { title: string; type: string; settings?: object; afterColumnId?: string }) =>
      run(api.post<Column>(`/boards/${boardId}/columns`, input)).then((column) => {
        apply({ t: "column.upsert", column });
        return column;
      }),
    updateColumn: (columnId: string, p: Partial<Pick<Column, "title" | "width" | "position" | "description" | "type">> & { settings?: object }) => {
      patch((b) => ({ ...b, columns: b.columns.map((c) => (c.id === columnId ? { ...c, ...p, settings: p.settings ? { ...c.settings, ...p.settings } : c.settings } as Column : c)) }));
      return run(api.patch<Column>(`/boards/${boardId}/columns/${columnId}`, p)).then((column) => apply({ t: "column.upsert", column }));
    },
    deleteColumn: (columnId: string) => {
      patch((b) => ({ ...b, columns: b.columns.filter((c) => c.id !== columnId) }));
      return run(api.del(`/boards/${boardId}/columns/${columnId}`));
    },
    addView: (input: { name: string; type: View["type"]; settings?: ViewSettings; personal?: boolean }) =>
      run(api.post<View>(`/boards/${boardId}/views`, input)).then((view) => {
        apply({ t: "view.upsert", view });
        return view;
      }),
    updateView: (viewId: string, p: { name?: string; settings?: ViewSettings; position?: number }) => {
      patch((b) => ({ ...b, views: b.views.map((v) => (v.id === viewId ? { ...v, name: p.name ?? v.name, settings: p.settings ? { ...v.settings, ...p.settings } : v.settings } : v)) }));
      if (!canManage && p.settings) return Promise.resolve(); // filter and sort for yourself, without changing everyone's view
      return run(api.patch<View>(`/boards/${boardId}/views/${viewId}`, p));
    },
    deleteView: (viewId: string) => run(api.del(`/boards/${boardId}/views/${viewId}`)).then(() => apply({ t: "view.delete", id: viewId })),
    updateBoard: (p: Partial<Board>) => {
      patch((b) => ({ ...b, board: { ...b.board, ...p } }));
      return run(api.patch(`/boards/${boardId}`, p));
    },
    onUpdate: (fn: (u: Update | { deleted: string; item_id: string }) => void) => {
      updateListeners.current.add(fn);
      return () => void updateListeners.current.delete(fn);
    },
  };

  const derived = useMemo(() => {
    if (!bundle) return null;
    const users: Record<string, Member> = Object.fromEntries(bundle.members.map((m) => [m.id, m]));
    const ctx: ValueContext = { users, related: bundle.related, relatedColumns: bundle.relatedColumns, columns: bundle.columns };
    const groups = [...bundle.groups].sort((a, b) => a.position - b.position);
    const columns = [...bundle.columns].sort((a, b) => a.position - b.position);
    const items = bundle.items.filter((i) => !i.archived_at);
    const topItems = items.filter((i) => !i.parent_id).sort((a, b) => a.position - b.position);
    const subitemsOf = (id: string) => items.filter((i) => i.parent_id === id).sort((a, b) => a.position - b.position);
    const views = [...bundle.views].sort((a, b) => a.position - b.position);
    return { users, ctx, groups, columns, items, topItems, subitemsOf, views };
  }, [bundle]);

  return { boardId, bundle, error, derived, actions, presence: room.presence, connected: room.connected, send: room.send, readOnly, canManage, canComment: !opts.publicToken };
}

/** Filter + sort items for a view (shared by every view type). */
export function applyView(items: Item[], columns: Column[], s: ViewSettings | undefined, meId: string | undefined, ctx: ValueContext) {
  let out = items;
  const q = s?.search?.trim().toLowerCase();
  const needComputed = columns.some((c) => c.type === "formula" || c.type === "progress" || c.type === "mirror");
  const full = needComputed ? out.map((i) => withComputed(i, columns, ctx)) : out;
  const byId = new Map(full.map((i) => [i.id, i]));
  if (s?.filters?.length) out = out.filter((i) => matchFilters(byId.get(i.id)!, s.filters, s.filterMode ?? "and", columns, meId, ctx));
  if (q) out = out.filter((i) => i.name.toLowerCase().includes(q) || JSON.stringify(i.vals).toLowerCase().includes(q));
  if (s?.personId) out = out.filter((i) => columns.some((c) => c.type === "people" && ((i.vals[c.id] as { ids?: string[] } | null)?.ids ?? []).includes(s.personId as string)));
  if (s?.sort?.length) {
    out = [...out].sort((a, b) => {
      for (const rule of s.sort!) {
        const col = rule.columnId === "name" ? undefined : columns.find((c) => c.id === rule.columnId);
        const ka = sortKey(col, byId.get(a.id)!, ctx), kb = sortKey(col, byId.get(b.id)!, ctx);
        if (ka < kb) return rule.dir === "asc" ? -1 : 1;
        if (ka > kb) return rule.dir === "asc" ? 1 : -1;
      }
      return a.position - b.position;
    });
  }
  return out;
}

export const BoardCtx = createContext<BoardState | null>(null);
export function useBoardCtx() {
  const c = useContext(BoardCtx);
  if (!c || !c.bundle || !c.derived) throw new Error("useBoardCtx outside a loaded board");
  return c as BoardState & { bundle: BoardBundle; derived: NonNullable<BoardState["derived"]> };
}

export { between };
