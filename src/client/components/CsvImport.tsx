// Choosing a CSV file and what each of its columns becomes. Used to fill a board and to make a new one.
import { useMemo, useState } from "react";
import { FileSpreadsheet } from "lucide-react";
import type { Column } from "../../shared/types";
import { COLUMN_TYPE_MAP, isComputed } from "../../shared/columns";
import { CSV_TYPES, MAX_ROWS, dateOrder, guessType, parseCSV, type DateOrder } from "../../shared/csv";
import { toast } from "../lib/toast";

const NAMES = /^(name|title|item|item name|task|task name|subject|summary|deal|project)$/i;
const localOrder = (): DateOrder => (new Intl.DateTimeFormat(undefined, { day: "2-digit", month: "2-digit" }).formatToParts(new Date(2026, 11, 31)).find((p) => p.type !== "literal")?.type === "month" ? "mdy" : "dmy");

export function useCsv(columns: Column[]) {
  const [file, setFile] = useState<{ name: string; text: string; rows: string[][] } | null>(null);
  const [hasHeader, setHeader] = useState(true);
  const [mapping, setMapping] = useState<string[]>([]);
  const [chosenOrder, setOrder] = useState<DateOrder | null>(null);

  const width = Math.max(0, ...(file?.rows.slice(0, 200).map((r) => r.length) ?? []));
  const body = useMemo(() => (hasHeader ? file?.rows.slice(1) : file?.rows) ?? [], [file, hasHeader]);
  const header = useMemo(() => Array.from({ length: width }, (_, i) => (hasHeader && file?.rows[0]?.[i]?.trim()) || `Column ${i + 1}`), [file, hasHeader, width]);

  const map = (rows: string[][], withHeader: boolean) => {
    const w = Math.max(0, ...rows.slice(0, 200).map((r) => r.length));
    const data = (withHeader ? rows.slice(1) : rows).slice(0, 1000);
    const titles = Array.from({ length: w }, (_, i) => (withHeader ? rows[0]?.[i]?.trim() ?? "" : ""));
    const name = Math.max(0, titles.findIndex((t) => NAMES.test(t)));
    setMapping(titles.map((t, i) => {
      if (i === name) return "name";
      if (/^(group|section|list)$/i.test(t)) return "group";
      const existing = t && columns.find((c) => c.title.toLowerCase() === t.toLowerCase() && !isComputed(c.type) && c.type !== "time_tracking");
      if (existing) return existing.id;
      const values = data.map((r) => r[i] ?? "");
      return values.some((v) => v.trim()) ? `new:${guessType(t, values)}` : "";
    }));
  };
  const load = async (f: File | undefined) => {
    if (!f) return;
    if (/\.xlsx?$/i.test(f.name)) return void toast("That's an Excel file. In Excel, save it as CSV first.", { kind: "error" });
    if (f.size > 5_000_000) return void toast("Files can be up to 5 MB.", { kind: "error" });
    const text = await f.text();
    const rows = parseCSV(text);
    if (!rows.length) return void toast("That file is empty.", { kind: "error" });
    setFile({ name: f.name, text, rows });
    map(rows, hasHeader);
  };
  // only ask which way round dates are when the file doesn't show it
  const detected = useMemo(() => {
    const values = mapping.flatMap((m, i) => (/^new:(date|timeline)$/.test(m) || ["date", "timeline"].includes(columns.find((c) => c.id === m)?.type ?? "") ? body.map((r) => r[i] ?? "") : []));
    return dateOrder(values);
  }, [mapping, body, columns]);
  const order = detected ?? chosenOrder ?? localOrder();

  return {
    file, header, body, mapping, hasHeader, load, order,
    askOrder: detected === null, setOrder,
    setTarget: (i: number, v: string) => setMapping((m) => m.map((x, k) => (k === i ? v : v === "name" && x === "name" ? "" : x))),
    setHasHeader: (v: boolean) => { setHeader(v); if (file) map(file.rows, v); },
    clear: () => { setFile(null); setMapping([]); },
    ready: !!file && mapping.includes("name") && body.length > 0,
    count: Math.min(body.length, MAX_ROWS),
    payload: () => ({ csv: file!.text, mapping, hasHeader, dateOrder: order }),
  };
}

