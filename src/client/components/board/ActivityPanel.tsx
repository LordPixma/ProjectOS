// Board-wide activity log with person filter and pagination.
import { useCallback, useEffect, useState } from "react";
import { X, History } from "lucide-react";
import type { Activity } from "../../../shared/types";
import { useBoardCtx } from "../../lib/board";
import { api } from "../../lib/api";
import { toastError } from "../../lib/toast";
import { timeAgo } from "../../lib/util";
import { Avatar, Spinner } from "../ui";
import { describeActivity } from "../ItemPanel";

export default function ActivityPanel({ onClose, onOpenItem }: { onClose: () => void; onOpenItem: (id: string) => void }) {
  const { bundle, derived } = useBoardCtx();
  const [rows, setRows] = useState<Activity[]>([]);
  const [busy, setBusy] = useState(true);
  const [more, setMore] = useState(true);
  const [who, setWho] = useState("");
  const load = useCallback(
    async (before?: number) => {
      setBusy(true);
      try {
        const r = await api.get<Activity[]>(`/boards/${bundle.board.id}/activity${before ? `?before=${before}` : ""}`);
        setRows((x) => (before ? [...x, ...r] : r));
        setMore(r.length === 100);
      } catch (e) {
        toastError(e);
      } finally {
        setBusy(false);
      }
    },
    [bundle.board.id],
  );
  useEffect(() => void load(), [load]);
  const shown = who ? rows.filter((r) => r.user_id === who) : rows;
  // group by day
  const days = new Map<string, Activity[]>();
  shown.forEach((a) => {
    const d = new Date(a.created_at).toDateString();
    days.set(d, [...(days.get(d) ?? []), a]);
  });
  return (
    <>
      <div className="fixed inset-0 z-30" onMouseDown={onClose} />
      <aside className="safe-right fixed top-0 right-0 bottom-0 z-30 w-[min(520px,100vw)] bg-surface shadow-pop border-l border-line flex flex-col animate-slide">
        <div className="flex items-center gap-2 px-5 py-4 border-b border-line-soft">
          <History size={18} />
          <h2 className="font-semibold text-lg flex-1">Activity log</h2>
          <select className="input h-8 w-[160px]" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">Everyone</option>
            {bundle.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <button className="icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-3">
          {[...days.entries()].map(([day, list]) => (
            <div key={day} className="mb-4">
              <div className="text-xs font-semibold text-fg-3 uppercase mb-2 sticky top-0 bg-surface py-1">{day === new Date().toDateString() ? "Today" : day}</div>
              {list.map((a) => {
                const u = derived.users[a.user_id ?? ""];
                return (
                  <div key={a.id} className="flex gap-2.5 py-2 border-b border-line-soft">
                    <Avatar user={u ?? { name: "⚙" }} size={26} />
                    <div className="flex-1 min-w-0 text-sm">
                      {a.item_id && a.item_name && (
                        <button className="font-medium hover:text-primary truncate block max-w-full text-left" onClick={() => onOpenItem(a.item_id!)}>{a.item_name}</button>
                      )}
                      <div className="text-fg-2">{describeActivity(a, derived.columns, (id) => derived.users[id ?? ""]?.name ?? "Automation", derived.ctx)}</div>
                    </div>
                    <div className="text-xs text-fg-3 shrink-0" title={new Date(a.created_at).toLocaleString()}>{timeAgo(a.created_at)}</div>
                  </div>
                );
              })}
            </div>
          ))}
          {!busy && shown.length === 0 && <div className="text-center text-sm text-fg-3 py-10">No activity yet.</div>}
          {busy ? <div className="flex justify-center py-4"><Spinner /></div> : more && rows.length > 0 && <button className="btn-outline w-full" onClick={() => load(rows[rows.length - 1].created_at)}>Load older</button>}
        </div>
      </aside>
    </>
  );
}
