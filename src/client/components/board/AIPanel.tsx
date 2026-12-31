// Board AI assistant (Workers AI): ask questions about the board, generate items, fill a column.
import { useEffect, useRef, useState } from "react";
import { X, Sparkles, Send, ListPlus, Columns3 } from "lucide-react";
import { useBoardCtx } from "../../lib/board";
import { api } from "../../lib/api";
import { toast, toastError } from "../../lib/toast";
import { Markdown, Spinner, Tabs } from "../ui";
import { cn } from "../../lib/util";

type Tab = "ask" | "generate" | "fill";
interface Msg { role: "user" | "assistant"; content: string }

const SUGGESTIONS = ["What's overdue or at risk?", "Summarize progress by group", "Who has the most work assigned?", "What changed recently and what should we focus on next?"];

export default function AIPanel({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<Tab>("ask");
  return (
    <>
      <div className="fixed inset-0 z-30" onMouseDown={onClose} />
      <aside className="safe-right fixed top-0 right-0 bottom-0 z-30 w-[min(480px,100vw)] bg-surface shadow-pop border-l border-line flex flex-col animate-slide">
        <div className="flex items-center gap-2 px-5 pt-4">
          <Sparkles size={18} className="text-brand" />
          <h2 className="font-semibold text-lg flex-1">AI assistant</h2>
          <button className="icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="px-5">
          <Tabs value={tab} onChange={setTab} tabs={[{ id: "ask", label: "Ask the board" }, { id: "generate", label: "Generate items" }, { id: "fill", label: "Fill a column" }]} />
        </div>
        <div className="flex-1 min-h-0 flex flex-col">
          {tab === "ask" && <Ask />}
          {tab === "generate" && <Generate />}
          {tab === "fill" && <Fill />}
        </div>
      </aside>
    </>
  );
}

function Ask() {
  const { bundle } = useBoardCtx();
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ behavior: "smooth" }), [msgs, busy]);
  const ask = async (question: string) => {
    if (!question.trim() || busy) return;
    const history = msgs.slice(-8);
    setMsgs((m) => [...m, { role: "user", content: question }]);
    setQ("");
    setBusy(true);
    try {
      const r = await api.post<{ answer: string }>("/ai/ask", { question, boardId: bundle.board.id, history });
      setMsgs((m) => [...m, { role: "assistant", content: r.answer }]);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
        {msgs.length === 0 && (
          <div className="text-sm text-fg-2">
            <p className="mb-3">Ask anything about <b>{bundle.board.name}</b>. Answers use the board's live data.</p>
            <div className="flex flex-col gap-2">
              {SUGGESTIONS.map((s) => <button key={s} className="text-left card px-3 py-2 hover:border-primary text-sm" onClick={() => ask(s)}>{s}</button>)}
            </div>
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={cn("rounded-xl px-3 py-2 text-sm max-w-[90%]", m.role === "user" ? "bg-primary text-white ml-auto" : "bg-surface-2")}>
            {m.role === "user" ? m.content : <Markdown text={m.content} />}
          </div>
        ))}
        {busy && <div className="bg-surface-2 rounded-xl px-3 py-2 w-fit"><Spinner size={16} /></div>}
        <div ref={end} />
      </div>
      <div className="p-4 border-t border-line-soft flex gap-2">
        <input className="input flex-1" placeholder="Ask about this board…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ask(q)} />
        <button className="btn-primary" disabled={!q.trim() || busy} onClick={() => ask(q)}><Send size={15} /></button>
      </div>
    </>
  );
}

function Generate() {
  const { bundle, derived, actions } = useBoardCtx();
  const [prompt, setPrompt] = useState("");
  const [groupId, setGroupId] = useState(derived.groups[0]?.id ?? "");
  const [count, setCount] = useState(8);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ created: number }>("/ai/generate-items", { boardId: bundle.board.id, groupId, prompt, count });
      toast(`Created ${r.created} ${bundle.board.item_noun}s`, { icon: "✨" });
      setPrompt("");
      actions.reload();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="p-5 space-y-3 overflow-y-auto">
      <p className="text-sm text-fg-2 flex items-start gap-2"><ListPlus size={16} className="mt-0.5 shrink-0" /> Describe what you need. AI drafts {bundle.board.item_noun}s and fills in matching columns (status, dates, numbers, tags).</p>
      <textarea className="input" rows={5} placeholder={`e.g. Launch plan for our new mobile app, with QA, marketing and app-store tasks`} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      <div className="grid grid-cols-2 gap-3">
        <label className="block"><span className="label">Into group</span>
          <select className="input" value={groupId} onChange={(e) => setGroupId(e.target.value)}>{derived.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
        </label>
        <label className="block"><span className="label">How many</span>
          <input type="number" min={1} max={30} className="input" value={count} onChange={(e) => setCount(Math.max(1, Math.min(30, Number(e.target.value) || 1)))} />
        </label>
      </div>
      <button className="btn-primary w-full" disabled={prompt.trim().length < 3 || busy} onClick={run}>{busy ? <><Spinner size={15} className="text-white" /> Generating…</> : <><Sparkles size={15} /> Generate</>}</button>
    </div>
  );
}

function Fill() {
  const { bundle, derived } = useBoardCtx();
  const cols = derived.columns.filter((c) => ["status", "dropdown", "tags", "text", "long_text", "numbers", "rating", "date"].includes(c.type));
  const [columnId, setColumnId] = useState(cols[0]?.id ?? "");
  const [prompt, setPrompt] = useState("");
  const [onlyEmpty, setOnlyEmpty] = useState(true);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    const targets = derived.topItems.filter((i) => !onlyEmpty || i.vals[columnId] === undefined || i.vals[columnId] === null).slice(0, 50);
    if (!targets.length) return toast("Nothing to fill: every item already has a value");
    setBusy(true);
    try {
      const r = await api.post<{ filled: number }>("/ai/fill-column", { boardId: bundle.board.id, columnId, itemIds: targets.map((i) => i.id), prompt });
      toast(`AI filled ${r.filled} item(s)`, { icon: "✨" });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="p-5 space-y-3 overflow-y-auto">
      <p className="text-sm text-fg-2 flex items-start gap-2"><Columns3 size={16} className="mt-0.5 shrink-0" /> Let AI read each item (name, values, notes) and write a value into a column: classify, extract, estimate or summarise. Up to 50 items per run.</p>
      <label className="block"><span className="label">Column</span>
        <select className="input" value={columnId} onChange={(e) => setColumnId(e.target.value)}>{cols.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select>
      </label>
      <label className="block"><span className="label">Instruction</span>
        <textarea className="input" rows={4} placeholder="e.g. Rate the effort from 1–5 based on the description" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      </label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={onlyEmpty} onChange={(e) => setOnlyEmpty(e.target.checked)} /> Only items where this column is empty</label>
      <button className="btn-primary w-full" disabled={!columnId || prompt.trim().length < 3 || busy} onClick={run}>{busy ? <><Spinner size={15} className="text-white" /> Working…</> : <><Sparkles size={15} /> Run</>}</button>
    </div>
  );
}