export function CsvPicker({ csv, columns }: { csv: ReturnType<typeof useCsv>; columns: Column[] }) {
  const { file, header, body, mapping } = csv;
  const [over, setOver] = useState(false);
  if (!file)
    return (
      <label
        className={`flex flex-col items-center justify-center gap-3 border-2 border-dashed rounded-xl h-48 px-4 text-center cursor-pointer text-fg-3 hover:border-primary ${over ? "border-primary bg-primary-soft" : "border-line"}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); csv.load(e.dataTransfer.files[0]); }}
      >
        <FileSpreadsheet size={36} />
        <div className="text-sm">Drop a <b>.csv</b> file or <span className="text-primary">browse</span></div>
        <div className="text-xs">Excel, Google Sheets, ClickUp, Asana and Trello can all save or export CSV.</div>
        <input type="file" accept=".csv,.tsv,.txt,text/csv" hidden onChange={(e) => { csv.load(e.target.files?.[0]); e.target.value = ""; }} />
      </label>
    );
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mb-3 text-sm">
        <FileSpreadsheet size={16} className="shrink-0" /> <b className="truncate max-w-[240px]">{file.name}</b> <span className="text-fg-3">{body.length} rows</span>
        <div className="flex-1" />
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={csv.hasHeader} onChange={(e) => csv.setHasHeader(e.target.checked)} /> First row is a header</label>
        <button className="btn-ghost btn-sm" onClick={csv.clear}>Choose another file</button>
      </div>
      <div className="overflow-x-auto border border-line rounded-lg">
        <table className="text-sm min-w-full">
          <thead>
            <tr className="bg-surface-2">
              {header.map((h, i) => (
                <th key={i} className="p-2 text-left font-normal min-w-[160px] border-r border-line-soft last:border-0">
                  <div className="text-xs text-fg-3 mb-1 truncate max-w-[220px]">{h}</div>
                  <select className="input h-8" aria-label={`Import ${h} as`} value={mapping[i] ?? ""} onChange={(e) => csv.setTarget(i, e.target.value)}>
                    <option value="">Skip</option>
                    <option value="name">Item name</option>
                    <option value="group">Group</option>
                    {columns.length > 0 && <optgroup label="Board columns">{columns.filter((c) => !isComputed(c.type) && !["time_tracking", "files", "board_relation", "dependency", "vote"].includes(c.type)).map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</optgroup>}
                    <optgroup label="New column">{CSV_TYPES.map((t) => <option key={t} value={`new:${t}`}>{COLUMN_TYPE_MAP[t].label}</option>)}</optgroup>
                  </select>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.slice(0, 5).map((r, ri) => (
              <tr key={ri} className="border-t border-line-soft">
                {header.map((_, i) => <td key={i} className="p-2 truncate max-w-[220px] border-r border-line-soft last:border-0 text-fg-2">{r[i]}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="text-xs text-fg-3 mt-2 space-y-1">
        {csv.askOrder && (
          <label className="flex items-center gap-2 text-sm text-fg">Dates such as 4/3/2026 are
            <select className="input w-auto h-8" value={csv.order} onChange={(e) => csv.setOrder(e.target.value as DateOrder)}><option value="dmy">day first (4 March)</option><option value="mdy">month first (April 3)</option></select>
          </label>
        )}
        <p>New statuses and options are added for you. People are matched by name or email with this workspace's members.</p>
        {body.length > MAX_ROWS && <p className="text-warning">Only the first {MAX_ROWS.toLocaleString()} rows will be imported.</p>}
        {!mapping.includes("name") && <p className="text-danger">Choose the column that holds the item names.</p>}
      </div>
    </div>
  );
}
