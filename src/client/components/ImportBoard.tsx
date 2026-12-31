// New boards from elsewhere: monday.com, through its API, or a CSV file.
import { useEffect, useMemo, useState } from "react";
import { Check, FileSpreadsheet, Search, TriangleAlert, Upload } from "lucide-react";
import { useNavigate } from "react-router";
import { api } from "../lib/api";
import { useApp } from "../lib/app";
import { toast, toastError } from "../lib/toast";
import { cn } from "../lib/util";
import { CsvPicker, useCsv } from "./CsvImport";
import { Spinner } from "./ui";

interface MBoard { id: string; name: string; items: number; workspace: string }
interface Result { id: string; name: string; items: number; subitems: number; comments: number; people: string[]; notCopied: string[]; snapshots: string[] }

export function ImportBoard({ folderId, onClose, onBusy }: { folderId: string | null; onClose: () => void; onBusy: (b: boolean) => void }) {
  const [from, setFrom] = useState<"monday" | "csv">("monday");
  return (
    <div>
      <div className="grid grid-cols-2 gap-2.5 mb-5">
        {([["monday", "monday.com", "Copy whole boards", <span key="m" className="flex gap-0.5"><i className="w-1.5 h-4 rounded-full bg-[#f62b54] -skew-x-12" /><i className="w-1.5 h-4 rounded-full bg-[#ffcc00] -skew-x-12" /><i className="w-1.5 h-4 rounded-full bg-[#00ca72] -skew-x-12" /></span>], ["csv", "CSV file", "Excel, Sheets, ClickUp, Asana…", <FileSpreadsheet key="c" size={18} className="text-success" />]] as const).map(([id, title, sub, icon]) => (
          <button key={id} onClick={() => setFrom(id)} aria-pressed={from === id} className={cn("text-left p-3 rounded-lg border transition-colors flex items-center gap-3 min-w-0", from === id ? "border-primary bg-primary-soft/40" : "border-line-soft hover:border-line hover:bg-surface-2")}>
            {icon}<span className="min-w-0"><span className="block font-semibold text-sm">{title}</span><span className="block text-xs text-fg-3 truncate">{sub}</span></span>
          </button>
        ))}
      </div>
      {from === "monday" ? <FromMonday folderId={folderId} onClose={onClose} onBusy={onBusy} /> : <FromCsv folderId={folderId} onClose={onClose} onBusy={onBusy} />}
    </div>
  );
}

function FromCsv({ folderId, onClose, onBusy }: { folderId: string | null; onClose: () => void; onBusy: (b: boolean) => void }) {
  const { workspace, refreshTree } = useApp();
  const nav = useNavigate();
  const none = useMemo(() => [], []);
  const csv = useCsv(none);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (csv.file) setName(csv.file.name.replace(/\.\w+$/, "").replace(/[_-]+/g, " ").trim()); }, [csv.file]);
  useEffect(() => onBusy(busy), [busy, onBusy]);
  const run = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ id: string; created: number }>("/import/csv", { workspaceId: workspace!.id, folderId, name, ...csv.payload() });
      await refreshTree();
      toast(`Imported ${r.created} items`, { icon: "📥" });
      setBusy(false);
      onClose();
      nav(`/boards/${r.id}`);
    } catch (e) {
      toastError(e);
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      {csv.file && <label className="block"><span className="label">Board name</span><input className="input" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></label>}
      <CsvPicker csv={csv} columns={none} />
      <div className="flex justify-end gap-2">
        <button className="btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="btn-primary" disabled={!csv.ready || !name.trim() || busy} onClick={run}>{busy ? <Spinner size={14} className="text-white" /> : <Upload size={14} />} Import{csv.ready ? ` ${csv.count} rows` : ""}</button>
      </div>
    </div>
  );
}

const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;

