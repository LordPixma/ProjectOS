// CSV / spreadsheet import with column mapping and preview.
import { useMemo, useState } from "react";
import { Upload, FileSpreadsheet } from "lucide-react";
import { useBoardCtx } from "../../lib/board";
import { api } from "../../lib/api";
import { toast, toastError } from "../../lib/toast";
import { Modal, Spinner } from "../ui";

function parseCSV(text: string, max = 6): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length && rows.length < max; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (rows.length < max) { row.push(cell); if (row.some((x) => x !== "")) rows.push(row); }
  return rows;
}

export default function ImportModal({ onClose }: { onClose: () => void }) {
  const { bundle, derived, actions } = useBoardCtx();
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const [hasHeader, setHasHeader] = useState(true);
  const [mapping, setMapping] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const preview = useMemo(() => (csv ? parseCSV(csv, 6) : []), [csv]);
  const header = hasHeader ? preview[0] ?? [] : (preview[0] ?? []).map((_, i) => `Column ${i + 1}`);
  const sample = hasHeader ? preview.slice(1) : preview.slice(0, 5);
  const totalRows = useMemo(() => (csv ? csv.split(/\r?\n/).filter((l) => l.trim()).length - (hasHeader ? 1 : 0) : 0), [csv, hasHeader]);

  const autoMap = (hdr: string[]) =>
    hdr.map((h, i) => {
      const t = h.trim().toLowerCase();
      if (i === 0 || ["name", "title", "item", "task"].includes(t)) return i === 0 || !hdr.slice(0, i).some((x) => ["name", "title", "item", "task"].includes(x.trim().toLowerCase())) ? "name" : "";
      if (t === "group" || t === "section" || t === "stage") return "group";
      const col = derived.columns.find((c) => c.title.toLowerCase() === t);
      return col ? col.id : "new";
    });

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    const text = await f.text();
    setCsv(text);
    setFileName(f.name);
    const p = parseCSV(text, 2);
    setMapping(autoMap(hasHeader ? p[0] ?? [] : (p[0] ?? []).map(() => "")));
  };

  const run = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ created: number }>(`/boards/${bundle.board.id}/import`, { csv, mapping, hasHeader });
      toast(`Imported ${r.created} ${bundle.board.item_noun}s`, { icon: "📥" });
      await actions.reload();
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title="Import from CSV" width={820} footer={
      <>
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" disabled={!csv || !mapping.includes("name") || busy} onClick={run}>{busy ? <Spinner size={15} className="text-white" /> : <Upload size={15} />} Import {totalRows > 0 ? `${Math.min(totalRows, 5000)} rows` : ""}</button>
      </>
    }>
      {!csv ? (
        <label className="flex flex-col items-center justify-center gap-3 border-2 border-dashed border-line rounded-xl h-48 cursor-pointer text-fg-3 hover:border-primary" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); onFile(e.dataTransfer.files[0]); }}>
          <FileSpreadsheet size={36} />
          <div className="text-sm">Drop a <b>.csv</b> file or <span className="text-primary">browse</span></div>
          <div className="text-xs">Export from Excel, Google Sheets, monday.com, ClickUp, Asana or Trello as CSV.</div>
          <input type="file" accept=".csv,text/csv" hidden onChange={(e) => onFile(e.target.files?.[0])} />
        </label>
      ) : (
        <div>
          <div className="flex items-center gap-3 mb-3 text-sm">
            <FileSpreadsheet size={16} /> <b>{fileName}</b> <span className="text-fg-3">{totalRows} rows</span>
            <div className="flex-1" />
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={hasHeader} onChange={(e) => { setHasHeader(e.target.checked); setMapping(autoMap(e.target.checked ? preview[0] ?? [] : (preview[0] ?? []).map(() => ""))); }} /> First row is a header</label>
            <button className="btn-ghost btn-sm" onClick={() => { setCsv(""); setMapping([]); }}>Choose another file</button>
          </div>
          <p className="text-xs text-fg-3 mb-2">Map each CSV column to a board column. One column must be the item <b>Name</b>. Unknown statuses and options are created automatically; people are matched by name or email.</p>
          <div className="overflow-x-auto border border-line rounded-lg">
            <table className="text-sm min-w-full">
              <thead>
                <tr className="bg-surface-2">
                  {header.map((h, i) => (
                    <th key={i} className="p-2 text-left font-normal min-w-[160px] border-r border-line-soft">
                      <div className="text-xs text-fg-3 mb-1 truncate">{h || `Column ${i + 1}`}</div>
                      <select className="input h-8" value={mapping[i] ?? ""} onChange={(e) => setMapping((m) => { const n = [...m]; n[i] = e.target.value; return n; })}>
                        <option value="">— Skip —</option>
                        <option value="name">Item name</option>
                        <option value="group">Group</option>
                        <option value="new">New text column</option>
                        {derived.columns.filter((c) => !["formula", "progress", "mirror", "creation_log", "last_updated", "button", "auto_number"].includes(c.type)).map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
                      </select>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sample.map((r, ri) => (
                  <tr key={ri} className="border-t border-line-soft">
                    {header.map((_, i) => <td key={i} className="p-2 truncate max-w-[220px] border-r border-line-soft text-fg-2">{r[i]}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!mapping.includes("name") && <div className="text-danger text-xs mt-2">Map one column to “Item name”.</div>}
        </div>
      )}
    </Modal>
  );
}
