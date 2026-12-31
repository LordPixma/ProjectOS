// Workspace doc editor: markdown with toolbar, Edit/Split/Preview, debounced autosave,
// realtime presence + conflict banner via the doc's Durable Object room, and AI writing assist.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router";
import {
  Bold, Check, CheckSquare, Cloud, CloudOff, Code, Columns2, Copy, Eye, Heading2, Italic, Link2, List, ListOrdered, Loader2, Minus, MoreHorizontal, PenLine, Quote, RefreshCw, Sparkles, Star, Trash2,
} from "lucide-react";
import type { Doc } from "../../shared/types";
import { useApp } from "../lib/app";
import { api } from "../lib/api";
import { useRoom } from "../lib/realtime";
import { submit, useOnSent } from "../lib/offline";
import { useOnResume } from "../lib/pwa";
import { toast, toastError } from "../lib/toast";
import { cn, timeAgo } from "../lib/util";
import { mdToText } from "../lib/markdown";
import { AvatarStack, Dropdown, EmojiGrid, EmptyState, Markdown, MenuDivider, MenuItem, MenuLabel, Modal, PageLoader, confirmDialog } from "../components/ui";

type DocResponse = Doc & { waiting?: boolean; editor?: { id: string; name: string; color: string } | null };
type Mode = "edit" | "split" | "preview";
type SaveState = "saved" | "dirty" | "saving" | "error" | "device";
type Pending = { title?: string; content?: string; icon?: string };

const MODE_KEY = "dw:doc-mode";

// ---- text helpers -------------------------------------------------------------

interface Sel {
  text: string;
  start: number;
  end: number;
}

function wrap(s: Sel, before: string, after: string, placeholder: string): Sel {
  const inner = s.text.slice(s.start, s.end);
  // toggle off when already wrapped
  if (inner && s.text.slice(s.start - before.length, s.start) === before && s.text.slice(s.end, s.end + after.length) === after) {
    const text = s.text.slice(0, s.start - before.length) + inner + s.text.slice(s.end + after.length);
    return { text, start: s.start - before.length, end: s.end - before.length };
  }
  const body = inner || placeholder;
  const text = s.text.slice(0, s.start) + before + body + after + s.text.slice(s.end);
  return { text, start: s.start + before.length, end: s.start + before.length + body.length };
}

