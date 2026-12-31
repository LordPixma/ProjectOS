import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { Bell, Briefcase, FileText, Home, LayoutDashboard, Plus, Search, Sparkles, Target, Settings, Moon, Timer } from "lucide-react";
import { api } from "../lib/api";
import { useApp } from "../lib/app";
import { cn } from "../lib/util";
import { Spinner } from "./ui";

interface Result {
  id: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  run: () => void;
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { tree, workspace, me, refreshMe, guest } = useApp();
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [semantic, setSemantic] = useState(false);
  const [remote, setRemote] = useState<{ items: { id: string; name: string; board_id: string; board_name: string; snippet?: string }[]; docs: { id: string; title: string }[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQ("");
      setRemote(null);
      setIdx(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  useEffect(() => {
    if (!open || q.trim().length < 2) {
      setRemote(null);
      return;
    }
    setLoading(true);
    const t = setTimeout(() => {
      api
        .get<{ items: { id: string; name: string; board_id: string; board_name: string; snippet?: string }[]; docs: { id: string; title: string }[] }>(`/search?q=${encodeURIComponent(q)}&mode=${semantic ? "semantic" : "keyword"}${workspace ? `&workspace=${workspace.id}` : ""}`)
        .then(setRemote)
        .catch(() => setRemote(null))
        .finally(() => setLoading(false));
    }, semantic ? 400 : 200);
    return () => clearTimeout(t);
  }, [q, open, semantic, workspace]);

  const go = (path: string) => () => {
    onClose();
    nav(path);
  };

  const results = useMemo<Result[]>(() => {
    const s = q.trim().toLowerCase();
    const nav0: Result[] = [
      { id: "home", label: "Home", icon: <Home size={16} />, run: go("/") },
      { id: "mywork", label: "My work", icon: <Briefcase size={16} />, run: go("/my-work") },
      { id: "inbox", label: "Inbox", icon: <Bell size={16} />, run: go("/inbox") },
      ...(guest ? [] : [
      { id: "time", label: "Timesheets", icon: <Timer size={16} />, run: go("/time") },
      { id: "goals", label: "Goals", icon: <Target size={16} />, run: go("/goals") },
      { id: "settings", label: "Workspace settings", icon: <Settings size={16} />, run: go("/workspace") },
      { id: "newboard", label: "Create board…", icon: <Plus size={16} />, run: () => { onClose(); window.dispatchEvent(new CustomEvent("dw:create-board")); } },
      { id: "aiboard", label: "Build a board with AI…", icon: <Sparkles size={16} className="text-brand" />, run: () => { onClose(); window.dispatchEvent(new CustomEvent("dw:create-board", { detail: { ai: true } })); } },
      ]),
      { id: "theme", label: "Toggle dark mode", icon: <Moon size={16} />, run: async () => { onClose(); const dark = document.documentElement.classList.contains("dark"); await api.patch("/auth/me", { settings: { theme: dark ? "light" : "dark" } }); refreshMe(); } },
    ];
    const local: Result[] = [
      ...(tree?.boards ?? []).map((b) => ({ id: "b" + b.id, label: b.name, hint: "Board", icon: <span className="w-4 text-center">{b.icon ?? "📋"}</span>, run: go(`/boards/${b.id}`) })),
      ...(tree?.docs ?? []).map((d) => ({ id: "d" + d.id, label: d.title, hint: "Doc", icon: <FileText size={16} />, run: go(`/docs/${d.id}`) })),
      ...(tree?.dashboards ?? []).map((d) => ({ id: "x" + d.id, label: d.name, hint: "Dashboard", icon: <LayoutDashboard size={16} />, run: go(`/dashboards/${d.id}`) })),
    ];
    const match = (r: Result) => !s || r.label.toLowerCase().includes(s);
    const items: Result[] = (remote?.items ?? []).map((i) => ({ id: "i" + i.id, label: i.name, hint: i.board_name + (i.snippet ? ` · “${i.snippet.slice(0, 50)}”` : ""), icon: <span className="w-2 h-2 rounded-full bg-primary mx-1" />, run: go(`/boards/${i.board_id}?item=${i.id}`) }));
    const docs: Result[] = (remote?.docs ?? []).filter((d) => !local.some((l) => l.id === "d" + d.id)).map((d) => ({ id: "d" + d.id, label: d.title, hint: "Doc", icon: <FileText size={16} />, run: go(`/docs/${d.id}`) }));
    return [...local.filter(match).slice(0, 8), ...items, ...docs, ...nav0.filter(match)];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, tree, remote, me, guest]);

  useEffect(() => setIdx(0), [q]);

  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 bg-black/40 flex items-start justify-center pt-[12vh] px-4" onMouseDown={onClose}>
      <div className="card shadow-pop w-full max-w-[620px] animate-pop overflow-hidden" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 px-4 border-b border-line-soft">
          <Search size={18} className="text-fg-3" />
          <input
            ref={inputRef}
            className="flex-1 h-14 bg-transparent outline-none text-[15px]"
            placeholder="Search boards, items, docs… or type a command"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(results.length - 1, i + 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
              if (e.key === "Enter") results[idx]?.run();
              if (e.key === "Escape") onClose();
            }}
          />
          {loading && <Spinner size={16} />}
          <button className={cn("chip border", semantic ? "border-brand text-brand bg-brand/10" : "border-line text-fg-2")} onClick={() => setSemantic((x) => !x)} title="Semantic search with Workers AI + Vectorize">
            <Sparkles size={12} /> AI
          </button>
        </div>
        <div className="max-h-[420px] overflow-y-auto py-1.5">
          {results.map((r, i) => (
            <button key={r.id} onMouseEnter={() => setIdx(i)} onClick={r.run} className={cn("w-full flex items-center gap-3 px-4 py-2 text-left", i === idx && "bg-hover")}>
              <span className="text-fg-2 shrink-0 flex">{r.icon}</span>
              <span className="truncate">{r.label}</span>
              {r.hint && <span className="ml-auto text-xs text-fg-3 truncate max-w-[45%]">{r.hint}</span>}
            </button>
          ))}
          {!results.length && <div className="px-4 py-6 text-center text-fg-3">No results</div>}
        </div>
        <div className="px-4 py-2 border-t border-line-soft text-[11px] text-fg-3 flex gap-3">
          <span><span className="kbd">↑↓</span> navigate</span>
          <span><span className="kbd">↵</span> open</span>
          <span><span className="kbd">esc</span> close</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
