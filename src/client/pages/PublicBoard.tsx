// Read-only shared board (/share/:token) — no auth, no app chrome.
import { Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { Eye, Search, X } from "lucide-react";
import type { ViewSettings } from "../../shared/types";
import { COLUMN_TYPE_MAP } from "../../shared/columns";
import { BoardCtx, applyView, useBoard, useBoardCtx } from "../lib/board";
import { useCellEnv } from "../cells/useCellEnv";
import { Cell } from "../cells/Cell";
import { cn, timeAgo } from "../lib/util";
import { Icon, Markdown, Modal, PageLoader, Spinner } from "../components/ui";
import { VIEW_COMPONENTS, VIEW_TYPES } from "../views";
import { Logo } from "./Auth";

export default function PublicBoardPage() {
  const { token } = useParams();
  const board = useBoard(undefined, { publicToken: token });
  const [viewId, setViewId] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<Record<string, Partial<ViewSettings>>>({});
  const [search, setSearch] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);

  const views = useMemo(() => (board.derived?.views ?? []).filter((v) => v.type !== "form" && VIEW_COMPONENTS[v.type]), [board.derived?.views]);
  const base = views.find((v) => v.id === viewId) ?? views[0];
  const view = useMemo(() => (base ? { ...base, settings: { ...base.settings, ...overrides[base.id] } } : undefined), [base, overrides]);

  const items = useMemo(() => {
    if (!board.derived || !view) return [];
    return applyView(board.derived.topItems, board.derived.columns, { ...view.settings, search }, undefined, board.derived.ctx);
  }, [board.derived, view, search]);

  const boardName = board.bundle?.board.name;
  useEffect(() => {
    if (boardName) document.title = `${boardName} · ProjectOS`;
  }, [boardName]);

  if (board.error)
    return (
      <Shell>
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="card p-10 text-center max-w-md">
            <div className="text-5xl mb-3">🔗</div>
            <h1 className="text-xl font-semibold">This link is no longer active</h1>
            <p className="text-fg-2 mt-2">The board's owner may have turned off sharing or the board was archived. Ask them for a new link.</p>
            <Link to="/" className="btn-primary mt-6 inline-flex">Go to ProjectOS</Link>
          </div>
        </div>
      </Shell>
    );

  if (!board.bundle || !board.derived)
    return (
      <Shell>
        <PageLoader />
      </Shell>
    );

  const b = board.bundle.board;
  const View = view ? VIEW_COMPONENTS[view.type] : null;

  return (
    <Shell>
      <BoardCtx.Provider value={board}>
        <div className="px-6 pt-5 pb-0 bg-surface border-b border-line-soft">
          <div className="flex items-start gap-3">
            {b.icon && <span className="text-3xl leading-none mt-0.5">{b.icon}</span>}
            <div className="min-w-0 flex-1">
              <h1 className="text-2xl font-bold truncate">{b.name}</h1>
              {b.description && <Markdown text={b.description} className="text-sm text-fg-2 mt-1 max-w-3xl" />}
            </div>
            <span className="chip bg-surface-3 text-fg-2 shrink-0 mt-1.5">
              <Eye size={12} /> View only
            </span>
          </div>
          <div className="flex items-end gap-2 mt-4">
            <div className="flex items-center gap-0.5 overflow-x-auto -mb-px flex-1 min-w-0">
              {views.map((v) => {
                const meta = VIEW_TYPES.find((t) => t.type === v.type);
                const active = v.id === view?.id;
                return (
                  <button
                    key={v.id}
                    onClick={() => setViewId(v.id)}
                    className={cn("flex items-center gap-1.5 px-3 h-9 text-sm border-b-2 whitespace-nowrap transition-colors", active ? "border-primary text-fg font-medium" : "border-transparent text-fg-2 hover:text-fg hover:bg-hover rounded-t-md")}
                  >
                    <Icon name={meta?.icon ?? "Table2"} size={15} />
                    {v.name}
                  </button>
                );
              })}
            </div>
            <div className="relative mb-1.5 shrink-0">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-3" />
              <input className="input h-8 pl-8 w-[220px]" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
              {search && (
                <button className="absolute right-2 top-1/2 -translate-y-1/2 text-fg-3 hover:text-fg" onClick={() => setSearch("")} aria-label="Clear search">
                  <X size={14} />
                </button>
              )}
            </div>
          </div>
        </div>
        <div className="flex-1 min-h-0 flex flex-col overflow-auto">
          {view && View ? (
            <Suspense fallback={<PageLoader />}>
              <View
                key={view.id}
                view={view}
                items={items}
                openItem={setOpenId}
                updateSettings={(s) => setOverrides((o) => ({ ...o, [view.id]: { ...o[view.id], ...s } }))}
              />
            </Suspense>
          ) : (
            <div className="p-10 text-center text-fg-2">This board has no shared views.</div>
          )}
        </div>
        {openId && <ItemModal itemId={openId} onClose={() => setOpenId(null)} />}
      </BoardCtx.Provider>
    </Shell>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="h-full flex flex-col bg-bg">
      <header className="h-12 shrink-0 bg-surface border-b border-line-soft flex items-center gap-2 px-4">
        <Link to="/" className="flex items-center gap-2">
          <Logo size={24} />
          <span className="font-semibold">ProjectOS</span>
        </Link>
        <div className="flex-1" />
        <span className="text-xs text-fg-3 hidden sm:inline">Shared with you as a read-only link</span>
        <Link to="/signup" className="btn-primary btn-sm">Try ProjectOS free</Link>
      </header>
      {children}
    </div>
  );
}

function ItemModal({ itemId, onClose }: { itemId: string; onClose: () => void }) {
  const b = useBoardCtx();
  const env = useCellEnv();
  const item = b.derived.items.find((i) => i.id === itemId);
  if (!item)
    return (
      <Modal open onClose={onClose} title="Item">
        <div className="py-6 flex justify-center">
          <Spinner />
        </div>
      </Modal>
    );
  const group = b.derived.groups.find((g) => g.id === item.group_id);
  const columns = b.derived.columns.filter((c) => !c.is_subitem);
  const subitems = b.derived.subitemsOf(item.id);
  return (
    <Modal open onClose={onClose} width={640} title={<span className="break-words">{item.name}</span>}>
      <div className="flex items-center gap-2 text-xs text-fg-2 mb-4">
        {group && (
          <span className="chip text-white" style={{ background: group.color }}>
            {group.name}
          </span>
        )}
        <span>Updated {timeAgo(item.updated_at)}</span>
      </div>
      <div className="grid gap-px rounded-lg overflow-hidden border border-line-soft bg-line-soft">
        {columns.map((c) => (
          <div key={c.id} className="grid grid-cols-[180px_1fr] bg-surface">
            <div className="flex items-center gap-2 px-3 py-2 text-sm text-fg-2 border-r border-line-soft">
              <Icon name={COLUMN_TYPE_MAP[c.type]?.icon ?? "Square"} size={14} className="text-fg-3 shrink-0" />
              <span className="truncate">{c.title}</span>
            </div>
            <div className="h-10 flex items-center [&>*]:w-full [&>*]:h-full">
              <Cell item={item} column={c} env={env} />
            </div>
          </div>
        ))}
      </div>
      {subitems.length > 0 && (
        <div className="mt-5">
          <div className="text-sm font-semibold mb-2">Subitems ({subitems.length})</div>
          <ul className="grid gap-1">
            {subitems.map((s) => (
              <li key={s.id} className="text-sm px-3 py-1.5 rounded-md bg-surface-2 truncate">
                {s.name}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}
