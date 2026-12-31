// Column header menu + settings editor (rename, type-specific settings, sort, hide, delete) and the "add column" picker.
import { useEffect, useMemo, useState } from "react";
import { ArrowDownAZ, ArrowUpAZ, EyeOff, Info, Pencil, Settings2, Sigma, Trash2, ArrowLeft, ArrowRight, Plus } from "lucide-react";
import type { Column } from "../../../shared/types";
import { COLUMN_TYPES } from "../../../shared/columns";
import { FORMULA_FUNCTIONS, validateFormula } from "../../../shared/formula";
import { Icon, MenuDivider, MenuItem, Modal, confirmDialog, promptDialog } from "../ui";
import { useBoardCtx } from "../../lib/board";
import { useApp } from "../../lib/app";
import { api } from "../../lib/api";
import type { BoardBundle } from "../../../shared/types";

export function ColumnMenu({ column, close, onSort, onHide }: { column: Column; close: () => void; onSort: (dir: "asc" | "desc") => void; onHide: () => void }) {
  const { actions, derived, canManage } = useBoardCtx();
  const [settings, setSettings] = useState(false);
  const cols = derived.columns;
  const idx = cols.findIndex((c) => c.id === column.id);
  const move = (d: -1 | 1) => {
    const other = cols[idx + d];
    if (!other) return;
    const beyond = cols[idx + d * 2];
    const pos = beyond ? (other.position + beyond.position) / 2 : other.position + d * 1024;
    actions.updateColumn(column.id, { position: pos });
    close();
  };
  if (settings) return <ColumnSettingsModal column={column} onClose={() => { setSettings(false); close(); }} />;
  return (
    <div className="menu w-[230px]">
      {canManage && (
        <>
          <MenuItem icon={<Settings2 size={14} />} onClick={() => setSettings(true)}>Settings</MenuItem>
          <MenuItem icon={<Pencil size={14} />} onClick={async () => { close(); const t = await promptDialog("Rename column", column.title); if (t) actions.updateColumn(column.id, { title: t }); }}>Rename</MenuItem>
          <MenuItem icon={<Info size={14} />} onClick={async () => { close(); const d = await promptDialog("Column description", column.description ?? ""); if (d !== null) actions.updateColumn(column.id, { description: d }); }}>Add description</MenuItem>
          <MenuDivider />
        </>
      )}
      <MenuItem icon={<ArrowUpAZ size={14} />} onClick={() => { onSort("asc"); close(); }}>Sort ascending</MenuItem>
      <MenuItem icon={<ArrowDownAZ size={14} />} onClick={() => { onSort("desc"); close(); }}>Sort descending</MenuItem>
      <MenuItem icon={<EyeOff size={14} />} onClick={() => { onHide(); close(); }}>Hide in this view</MenuItem>
      {canManage && (
        <>
          <MenuItem icon={<ArrowLeft size={14} />} onClick={() => move(-1)}>Move left</MenuItem>
          <MenuItem icon={<ArrowRight size={14} />} onClick={() => move(1)}>Move right</MenuItem>
          <MenuDivider />
          <MenuItem danger icon={<Trash2 size={14} />} onClick={async () => { close(); if (await confirmDialog(`Delete column “${column.title}” and all its values?`, { danger: true, ok: "Delete" })) actions.deleteColumn(column.id); }}>Delete column</MenuItem>
        </>
      )}
    </div>
  );
}