function FromMonday({ folderId, onClose, onBusy }: { folderId: string | null; onClose: () => void; onBusy: (b: boolean) => void }) {
  const { workspace, refreshTree } = useApp();
  const nav = useNavigate();
  const [token, setToken] = useState("");
  const [data, setData] = useState<{ account: string; boards: MBoard[] } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [comments, setComments] = useState(true);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<Record<string, "running" | Result | { error: string }>>({});
  useEffect(() => onBusy(busy), [busy, onBusy]);
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  const connect = async () => {
    setBusy(true);
    try {
      setData(await api.post("/import/monday/boards", { token }));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  // one board at a time: monday limits how much can be read per minute
  const run = async () => {
    setBusy(true);
    for (const id of picked) {
      setState((s) => ({ ...s, [id]: "running" }));
      try {
        const r = await api.post<Result>("/import/monday", { workspaceId: workspace!.id, folderId, token, mondayBoardId: id, comments });
        setState((s) => ({ ...s, [id]: r }));
        refreshTree();
      } catch (e) {
        setState((s) => ({ ...s, [id]: { error: (e as Error).message } }));
      }
    }
    setBusy(false);
  };

  if (!data)
    return (
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (token.trim() && !busy) connect(); }}>
        <ol className="list-decimal pl-5 text-sm text-fg-2 space-y-1">
          <li>In monday.com, click your profile picture and choose <span className="text-fg">Developers</span>.</li>
          <li>Open <span className="text-fg">API token</span>, choose Show and copy it.</li>
          <li>Paste it here. You'll choose the boards next.</li>
        </ol>
        <label className="block"><span className="label">monday.com API token</span><input className="input font-mono" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} /></label>
        <p className="text-xs text-fg-3">It's only used to read your boards during this import. It isn't saved, and nothing changes in monday.com.</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={!token.trim() || busy}>{busy && <Spinner size={14} className="text-white" />} Show my boards</button>
        </div>
      </form>
    );

  const started = Object.keys(state).length > 0;
  const done = started && !busy;
  const shown = (started ? data.boards.filter((b) => picked.has(b.id)) : data.boards).filter((b) => started || !q || `${b.name} ${b.workspace}`.toLowerCase().includes(q.toLowerCase()));
  const results = Object.values(state).filter((r): r is Result => typeof r === "object" && "id" in r);
  const people = [...new Set(results.flatMap((r) => r.people))];
  const Row = started ? "div" : "label";
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (!n.delete(id)) n.add(id); return n; });
  return (
    <div>
      {!started && (
        <div className="relative mb-2">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-3" />
          <input className="input pl-8" placeholder={`Search ${plural(data.boards.length, "board")} in ${data.account}`} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      )}
      <ul className="border border-line-soft rounded-lg divide-y divide-line-soft max-h-[320px] overflow-y-auto">
        {!shown.length && <li className="p-4 text-sm text-fg-3 text-center">{data.boards.length ? "No boards match." : "This monday.com account has no boards this token can open."}</li>}
        {shown.map((b) => {
          const s = state[b.id];
          const r = typeof s === "object" && "id" in s ? s : null;
          const err = typeof s === "object" && "error" in s ? s.error : null;
          return (
            <li key={b.id}>
              <Row className={cn("flex items-center gap-3 px-3 py-2.5 text-sm", !started && "cursor-pointer hover:bg-hover")}>
                {!started ? <input type="checkbox" checked={picked.has(b.id)} onChange={() => toggle(b.id)} /> : s === "running" ? <Spinner size={15} /> : r ? <Check size={15} className="text-success shrink-0" /> : err ? <TriangleAlert size={15} className="text-danger shrink-0" /> : <span className="w-[15px]" />}
                <span className="flex-1 min-w-0">
                  <span className="block font-medium truncate">{b.name}</span>
                  <span className={cn("block text-xs", err ? "text-danger" : "text-fg-3 truncate")}>
                    {err ?? (r ? [plural(r.items, "item"), r.subitems && plural(r.subitems, "subitem"), r.comments && plural(r.comments, "comment")].filter(Boolean).join(", ") : s === "running" ? "Copying…" : `${b.workspace} · ${plural(b.items, "item")}`)}
                  </span>
                  {r && r.snapshots.length > 0 && <span className="block text-xs text-fg-3">Copied as plain text: {r.snapshots.join(", ")}</span>}
                  {r && r.notCopied.length > 0 && <span className="block text-xs text-warning">Not copied: {r.notCopied.join(", ")}</span>}
                </span>
                {r && !busy && <button className="btn-outline btn-sm" onClick={() => { onClose(); nav(`/boards/${r.id}`); }}>Open</button>}
              </Row>
            </li>
          );
        })}
      </ul>
      {!started ? (
        <div className="mt-3 text-sm space-y-2">
          <label className="flex items-center gap-2"><input type="checkbox" checked={comments} onChange={(e) => setComments(e.target.checked)} /> Copy comments too</label>
          <p className="text-xs text-fg-3">Groups, columns, items and subitems are copied. People are matched by email with this workspace's members. Files, automations and views aren't copied, and linked boards, mirrors and formulas become plain text.</p>
        </div>
      ) : (
        done && people.length > 0 && <p className="mt-3 text-sm text-fg-2">Not assigned, because they aren't in this workspace: {people.join(", ")}. Invite them before importing to keep their assignments.</p>
      )}
      <div className="flex justify-end gap-2 mt-4">
        {done ? <button className="btn-primary" onClick={onClose}>Close</button> : (
          <>
            <button className="btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
            <button className="btn-primary" disabled={!picked.size || busy} onClick={run}>{busy ? <Spinner size={14} className="text-white" /> : <Upload size={14} />} {busy ? "Copying…" : picked.size ? `Copy ${plural(picked.size, "board")}` : "Copy boards"}</button>
          </>
        )}
      </div>
    </div>
  );
}
