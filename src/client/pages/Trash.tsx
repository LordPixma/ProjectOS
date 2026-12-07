// Archive & trash: restore archived boards and archived/deleted items (deleted items are purged after 30 days).
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Archive, RotateCcw, Trash2, LayoutGrid } from "lucide-react";
import { useApp } from "../lib/app";
import { api } from "../lib/api";
import { toast, toastError } from "../lib/toast";
import { timeAgo } from "../lib/util";
import { EmptyState, Spinner, Tabs, confirmDialog } from "../components/ui";

interface TrashData {
  boards: { id: string; name: string; icon: string | null; kind: string; archived_at: number }[];
  items: { id: string; name: string; board_id: string; board_name: string; archived_at: number | null; deleted_at: number | null }[];
}

export default function Trash() {
  const { workspace, refreshTree } = useApp();
  const [params] = useSearchParams();
  const boardFilter = params.get("board");
  const [data, setData] = useState<TrashData | null>(null);
  const [tab, setTab] = useState<"items" | "boards">(boardFilter ? "items" : "boards");
  const load = () => workspace && api.get<TrashData>(`/workspaces/${workspace.id}/trash`).then(setData).catch(toastError);
  useEffect(() => void load(), [workspace?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const restoreBoard = async (id: string) => {
    await api.post(`/boards/${id}/restore`).catch(toastError);
    toast("Board restored", { icon: "♻️" });
    load();
    refreshTree();
  };
  const restoreItem = async (id: string) => {
    await api.post(`/items/${id}/restore`).catch(toastError);
    toast("Item restored", { icon: "♻️" });
    load();
  };

  if (!data) return <div className="h-full flex items-center justify-center"><Spinner /></div>;
  const items = data.items.filter((i) => !boardFilter || i.board_id === boardFilter);
  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-[900px] mx-auto px-8 py-8">
        <h1 className="text-2xl font-semibold mb-1">Archive & trash</h1>
        <p className="text-sm text-fg-3 mb-5">Archived things stay until you restore them. Deleted items can be restored for 30 days.</p>
        <Tabs className="mb-4" value={tab} onChange={setTab} tabs={[{ id: "boards", label: "Boards", count: data.boards.length || undefined }, { id: "items", label: boardFilter ? "Items on this board" : "Items", count: items.length || undefined }]} />
        {tab === "boards" && (data.boards.length === 0 ? (
          <EmptyState icon={<Archive size={36} />} title="No archived boards" />
        ) : (
          <div className="card divide-y divide-line-soft">
            {data.boards.map((b) => (
              <div key={b.id} className="flex items-center gap-3 px-4 py-3">
                <span className="text-xl w-7 text-center">{b.icon || <LayoutGrid size={18} />}</span>
                <div className="flex-1"><div className="font-medium text-sm">{b.name}</div><div className="text-xs text-fg-3">Archived {timeAgo(b.archived_at)}</div></div>
                <button className="btn-outline btn-sm" onClick={() => restoreBoard(b.id)}><RotateCcw size={13} /> Restore</button>
                <button className="icon-btn" title="Delete forever" onClick={async () => { if (await confirmDialog(`Permanently delete “${b.name}” and everything on it? This can't be undone.`, { danger: true, ok: "Delete forever" })) { await api.del(`/boards/${b.id}?hard=1`).catch(toastError); load(); } }}><Trash2 size={14} /></button>
              </div>
            ))}
          </div>
        ))}
        {tab === "items" && (items.length === 0 ? (
          <EmptyState icon={<Trash2 size={36} />} title="Nothing here" />
        ) : (
          <div className="card divide-y divide-line-soft">
            {items.map((i) => (
              <div key={i.id} className="flex items-center gap-3 px-4 py-3">
                {i.deleted_at ? <Trash2 size={15} className="text-danger" /> : <Archive size={15} className="text-fg-3" />}
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-sm truncate">{i.name}</div>
                  <div className="text-xs text-fg-3"><Link className="hover:text-primary" to={`/boards/${i.board_id}`}>{i.board_name}</Link> · {i.deleted_at ? `deleted ${timeAgo(i.deleted_at)}, purged in ${Math.max(0, 30 - Math.floor((Date.now() - i.deleted_at) / 86400000))} days` : `archived ${timeAgo(i.archived_at!)}`}</div>
                </div>
                <button className="btn-outline btn-sm" onClick={() => restoreItem(i.id)}><RotateCcw size={13} /> Restore</button>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