export function AddColumnMenu({ close, afterColumnId }: { close: () => void; afterColumnId?: string }) {
  const { actions } = useBoardCtx();
  const [q, setQ] = useState("");
  const list = COLUMN_TYPES.filter((t) => t.label.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="menu w-[300px] p-2">
      <input autoFocus className="input h-8 mb-2" placeholder="Search column types" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="grid grid-cols-2 gap-1 max-h-[380px] overflow-y-auto">
        {list.map((t) => (
          <button
            key={t.type}
            title={t.description}
            className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-hover text-left text-[13px]"
            onClick={async () => {
              close();
              await actions.addColumn({ title: t.label, type: t.type, afterColumnId });
            }}
          >
            <span className="w-6 h-6 rounded bg-surface-3 flex items-center justify-center text-fg-2"><Icon name={t.icon} size={14} /></span>
            {t.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function ColumnSettingsModal({ column, onClose }: { column: Column; onClose: () => void }) {
  const { actions, derived, bundle } = useBoardCtx();
  const { tree } = useApp();
  const [title, setTitle] = useState(column.title);
  const [s, setS] = useState({ ...column.settings });
  const [desc, setDesc] = useState(column.description ?? "");
  const [relCols, setRelCols] = useState<Column[]>([]);
  const formulaError = column.type === "formula" && s.formula ? validateFormula(s.formula) : null;
  const relColumn = derived.columns.find((c) => c.id === s.relationColumnId);
  useEffect(() => {
    if (column.type !== "mirror" || !relColumn?.settings.boardIds?.length) return;
    Promise.all(relColumn.settings.boardIds.map((b) => api.get<BoardBundle>(`/boards/${b}`))).then((bs) => setRelCols(bs.flatMap((b) => b.columns))).catch(() => setRelCols([]));
  }, [column.type, relColumn]);
  const statusCols = useMemo(() => derived.columns.filter((c) => c.type === "status"), [derived.columns]);
  const save = async () => {
    await actions.updateColumn(column.id, { title, description: desc || null, settings: s });
    if (column.type === "mirror" || column.type === "board_relation") await actions.reload();
    onClose();
  };
  return (
    <Modal open onClose={onClose} title={<span className="flex items-center gap-2"><Icon name={COLUMN_TYPES.find((t) => t.type === column.type)?.icon ?? "Square"} /> Column settings</span>} width={520}
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={!!formulaError} onClick={save}>Save</button></>}>
      <div className="grid gap-3">
        <label className="label">Title<input className="input mt-1" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="label">Description<input className="input mt-1" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Help teammates understand this column" /></label>
        {column.type === "numbers" && (
          <div className="grid grid-cols-3 gap-2">
            <label className="label">Unit<input className="input mt-1" value={s.unit ?? ""} placeholder="$, %, h…" onChange={(e) => setS({ ...s, unit: e.target.value })} /></label>
            <label className="label">Unit position<select className="input mt-1" value={s.unitPosition ?? "right"} onChange={(e) => setS({ ...s, unitPosition: e.target.value as "left" | "right" })}><option value="left">Left</option><option value="right">Right</option></select></label>
            <label className="label">Decimals<input type="number" min={0} max={6} className="input mt-1" value={s.decimals ?? 0} onChange={(e) => setS({ ...s, decimals: +e.target.value })} /></label>
            <label className="label col-span-3">Group summary<select className="input mt-1" value={s.summary ?? "sum"} onChange={(e) => setS({ ...s, summary: e.target.value as "sum" })}>{["sum", "avg", "min", "max", "count", "none"].map((x) => <option key={x} value={x}>{x}</option>)}</select></label>
          </div>
        )}
        {column.type === "rating" && <label className="label">Max stars<input type="number" min={3} max={10} className="input mt-1" value={s.max ?? 5} onChange={(e) => setS({ ...s, max: +e.target.value })} /></label>}
        {column.type === "date" && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!s.includeTime} onChange={(e) => setS({ ...s, includeTime: e.target.checked })} /> Include time</label>}
        {column.type === "formula" && (
          <div>
            <label className="label">Formula</label>
            <textarea rows={3} className="input font-mono text-[13px]" value={s.formula ?? ""} onChange={(e) => setS({ ...s, formula: e.target.value })} placeholder='e.g. {Price} * {Quantity}   or   IF({Status} = "Done", "✅", DAYS({Due date}, TODAY()))' />
            {formulaError ? <div className="text-danger text-xs mt-1">{formulaError}</div> : <div className="text-success text-xs mt-1">Looks good</div>}
            <div className="text-xs text-fg-2 mt-2">Columns:</div>
            <div className="flex flex-wrap gap-1 mt-1">{derived.columns.filter((c) => c.id !== column.id).map((c) => <button key={c.id} className="chip bg-surface-3 hover:bg-hover" onClick={() => setS({ ...s, formula: `${s.formula ?? ""}{${c.title}}` })}>{c.title}</button>)}</div>
            <div className="text-xs text-fg-2 mt-2 flex items-center gap-1"><Sigma size={12} /> Functions:</div>
            <div className="flex flex-wrap gap-1 mt-1">{FORMULA_FUNCTIONS.map((f) => <button key={f} className="chip bg-surface-3 hover:bg-hover font-mono" onClick={() => setS({ ...s, formula: `${s.formula ?? ""}${f}(` })}>{f}</button>)}</div>
          </div>
        )}
        {column.type === "progress" && (
          <div>
            <span className="label">Status columns to track (done labels count toward progress)</span>
            {statusCols.map((c) => (
              <label key={c.id} className="flex items-center gap-2 text-sm py-0.5">
                <input type="checkbox" checked={(s.statusColumnIds ?? []).includes(c.id)} onChange={(e) => setS({ ...s, statusColumnIds: e.target.checked ? [...(s.statusColumnIds ?? []), c.id] : (s.statusColumnIds ?? []).filter((x) => x !== c.id) })} />
                {c.title}
              </label>
            ))}
            <div className="text-xs text-fg-3 mt-1">None selected = all status columns.</div>
          </div>
        )}
        {column.type === "board_relation" && (
          <div>
            <span className="label">Connect to boards</span>
            <div className="max-h-[200px] overflow-y-auto border border-line-soft rounded-md p-1">
              {(tree?.boards ?? []).map((b) => (
                <label key={b.id} className="flex items-center gap-2 text-sm px-2 py-1 rounded hover:bg-hover">
                  <input type="checkbox" checked={(s.boardIds ?? []).includes(b.id)} onChange={(e) => setS({ ...s, boardIds: e.target.checked ? [...(s.boardIds ?? []), b.id] : (s.boardIds ?? []).filter((x) => x !== b.id) })} />
                  <span>{b.icon ?? "📋"}</span> {b.name} {b.id === bundle.board.id && <span className="text-fg-3">(this board)</span>}
                </label>
              ))}
            </div>
          </div>
        )}
        {column.type === "mirror" && (
          <div className="grid gap-2">
            <label className="label">Connect boards column
              <select className="input mt-1" value={s.relationColumnId ?? ""} onChange={(e) => setS({ ...s, relationColumnId: e.target.value, mirrorColumnId: undefined })}>
                <option value="">Choose…</option>
                {derived.columns.filter((c) => c.type === "board_relation").map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
              </select>
            </label>
            {s.relationColumnId && (
              <label className="label">Column to mirror
                <select className="input mt-1" value={s.mirrorColumnId ?? ""} onChange={(e) => setS({ ...s, mirrorColumnId: e.target.value })}>
                  <option value="">Item name</option>
                  {relCols.map((c) => <option key={c.id} value={c.id}>{c.title} ({c.type})</option>)}
                </select>
              </label>
            )}
            {!derived.columns.some((c) => c.type === "board_relation") && <div className="text-xs text-warning">Add a “Connect boards” column first.</div>}
          </div>
        )}
        {(column.type === "dropdown" || column.type === "tags") && (
          <div>
            <span className="label">Options</span>
            {(s.options ?? []).map((o, i) => (
              <div key={o.id} className="flex gap-1.5 mb-1">
                <input type="color" className="w-8 h-8 rounded" value={o.color ?? "#579bfc"} onChange={(e) => setS({ ...s, options: s.options!.map((x, j) => (j === i ? { ...x, color: e.target.value } : x)) })} />
                <input className="input h-8" value={o.label} onChange={(e) => setS({ ...s, options: s.options!.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
                <button className="icon-btn" onClick={() => setS({ ...s, options: s.options!.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
              </div>
            ))}
            <button className="btn-ghost btn-sm" onClick={() => setS({ ...s, options: [...(s.options ?? []), { id: "o" + Math.random().toString(36).slice(2, 8), label: "New option", color: "#579bfc" }] })}><Plus size={14} /> Add option</button>
          </div>
        )}
        {column.type === "status" && <div className="text-xs text-fg-2">Tip: edit labels and colours directly from any status cell (“Edit labels”). Mark labels as “done” to drive progress, overdue and reminders.</div>}
      </div>
    </Modal>
  );
}