const ANY_PREFIX = /^\s*([-*]\s+\[[ xX]\]\s+|[-*]\s+|\d+\.\s+|>\s?|#{1,3}\s+)/;

function prefixLines(s: Sel, prefix: string | ((i: number) => string), match: RegExp): Sel {
  const ls = s.text.lastIndexOf("\n", s.start - 1) + 1;
  let le = s.text.indexOf("\n", s.end);
  if (le === -1) le = s.text.length;
  const lines = s.text.slice(ls, le).split("\n");
  const all = lines.every((l) => match.test(l) || !l.trim());
  const next = lines.map((l, i) => (all ? l.replace(match, "") : l.trim() || lines.length === 1 ? (typeof prefix === "function" ? prefix(i) : prefix) + l.replace(ANY_PREFIX, "") : l)).join("\n");
  const text = s.text.slice(0, ls) + next + s.text.slice(le);
  return { text, start: ls, end: ls + next.length };
}

function insertBlock(s: Sel, block: string): Sel {
  const before = s.text.slice(0, s.start);
  const pre = before && !before.endsWith("\n\n") ? (before.endsWith("\n") ? "\n" : "\n\n") : "";
  const text = before + pre + block + "\n" + s.text.slice(s.end);
  const pos = before.length + pre.length + block.length + 1;
  return { text, start: pos, end: pos };
}

const LANGS = ["Spanish", "French", "German", "Portuguese", "Italian", "Dutch", "Japanese", "Chinese (Simplified)", "Korean", "Arabic", "Hindi", "Polish"];

const AI_ACTIONS: { id: string; label: string; icon: string; instruction: string; insert?: boolean }[] = [
  { id: "improve", label: "Improve writing", icon: "✨", instruction: "Improve the writing: clearer, concise, friendly and professional. Keep the meaning and the markdown formatting." },
  { id: "grammar", label: "Fix spelling & grammar", icon: "✅", instruction: "Fix spelling, grammar and punctuation only. Do not change the meaning, tone or markdown formatting." },
  { id: "shorter", label: "Make shorter", icon: "✂️", instruction: "Make this shorter — about half the length — keeping the key points and markdown formatting." },
  { id: "longer", label: "Make longer", icon: "📏", instruction: "Expand this with more detail and examples, keeping the same tone and markdown formatting." },
  { id: "summarize", label: "Summarize", icon: "📝", instruction: "Summarize this as a short markdown bullet list of the key points.", insert: true },
  { id: "actions", label: "Extract action items", icon: "☑️", instruction: "Extract the action items as a markdown checklist (- [ ] task). If there are none, say so briefly.", insert: true },
  { id: "continue", label: "Continue writing", icon: "➡️", instruction: "Continue writing from where this text ends: one or two more paragraphs in the same style and language. Return only the new text.", insert: true },
];

// ---- page -----------------------------------------------------------------------

export default function DocPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { me, workspace, refreshTree, isFavorite, toggleFavorite, userById } = useApp();
  const readOnly = workspace?.role === "viewer";

  const [doc, setDoc] = useState<DocResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [icon, setIcon] = useState("📄");
  const [editedBy, setEditedBy] = useState<{ id: string; name: string } | null>(null);
  const [editedAt, setEditedAt] = useState(0);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [remote, setRemote] = useState<{ title: string; content: string; by: string; updated_at: number } | null>(null);
  const [mode, setModeState] = useState<Mode>(() => (localStorage.getItem(MODE_KEY) as Mode) || "edit");
  const [typers, setTypers] = useState<Record<string, { name: string; at: number }>>({});
  const [aiBusy, setAiBusy] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState<{ label: string; text: string; sel: { start: number; end: number; whole: boolean }; insert: boolean } | null>(null);
  const [, tick] = useState(0);

  const pending = useRef<Pending>({});
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inflight = useRef(false);
  const ownSaves = useRef(new Set<number>());
  const baseUpdatedAt = useRef(0);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const lastTyping = useRef(0);
  const docId = useRef(id);
  docId.current = id;
  const titleNow = useRef("");
  titleNow.current = title;
  const pendingFor = useRef<string | undefined>(id);

  const setMode = (m: Mode) => {
    setModeState(m);
    localStorage.setItem(MODE_KEY, m);
  };

  // ---- load ----
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setDoc(null);
    setError(null);
    setRemote(null);
    pending.current = {};
    setSaveState("saved");
    api
      .get<DocResponse>(`/docs/${id}`)
      .then((d) => {
        if (cancelled) return;
        setDoc(d);
        setTitle(d.title);
        setContent(d.content ?? "");
        setIcon(d.icon || "📄");
        setEditedBy(d.editor ? { id: d.editor.id, name: d.editor.name } : null);
        setEditedAt(d.updated_at);
        baseUpdatedAt.current = d.updated_at;
        if (d.waiting) setSaveState("device");
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [id]);

  useEffect(() => {
    if (doc) document.title = `${title || "Untitled doc"} · ProjectOS`;
  }, [doc, title]);

  // refresh "x min ago"
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  // ---- save ----
  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    const targetId = pendingFor.current;
    if (!targetId || inflight.current) return;
    const body = pending.current;
    if (!Object.keys(body).length) return;
    pending.current = {};
    inflight.current = true;
    setSaveState("saving");
    try {
      const r = await submit<{ ok: boolean; updated_at: number }>({ kind: "doc", method: "PATCH", path: `/docs/${targetId}`, body, guard: { baseUpdatedAt: baseUpdatedAt.current }, key: `doc:${targetId}`, target: targetId, name: titleNow.current });
      if (!r) {
        // waits on this device until there's a connection
        inflight.current = false;
        if (targetId === docId.current) setSaveState(Object.keys(pending.current).length ? "dirty" : "device");
        if (Object.keys(pending.current).length) timer.current = setTimeout(() => void flush(), 400);
        return;
      }
      ownSaves.current.add(r.updated_at);
      if (targetId !== docId.current) {
        inflight.current = false;
        return;
      }
      baseUpdatedAt.current = r.updated_at;
      setEditedAt(r.updated_at);
      if (me) setEditedBy({ id: me.id, name: me.name });
      if (body.title !== undefined || body.icon !== undefined) refreshTree().catch(() => undefined);
      inflight.current = false;
      if (Object.keys(pending.current).length) {
        setSaveState("dirty");
        timer.current = setTimeout(() => void flush(), 400);
      } else setSaveState("saved");
    } catch (e) {
      inflight.current = false;
      pending.current = { ...body, ...pending.current };
      setSaveState("error");
      toastError(e);
    }
  }, [me, refreshTree]);

  const queue = useCallback(
    (p: Pending, delay = 800) => {
      if (readOnly) return;
      pendingFor.current = docId.current;
      pending.current = { ...pending.current, ...p };
      setSaveState("dirty");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), delay);
    },
    [flush, readOnly],
  );

  // flush when leaving the page / switching docs
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (Object.keys(pending.current).length || inflight.current) {
        void flush();
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", before);
    return () => {
      window.removeEventListener("beforeunload", before);
      void flush();
    };
  }, [id, flush]);

  const hasLocalEdits = () => Object.keys(pending.current).length > 0 || inflight.current;

  // ---- realtime ----
  const receive = (ev: { id: string; title: string; content: string; by: string; updated_at: number }) => {
    if (ev.id !== docId.current) return;
    if (ownSaves.current.has(ev.updated_at) || ev.updated_at <= baseUpdatedAt.current) return;
    if (hasLocalEdits()) setRemote({ title: ev.title, content: ev.content, by: ev.by, updated_at: ev.updated_at });
    else applyRemote(ev);
  };
  // What waited on this device has arrived.
  useOnSent(({ op, result }) => {
    if (op.kind !== "doc" || op.target !== docId.current) return;
    const { updated_at } = result as { updated_at: number };
    ownSaves.current.add(updated_at);
    baseUpdatedAt.current = updated_at;
    setEditedAt(updated_at);
    if (!hasLocalEdits()) setSaveState("saved");
  });
  // Someone may have edited it while this device was asleep or offline.
  useOnResume(() => {
    if (id && doc) api.get<DocResponse>(`/docs/${id}`).then((d) => receive({ id, title: d.title, content: d.content ?? "", by: d.editor?.id ?? "", updated_at: d.updated_at })).catch(() => undefined);
  });
  const room = useRoom(id ? `doc/${id}` : null, (raw) => {
    const e = raw as unknown as { t: string; [k: string]: unknown };
    if (e.t === "doc.update") {
      receive(e as unknown as Parameters<typeof receive>[0]);
    } else if (e.t === "typing") {
      const uid = String(e.userId ?? "");
      if (!uid || uid === me?.id) return;
      setTypers((t) => ({ ...t, [uid]: { name: String(e.name ?? "Someone"), at: Date.now() } }));
    }
  });

  // expire typing indicators
  useEffect(() => {
    if (!Object.keys(typers).length) return;
    const t = setTimeout(() => setTypers((cur) => Object.fromEntries(Object.entries(cur).filter(([, v]) => Date.now() - v.at < 3500))), 1200);
    return () => clearTimeout(t);
  }, [typers]);

  const applyRemote = (ev: { title: string; content: string; by: string; updated_at: number }) => {
    clearTimeout(timer.current);
    pending.current = {};
    setTitle(ev.title);
    setContent(ev.content);
    baseUpdatedAt.current = ev.updated_at;
    setEditedAt(ev.updated_at);
    const u = userById(ev.by);
    setEditedBy({ id: ev.by, name: u?.name ?? "Someone" });
    setRemote(null);
    setSaveState("saved");
    setTypers((t) => {
      const n = { ...t };
      delete n[ev.by];
      return n;
    });
  };

  const presence = useMemo(() => {
    const seen = new Map<string, { id: string; name: string; color: string; avatar_key?: string | null }>();
    for (const p of room.presence) {
      if (!seen.has(p.userId)) seen.set(p.userId, { id: p.userId, name: p.name, color: p.color, avatar_key: userById(p.userId)?.avatar_key });
    }
    return [...seen.values()];
  }, [room.presence, userById]);

  // ---- editing ----
  const onContent = (text: string) => {
    setContent(text);
    queue({ content: text });
    if (Date.now() - lastTyping.current > 1500) {
      lastTyping.current = Date.now();
      room.send({ t: "typing" });
    }
  };

  const applySel = (fn: (s: Sel) => Sel) => {
    const ta = taRef.current;
    if (!ta || readOnly) return;
    const r = fn({ text: content, start: ta.selectionStart, end: ta.selectionEnd });
    onContent(r.text);
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(r.start, r.end);
    });
  };

  const tools: { icon: ReactNode; label: string; key?: string; run: () => void }[] = [
    { icon: <Bold size={15} />, label: "Bold", key: "B", run: () => applySel((s) => wrap(s, "**", "**", "bold text")) },
    { icon: <Italic size={15} />, label: "Italic", key: "I", run: () => applySel((s) => wrap(s, "*", "*", "italic text")) },
    { icon: <Heading2 size={15} />, label: "Heading", run: () => applySel((s) => prefixLines(s, "## ", /^#{1,3}\s+/)) },
    { icon: <List size={15} />, label: "Bulleted list", run: () => applySel((s) => prefixLines(s, "- ", /^\s*[-*]\s+(?!\[)/)) },
    { icon: <ListOrdered size={15} />, label: "Numbered list", run: () => applySel((s) => prefixLines(s, (i) => `${i + 1}. `, /^\s*\d+\.\s+/)) },
    { icon: <CheckSquare size={15} />, label: "Checklist", run: () => applySel((s) => prefixLines(s, "- [ ] ", /^\s*[-*]\s+\[[ xX]\]\s+/)) },
    { icon: <Quote size={15} />, label: "Quote", run: () => applySel((s) => prefixLines(s, "> ", /^>\s?/)) },
    {
      icon: <Code size={15} />,
      label: "Code",
      run: () => applySel((s) => (s.text.slice(s.start, s.end).includes("\n") ? wrap(s, "```\n", "\n```", "code") : wrap(s, "`", "`", "code"))),
    },
    { icon: <Link2 size={15} />, label: "Link", key: "K", run: () => applySel((s) => { const r = wrap(s, "[", "](https://)", "link text"); return { ...r, start: r.end + 2, end: r.end + 10 }; }) },
    { icon: <Minus size={15} />, label: "Divider", run: () => applySel((s) => insertBlock(s, "---")) },
  ];

  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.shiftKey && !e.altKey) {
      const t = tools.find((x) => x.key && x.key.toLowerCase() === e.key.toLowerCase());
      if (t) {
        e.preventDefault();
        t.run();
        return;
      }
      if (e.key.toLowerCase() === "s") {
        e.preventDefault();
        void flush();
        return;
      }
    }
    if (e.key === "Tab" && !mod) {
      e.preventDefault();
      applySel((s) => (e.shiftKey ? s : { text: s.text.slice(0, s.start) + "  " + s.text.slice(s.end), start: s.start + 2, end: s.start + 2 }));
      return;
    }
    // continue lists on Enter
    if (e.key === "Enter" && !e.shiftKey && !mod) {
      const ta = e.currentTarget;
      if (ta.selectionStart !== ta.selectionEnd) return;
      const pos = ta.selectionStart;
      const ls = content.lastIndexOf("\n", pos - 1) + 1;
      const line = content.slice(ls, pos);
      const m = line.match(/^(\s*)([-*] \[[ xX]\] |[-*] |(\d+)\. |> )/);
      if (!m) return;
      e.preventDefault();
      if (line.trim() === m[2].trim()) {
        // empty item → end the list
        applySel(() => ({ text: content.slice(0, ls) + content.slice(pos), start: ls, end: ls }));
        return;
      }
      const next = m[3] ? `${m[1]}${Number(m[3]) + 1}. ` : `${m[1]}${m[2].replace(/\[[xX]\]/, "[ ]")}`;
      applySel((s) => ({ text: s.text.slice(0, pos) + "\n" + next + s.text.slice(pos), start: pos + 1 + next.length, end: pos + 1 + next.length }));
    }
  };

  // auto-grow textarea
  useLayoutEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.max(ta.scrollHeight, 420)}px`;
  }, [content, mode, doc]);

  // ---- AI ----
  const runAI = async (label: string, instruction: string, insert: boolean) => {
    const ta = taRef.current;
    let start = ta && mode !== "preview" ? ta.selectionStart : 0;
    let end = ta && mode !== "preview" ? ta.selectionEnd : 0;
    const whole = start === end;
    if (whole) {
      start = 0;
      end = content.length;
    }
    const text = content.slice(start, end);
    if (!text.trim()) {
      toast("Write something first, or select some text", { icon: "✍️" });
      return;
    }
    setAiBusy(label);
    try {
      const r = await api.post<{ text: string }>("/ai/write", { text: text.slice(0, 20000), instruction });
      setSuggestion({ label, text: r.text, sel: { start, end, whole }, insert });
    } catch (e) {
      toastError(e);
    } finally {
      setAiBusy(null);
    }
  };

  const acceptSuggestion = (how: "replace" | "insert") => {
    if (!suggestion) return;
    const { start, end } = suggestion.sel;
    const add = suggestion.text.trim();
    let text: string;
    let caret: number;
    if (how === "replace") {
      text = content.slice(0, start) + add + content.slice(end);
      caret = start + add.length;
    } else {
      const before = content.slice(0, end);
      const sep = before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
      text = before + sep + add + content.slice(end);
      caret = end + sep.length + add.length;
    }
    onContent(text);
    setSuggestion(null);
    if (mode === "preview") setMode("split");
    requestAnimationFrame(() => {
      taRef.current?.focus();
      taRef.current?.setSelectionRange(caret, caret);
    });
  };

  // ---- other actions ----
  const del = async () => {
    if (!id) return;
    if (!(await confirmDialog(`Delete “${title || "Untitled doc"}”? This can't be undone.`, { danger: true, ok: "Delete doc" }))) return;
    clearTimeout(timer.current);
    pending.current = {};
    try {
      await api.del(`/docs/${id}`);
      toast("Doc deleted", { icon: "🗑️" });
      await refreshTree().catch(() => undefined);
      nav("/");
    } catch (e) {
      toastError(e);
    }
  };

  const copyMarkdown = async () => {
    await navigator.clipboard.writeText(`# ${title}\n\n${content}`).catch(() => undefined);
    toast("Copied as markdown", { icon: "📋" });
  };

  if (error) return <EmptyState icon="📄" title="Doc not found">{error}</EmptyState>;
  if (!doc || !id) return <PageLoader />;

  const fav = isFavorite("doc", id);
  const words = mdToText(content).split(/\s+/).filter(Boolean).length;
  const typing = Object.values(typers).filter((t) => Date.now() - t.at < 3500);
  const others = presence.filter((p) => p.id !== me?.id);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-surface">
      {/* top bar */}
      <div className="sticky top-0 z-20 bg-surface/95 backdrop-blur border-b border-line-soft">
        <div className="flex items-center gap-2 px-6 h-12">
          <span className="text-sm text-fg-2 truncate flex items-center gap-1.5 min-w-0">
            <span>{icon}</span>
            <span className="truncate">{title || "Untitled doc"}</span>
          </span>
          <SaveIndicator state={saveState} onRetry={() => void flush()} readOnly={readOnly} />
          <div className="flex-1" />
          {typing.length > 0 && (
            <span className="text-xs text-fg-2 flex items-center gap-1.5">
              <span className="flex gap-0.5">
                {[0, 1, 2].map((i) => (
                  <span key={i} className="w-1 h-1 rounded-full bg-fg-3 animate-bounce" style={{ animationDelay: `${i * 120}ms` }} />
                ))}
              </span>
              {typing.map((t) => t.name.split(" ")[0]).join(", ")} {typing.length === 1 ? "is" : "are"} typing
            </span>
          )}
          {presence.length > 0 && (
            <span title={`${presence.map((p) => p.name).join(", ")} ${presence.length === 1 ? "is" : "are"} here`} className="flex items-center gap-1.5">
              <AvatarStack users={presence} max={4} size={26} />
              {others.length > 0 && <span className="w-2 h-2 rounded-full bg-success" />}
            </span>
          )}
          <button className={cn("icon-btn", fav && "text-[#ffcb00]")} onClick={() => toggleFavorite("doc", id).catch(toastError)} title={fav ? "Remove from favorites" : "Add to favorites"}>
            <Star size={17} className={cn(fav && "fill-current")} />
          </button>
          <Dropdown
            placement="bottom-end"
            trigger={({ toggle, ref }) => (
              <button ref={ref} className="icon-btn" onClick={toggle} aria-label="More">
                <MoreHorizontal size={18} />
              </button>
            )}
          >
            {(close) => (
              <div className="menu">
                <MenuItem icon={<Copy size={14} />} onClick={() => { close(); void copyMarkdown(); }}>Copy as markdown</MenuItem>
                <MenuItem icon={<Link2 size={14} />} onClick={() => { close(); void navigator.clipboard.writeText(location.href).then(() => toast("Link copied", { icon: "🔗" })); }}>Copy link</MenuItem>
                {!readOnly && (
                  <>
                    <MenuDivider />
                    <MenuItem danger icon={<Trash2 size={14} />} onClick={() => { close(); void del(); }}>Delete doc</MenuItem>
                  </>
                )}
              </div>
            )}
          </Dropdown>
        </div>
      </div>

      {remote && (
        <div className="max-w-[1100px] mx-auto px-6 mt-4">
          <div className="rounded-lg border border-warning/50 bg-warning/10 px-4 py-2.5 flex items-center gap-3 text-sm">
            <RefreshCw size={16} className="text-warning shrink-0" />
            <span className="flex-1">
              <b>Newer version available</b> — {userById(remote.by)?.name ?? "Someone"} edited this doc {timeAgo(remote.updated_at)}. Loading it will discard your unsaved changes.
            </span>
            <button className="btn-outline btn-sm" onClick={() => setRemote(null)}>Keep mine</button>
            <button className="btn-primary btn-sm" onClick={() => applyRemote(remote)}>Load it</button>
          </div>
        </div>
      )}

      <div className={cn("mx-auto px-6 pt-10 pb-24", mode === "split" ? "max-w-[1300px]" : "max-w-[860px]")}>
        {/* header */}
        <div className={cn(mode === "split" && "max-w-[860px]")}>
          <Dropdown
            width={300}
            trigger={({ toggle, ref }) => (
              <button ref={ref} disabled={readOnly} onClick={toggle} className="text-5xl leading-none rounded-lg p-1 -ml-1 hover:bg-hover disabled:hover:bg-transparent" title="Change icon">
                {icon}
              </button>
            )}
          >
            {(close) => (
              <div className="menu w-[300px]">
                <EmojiGrid
                  onPick={(e) => {
                    setIcon(e);
                    queue({ icon: e }, 0);
                    close();
                  }}
                />
              </div>
            )}
          </Dropdown>
          <textarea
            rows={1}
            disabled={readOnly}
            className="block w-full mt-3 bg-transparent outline-none resize-none text-[40px] font-bold leading-tight placeholder:text-fg-3 overflow-hidden"
            value={title}
            placeholder="Untitled doc"
            maxLength={300}
            onChange={(e) => {
              const v = e.target.value.replace(/\n/g, " ");
              setTitle(v);
              queue({ title: v || "Untitled doc" });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (mode === "preview") setMode("edit");
                requestAnimationFrame(() => taRef.current?.focus());
              }
            }}
            ref={(el) => {
              if (el) {
                el.style.height = "auto";
                el.style.height = `${el.scrollHeight}px`;
              }
            }}
          />
          <div className="flex items-center gap-2 text-xs text-fg-3 mt-2">
            {editedBy ? (
              <span>
                Last edited by <span className="text-fg-2 font-medium">{editedBy.id === me?.id ? "you" : editedBy.name}</span> · <span title={new Date(editedAt).toLocaleString()}>{timeAgo(editedAt)}{timeAgo(editedAt) === "just now" ? "" : " ago"}</span>
              </span>
            ) : (
              <span>Created {timeAgo(doc.created_at)}</span>
            )}
            <span>·</span>
            <span>
              {words} word{words === 1 ? "" : "s"} · {Math.max(1, Math.round(words / 220))} min read
            </span>
          </div>
        </div>

        {/* toolbar */}
        <div className="sticky top-12 z-10 mt-6 mb-4 -mx-2 px-2 py-1.5 bg-surface/95 backdrop-blur flex items-center gap-1 flex-wrap border-b border-line-soft">
          {!readOnly && mode !== "preview" && (
            <>
              {tools.map((t, i) => (
                <span key={t.label} className="contents">
                  {(i === 2 || i === 7) && <span className="w-px h-5 bg-line-soft mx-1" />}
                  <button type="button" className="icon-btn w-8 h-8" title={t.key ? `${t.label} (Ctrl/⌘+${t.key})` : t.label} onMouseDown={(e) => e.preventDefault()} onClick={t.run}>
                    {t.icon}
                  </button>
                </span>
              ))}
              <span className="w-px h-5 bg-line-soft mx-1" />
            </>
          )}
          {!readOnly && (
            <Dropdown
              width={260}
              trigger={({ toggle, ref }) => (
                <button ref={ref} type="button" onMouseDown={(e) => e.preventDefault()} onClick={toggle} disabled={!!aiBusy} className="btn-sm btn rounded-md text-brand hover:bg-brand/10 font-semibold">
                  {aiBusy ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />} {aiBusy ? `${aiBusy}…` : "AI assist"}
                </button>
              )}
            >
              {(close) => (
                <div className="menu w-[260px] max-h-[420px] overflow-y-auto">
                  <MenuLabel>{taRef.current && taRef.current.selectionStart !== taRef.current.selectionEnd && mode !== "preview" ? "Apply to selection" : "Apply to whole doc"}</MenuLabel>
                  {AI_ACTIONS.map((a) => (
                    <MenuItem key={a.id} icon={<span>{a.icon}</span>} onClick={() => { close(); void runAI(a.label, a.instruction, !!a.insert); }}>
                      {a.label}
                    </MenuItem>
                  ))}
                  <MenuDivider />
                  <MenuLabel>Translate to…</MenuLabel>
                  <div className="grid grid-cols-2 px-1">
                    {LANGS.map((l) => (
                      <button
                        key={l}
                        className="text-left text-sm px-2 py-1 rounded hover:bg-hover truncate"
                        onClick={() => {
                          close();
                          void runAI(`Translate to ${l}`, `Translate this into ${l}. Keep the markdown formatting. Return only the translation.`, false);
                        }}
                      >
                        {l}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </Dropdown>
          )}
          <div className="flex-1" />
          <div className="flex rounded-md border border-line overflow-hidden text-xs">
            {(
              [
                ["edit", <PenLine key="e" size={13} />, "Edit"],
                ["split", <Columns2 key="s" size={13} />, "Split"],
                ["preview", <Eye key="p" size={13} />, "Preview"],
              ] as const
            ).map(([m, ic, label]) => (
              <button key={m} className={cn("px-2.5 h-7 inline-flex items-center gap-1", mode === m ? "bg-primary text-white" : "hover:bg-hover text-fg-2")} onClick={() => setMode(m)}>
                {ic} {label}
              </button>
            ))}
          </div>
        </div>

        {/* editor */}
        <div className={cn(mode === "split" && "grid grid-cols-2 gap-8")}>
          {mode !== "preview" && (
            <textarea
              ref={taRef}
              disabled={readOnly}
              value={content}
              onChange={(e) => onContent(e.target.value)}
              onKeyDown={onKeyDown}
              spellCheck
              placeholder={"Start writing…\n\nMarkdown works: # Heading, **bold**, - lists, - [ ] checklists, > quotes, ``` code ```"}
              className={cn(
                "w-full bg-transparent outline-none resize-none text-[15px] leading-7 placeholder:text-fg-3 min-h-[420px] overflow-hidden",
                mode === "split" ? "font-mono text-[13.5px] border-r border-line-soft pr-6" : "",
              )}
            />
          )}
          {mode !== "edit" &&
            (content.trim() ? (
              <Markdown text={content} className="text-[15px] leading-7 min-w-0 break-words" />
            ) : (
              <div className="text-fg-3 text-sm italic">Nothing to preview yet.</div>
            ))}
        </div>
      </div>

      <Modal
        open={!!suggestion}
        onClose={() => setSuggestion(null)}
        width={680}
        title={
          <span className="flex items-center gap-2">
            <Sparkles size={18} className="text-brand" /> {suggestion?.label}
          </span>
        }
        footer={
          <>
            <button className="btn-ghost" onClick={() => setSuggestion(null)}>Discard</button>
            <button className="btn-outline" onClick={() => void navigator.clipboard.writeText(suggestion?.text ?? "").then(() => toast("Copied", { icon: "📋" }))}>
              <Copy size={14} /> Copy
            </button>
            {suggestion?.insert ? (
              <>
                {!suggestion.sel.whole && <button className="btn-outline" onClick={() => acceptSuggestion("replace")}>Replace selection</button>}
                <button className="btn-primary" onClick={() => acceptSuggestion("insert")}>
                  <Check size={14} /> Insert below
                </button>
              </>
            ) : (
              <>
                <button className="btn-outline" onClick={() => acceptSuggestion("insert")}>Insert below</button>
                <button className="btn-primary" onClick={() => acceptSuggestion("replace")}>
                  <Check size={14} /> {suggestion?.sel.whole ? "Replace doc" : "Replace selection"}
                </button>
              </>
            )}
          </>
        }
      >
        {suggestion && (
          <div className="rounded-lg border border-line-soft bg-surface-2 p-4 max-h-[50vh] overflow-y-auto">
            <Markdown text={suggestion.text} className="text-sm" />
          </div>
        )}
      </Modal>
    </div>
  );
}

function SaveIndicator({ state, onRetry, readOnly }: { state: SaveState; onRetry: () => void; readOnly: boolean }) {
  if (readOnly) return <span className="chip bg-surface-3 text-fg-2">View only</span>;
  if (state === "saving" || state === "dirty")
    return (
      <span className="text-xs text-fg-3 flex items-center gap-1">
        <Loader2 size={12} className="animate-spin" /> Saving…
      </span>
    );
  if (state === "device")
    return (
      <span className="text-xs text-fg-3 flex items-center gap-1" title="It will be sent when you're connected">
        <CloudOff size={12} /> Saved on this device
      </span>
    );
  if (state === "error")
    return (
      <button className="text-xs text-danger flex items-center gap-1 hover:underline" onClick={onRetry}>
        <CloudOff size={12} /> Not saved — retry
      </button>
    );
  return (
    <span className="text-xs text-fg-3 flex items-center gap-1">
      <Cloud size={12} /> Saved
    </span>
  );
}
