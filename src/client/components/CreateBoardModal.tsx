import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { Sparkles, Lock, Globe, Share2, Import } from "lucide-react";
import { ImportBoard } from "./ImportBoard";
import { Modal, Spinner } from "./ui";
import { api } from "../lib/api";
import { useApp } from "../lib/app";
import { toastError } from "../lib/toast";
import { cn } from "../lib/util";

interface Tpl { id: string; name: string; icon: string; category: string; summary: string; columns: string[] }

export function CreateBoardModal({ open, onClose, folderId, ai }: { open: boolean; onClose: () => void; folderId: string | null; ai?: boolean }) {
  const { workspace, refreshTree } = useApp();
  const nav = useNavigate();
  const [tab, setTab] = useState<"templates" | "ai" | "import">("templates");
  const [templates, setTemplates] = useState<Tpl[]>([]);
  const [selected, setSelected] = useState("blank");
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"public" | "private" | "shareable">("public");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTab(ai ? "ai" : "templates");
    setName("");
    setPrompt("");
    if (!templates.length) api.get<Tpl[]>("/boards/templates").then(setTemplates).catch(() => undefined);
  }, [open, ai]); // eslint-disable-line react-hooks/exhaustive-deps

  const create = async () => {
    if (!workspace) return;
    setBusy(true);
    try {
      const r =
        tab === "ai"
          ? await api.post<{ id: string }>("/ai/build-board", { workspaceId: workspace.id, prompt, folderId })
          : await api.post<{ id: string }>("/boards", { workspaceId: workspace.id, template: selected, name: name.trim() || undefined, folderId, kind });
      await refreshTree();
      onClose();
      nav(`/boards/${r.id}`);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const close = () => { if (!importing) onClose(); };
  return (
    <Modal open={open} onClose={close} title="Create a board" width={760}>
      <div className={cn("flex gap-2 mb-4", importing && "pointer-events-none opacity-50")}>
        <button className={cn("btn-sm btn", tab === "templates" ? "bg-selected text-fg" : "btn-ghost")} onClick={() => setTab("templates")}>Templates</button>
        <button className={cn("btn-sm btn", tab === "ai" ? "bg-selected text-fg" : "btn-ghost")} onClick={() => setTab("ai")}><Sparkles size={14} className="text-brand" /> Build with AI</button>
        <button className={cn("btn-sm btn", tab === "import" ? "bg-selected text-fg" : "btn-ghost")} onClick={() => setTab("import")}><Import size={14} /> Import</button>
      </div>
      {tab === "import" ? <ImportBoard folderId={folderId} onClose={onClose} onBusy={setImporting} /> : <>
      {tab === "templates" ? (
        <>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-2.5 mb-4">
            {templates.map((t) => (
              <button key={t.id} onClick={() => { setSelected(t.id); if (!name) setName(""); }} className={cn("text-left p-3 rounded-lg border transition-colors", selected === t.id ? "border-primary bg-primary-soft/40" : "border-line-soft hover:border-line hover:bg-surface-2")}>
                <div className="text-2xl">{t.icon}</div>
                <div className="font-semibold mt-1">{t.name}</div>
                <div className="text-[11px] text-fg-3 uppercase tracking-wide">{t.category}</div>
                <div className="text-xs text-fg-2 mt-1 line-clamp-2">{t.summary}</div>
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="label">Board name<input className="input mt-1" placeholder={templates.find((t) => t.id === selected)?.name} value={name} onChange={(e) => setName(e.target.value)} /></label>
            <div>
              <span className="label">Privacy</span>
              <div className="flex gap-1 mt-1">
                {([["public", Globe, "Main"], ["private", Lock, "Private"], ["shareable", Share2, "Shareable"]] as const).map(([k, I, l]) => (
                  <button key={k} onClick={() => setKind(k)} className={cn("btn-sm btn flex-1 border", kind === k ? "border-primary bg-primary-soft/40" : "border-line")}><I size={13} /> {l}</button>
                ))}
              </div>
            </div>
          </div>
        </>
      ) : (
        <div>
          <p className="text-fg-2 text-sm mb-2">Describe what you want to manage — Workers AI designs the groups, columns, sample items and views for you.</p>
          <textarea autoFocus rows={4} className="input" placeholder="e.g. Track our podcast production: guests, recording dates, editing status, publish date and sponsor revenue" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          <div className="flex flex-wrap gap-1.5 mt-2">
            {["Customer onboarding checklist", "Wedding planning", "Product roadmap with quarters", "Office IT asset inventory", "Content marketing pipeline"].map((s) => (
              <button key={s} className="chip bg-surface-3 hover:bg-hover" onClick={() => setPrompt(s)}>{s}</button>
            ))}
          </div>
        </div>
      )}
      <div className="flex justify-end gap-2 mt-5">
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" disabled={busy || (tab === "ai" && prompt.trim().length < 3)} onClick={create}>
          {busy ? <Spinner size={14} className="text-white" /> : tab === "ai" ? <Sparkles size={14} /> : null}
          {tab === "ai" ? (busy ? "Designing…" : "Generate board") : "Create board"}
        </button>
      </div>
      </>}
    </Modal>
  );
}
