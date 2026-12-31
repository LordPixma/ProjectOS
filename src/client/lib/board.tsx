// useBoard: loads a board bundle, keeps it live via the board's Durable Object room,
// and exposes optimistic mutation helpers. BoardContext shares it with views and cells.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Board, BoardBundle, Column, Group, Item, Member, RealtimeEvent, Update, View, ViewSettings } from "../../shared/types";
import { api, ApiError } from "./api";
import { keepCopy, submit, takeBack, isWaiting, type NewOp } from "./offline";
import { useRoom } from "./realtime";
import { toast, toastError } from "./toast";
import { matchFilters, newId, sortKey, type ValueContext } from "../../shared/columns";
import { withComputed } from "../../shared/derived";
import { between } from "./util";

export type BoardState = ReturnType<typeof useBoard>;

// A brand-new update (not an edit / reaction / pin on an older one) bumps the item's bubble count.
const isFresh = (u: Update) => !u.edited_at && !u.reactions.length && !u.pinned && Date.now() - u.created_at < 60_000;

export function useBoard(boardId: string | undefined, opts: { publicToken?: string; meId?: string } = {}) {
  const { meId } = opts;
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

  // Waiting changes were sent, or one was dropped: show what the server has now.
  useEffect(() => {
    if (opts.publicToken) return;
    window.addEventListener("dw:synced", load);
    return () => window.removeEventListener("dw:synced", load);
  }, [load, opts.publicToken]);

  // The copy on this device follows live changes too, not only what was there on opening.
  // Waiting changes are kept apart from it, so they can still be undone.
  useEffect(() => {
    if (!bundle || !boardId || opts.publicToken) return;
    const t = setTimeout(() => void (isWaiting() || keepCopy(`/boards/${boardId}`, bundle)), 2000);
    return () => clearTimeout(t);
  }, [bundle, boardId, opts.publicToken]);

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

  /** Changes to items also work offline: the answer is null while one waits on this device. */
  const change = <T,>(op: NewOp, rollback?: () => void) => run(submit<T>(op), rollback);
  const itemOf = (id: string) => bundle?.items.find((i) => i.id === id);
  const valueOp = (itemId: string, columnId: string, value: unknown): NewOp => ({
    kind: "value", method: "PUT", path: `/items/${itemId}/values/${columnId}`, body: { value }, guard: { base: itemOf(itemId)?.vals[columnId] ?? null },
    key: `value:${itemId}:${columnId}`, target: itemId, name: itemOf(itemId)?.name ?? "", column: bundle?.columns.find((c) => c.id === columnId),
  });
  const moveOp = (itemId: string, groupId: string, position: number): NewOp => ({ kind: "move", method: "POST", path: "/items/reorder", body: { boardId, moves: [{ id: itemId, groupId, position }] }, key: `move:${itemId}`, target: itemId, name: itemOf(itemId)?.name ?? "" });
  const removeOp = (itemId: string, kind: "delete" | "archive"): NewOp => ({ kind, method: kind === "delete" ? "DELETE" : "POST", path: kind === "delete" ? `/items/${itemId}` : `/items/${itemId}/archive`, key: `${kind}:${itemId}`, target: itemId, name: itemOf(itemId)?.name ?? "" });
  /** Layout someone chose for themselves needn't fail loudly offline; it just isn't kept. */
  const quietOffline = (e: unknown) => {
    if (!(e instanceof ApiError) || e.status !== 0) toastError(e);
  };
  const endOf = (groupId: string, parentId?: string | null) => Math.max(0, ...(bundle?.items ?? []).filter((i) => (parentId ? i.parent_id === parentId : i.group_id === groupId && !i.parent_id)).map((i) => i.position)) + 1024;

  const readOnly = !!opts.publicToken || bundle?.board.my_role === "viewer";
  /** may change the board itself: columns, groups, views, automations. Guests may only change items. */
  const canManage = !readOnly && !bundle?.board.guest;

  const actions = {
    reload: load,
    setValue: (itemId: string, columnId: string, value: unknown) => {
      const s = snapshot();
      const op = valueOp(itemId, columnId, value);
      patch((b) => ({ ...b, items: b.items.map((i) => (i.id === itemId ? { ...i, vals: { ...i.vals, [columnId]: value }, updated_at: Date.now() } : i)) }));
      return change<Item>(op, restore(s)).then((item) => void (item && apply({ t: "item.upsert", item })));
    },
    renameItem: (itemId: string, name: string) => {
      const was = itemOf(itemId)?.name;
      patch((b) => ({ ...b, items: b.items.map((i) => (i.id === itemId ? { ...i, name } : i)) }));
      return change({ kind: "name", method: "PATCH", path: `/items/${itemId}`, body: { name }, guard: { baseName: was }, key: `name:${itemId}`, target: itemId, name: was ?? name });
    },
    addItem: async (input: { groupId?: string; name: string; vals?: Record<string, unknown>; parentId?: string | null; top?: boolean }) => {
      // the id is made here, so sending it twice can't make two items
      const id = newId("i_");
      const groups = [...(bundle?.groups ?? [])].sort((a, b) => a.position - b.position);
      const parent = input.parentId ? itemOf(input.parentId) : undefined;
      const groupId = parent?.group_id ?? input.groupId ?? groups[0]?.id ?? "";
      const first = Math.min(1024, ...(bundle?.items ?? []).filter((i) => i.group_id === groupId && !i.parent_id).map((i) => i.position));
      const now = Date.now();
      const draft: Item = { id, board_id: boardId!, group_id: groupId, parent_id: input.parentId ?? null, name: input.name || "New item", vals: (input.vals ?? {}) as Item["vals"], position: input.top ? first - 1024 : endOf(groupId, input.parentId), created_by: meId ?? null, created_at: now, updated_at: now, update_count: 0 };
      const item = (await change<Item>({ kind: "create", method: "POST", path: "/items", body: { boardId, ...input, id }, key: `create:${id}`, target: id, name: draft.name, item: draft })) ?? draft;
      apply({ t: "item.upsert", item });
      return item;
    },
    moveItem: (itemId: string, groupId: string, position: number) => {
      patch((b) => ({ ...b, items: b.items.map((i) => (i.id === itemId ? { ...i, group_id: groupId, position } : i)) }));
      return change(moveOp(itemId, groupId, position));
    },
    bulk: async (ids: string[], action: "set" | "move" | "archive" | "delete" | "duplicate" | "restore", extra: { columnId?: string; value?: unknown; groupId?: string; boardId?: string } = {}) => {
      if (action === "restore" && (await takeBack(ids))) return void load();
      const each = action === "set" ? ids.map((id) => valueOp(id, extra.columnId!, extra.value))
        : action === "delete" || action === "archive" ? ids.map((id) => removeOp(id, action))
        : action === "move" && !extra.boardId ? ids.map((id, n) => moveOp(id, extra.groupId!, endOf(extra.groupId!) + n * 1024)) : null;
      if (action === "delete" || action === "archive") patch((b) => ({ ...b, items: b.items.filter((i) => !ids.includes(i.id)) }));
      if (!each) return void (await run(api.post("/items/bulk", { ids, action, ...extra })));
      if (!isWaiting()) {
        try {
          return void (await api.post("/items/bulk", { ids, action, ...extra }));
        } catch (e) {
          if (!(e instanceof ApiError) || e.status !== 0) return void (await run(Promise.reject(e)));
        }
      }
      // offline they wait one by one, like any other change
      for (const op of each) await change(op);
      if (action === "set" || action === "move") await load();
    },
    deleteItem: (itemId: string) => {
      const s = snapshot();
      patch((b) => ({ ...b, items: b.items.filter((i) => i.id !== itemId && i.parent_id !== itemId) }));
      return change(removeOp(itemId, "delete"), restore(s));
    },
    archiveItem: (itemId: string) => {
      patch((b) => ({ ...b, items: b.items.filter((i) => i.id !== itemId) }));
      return change(removeOp(itemId, "archive")).then(() =>
        toast("Item archived", { icon: "🗄️", action: { label: "Undo", run: async () => { if (!(await takeBack([itemId]))) await run(api.post(`/items/${itemId}/restore`)); await load(); } } }),
      );
    },
    duplicateItem: (itemId: string) => run(api.post<Item>(`/items/${itemId}/duplicate`)).then((item) => apply({ t: "item.upsert", item })),
    addGroup: (name = "New group", top = true) => run(api.post<Group>(`/boards/${boardId}/groups`, { name, top })).then((group) => apply({ t: "group.upsert", group })),
    updateGroup: (groupId: string, p: Partial<Pick<Group, "name" | "color" | "position" | "collapsed">>) => {
      const s = snapshot();
      patch((b) => ({ ...b, groups: b.groups.map((g) => (g.id === groupId ? { ...g, ...p } : g)) }));
      const folding = Object.keys(p).every((k) => k === "collapsed");
      if (folding) return canManage ? api.patch(`/boards/${boardId}/groups/${groupId}`, p).catch(quietOffline) : Promise.resolve(); // just for you
      return run(api.patch(`/boards/${boardId}/groups/${groupId}`, p), restore(s));
    },
    deleteGroup: (groupId: string) => run(api.del(`/boards/${boardId}/groups/${groupId}`)).then(() => apply({ t: "group.delete", id: groupId })),
    duplicateGroup: (groupId: string) => run(api.post(`/boards/${boardId}/groups/${groupId}/duplicate`)),
    addColumn: (input: { title: string; type: string; settings?: object; afterColumnId?: string }) =>
      run(api.post<Column>(`/boards/${boardId}/columns`, input)).then((column) => {
        apply({ t: "column.upsert", column });
        return column;
      }),
    updateColumn: (columnId: string, p: Partial<Pick<Column, "title" | "width" | "position" | "description" | "type">> & { settings?: object }) => {
      const s = snapshot();
      patch((b) => ({ ...b, columns: b.columns.map((c) => (c.id === columnId ? { ...c, ...p, settings: p.settings ? { ...c.settings, ...p.settings } : c.settings } as Column : c)) }));
      return run(api.patch<Column>(`/boards/${boardId}/columns/${columnId}`, p), restore(s)).then((column) => apply({ t: "column.upsert", column }));
    },
    deleteColumn: (columnId: string) => {
      const s = snapshot();
      patch((b) => ({ ...b, columns: b.columns.filter((c) => c.id !== columnId) }));
      return run(api.del(`/boards/${boardId}/columns/${columnId}`), restore(s));
    },
    addView: (input: { name: string; type: View["type"]; settings?: ViewSettings; personal?: boolean }) =>
      run(api.post<View>(`/boards/${boardId}/views`, input)).then((view) => {
        apply({ t: "view.upsert", view });
        return view;
      }),
    updateView: (viewId: string, p: { name?: string; settings?: ViewSettings; position?: number }) => {
      patch((b) => ({ ...b, views: b.views.map((v) => (v.id === viewId ? { ...v, name: p.name ?? v.name, settings: p.settings ? { ...v.settings, ...p.settings } : v.settings } : v)) }));
      if (!canManage && p.settings) return Promise.resolve(); // filter and sort for yourself, without changing everyone's view
      const saved = api.patch<View>(`/boards/${boardId}/views/${viewId}`, p);
      return Object.keys(p).every((k) => k === "settings") ? saved.catch(quietOffline) : run(saved);
    },
    deleteView: (viewId: string) => run(api.del(`/boards/${boardId}/views/${viewId}`)).then(() => apply({ t: "view.delete", id: viewId })),
    updateBoard: (p: Partial<Board>) => {
      const s = snapshot();
      patch((b) => ({ ...b, board: { ...b.board, ...p } }));
      return run(api.patch(`/boards/${boardId}`, p), restore(s));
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
