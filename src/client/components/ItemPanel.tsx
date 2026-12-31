// Item detail drawer: updates feed (mentions, replies, reactions, pins), all column values,
// subitems, files and the item's activity log. Live via the board room.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { X, MessageSquare, Info, Paperclip, History, Sparkles, Pin, Trash2, Pencil, Reply, SmilePlus, Copy, Archive, MoreHorizontal, Upload, Download, Eye, Wand2, Link2, CornerDownRight, Timer } from "lucide-react";
import type { Activity, Column, FileRecord, Item, Update } from "../../shared/types";
import { useBoardCtx } from "../lib/board";
import { useApp } from "../lib/app";
import { ApiError, api, fileUrl } from "../lib/api";
import { submit as sendChange } from "../lib/offline";
import { useOnResume } from "../lib/pwa";
import { toast, toastError } from "../lib/toast";
import { cn, fmtBytes, timeAgo } from "../lib/util";
import { Avatar, Dropdown, Icon, InlineEdit, Markdown, MenuDivider, MenuItem, Spinner, Tabs, confirmDialog, EmptyState } from "./ui";
import { Cell } from "../cells/Cell";
import { ItemTime } from "./TimeEntries";
import { useCellEnv } from "../cells/useCellEnv";
import { COLUMN_TYPE_MAP, newId, valueToText, type ValueContext } from "../../shared/columns";

type Tab = "updates" | "info" | "files" | "time" | "activity";
const REACTIONS = ["👍", "❤️", "🎉", "😂", "👀", "🙏", "🔥", "✅"];

export function ItemPanel({ itemId, onClose, onOpenItem }: { itemId: string; onClose: () => void; onOpenItem: (id: string) => void }) {
  const b = useBoardCtx();
  const { me } = useApp();
  const [tab, setTab] = useState<Tab>("updates");
  const [updates, setUpdates] = useState<Update[] | null>(null);
  const [missing, setMissing] = useState(false);
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [fallback, setFallback] = useState<Item | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [summarizing, setSummarizing] = useState(false);
  const item = b.bundle.items.find((i) => i.id === itemId) ?? fallback;
  const group = b.derived.groups.find((g) => g.id === item?.group_id);

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ item: Item; subitems: Item[]; updates: Update[]; files: FileRecord[] }>(`/items/${itemId}`);
      setMissing(false);
      setFallback(r.item);
      setUpdates(r.updates);
      setFiles(r.files);
      api.post(`/items/${itemId}/updates/seen`).catch(() => undefined);
    } catch (e) {
      // offline, the board still knows the item's columns
      if (e instanceof ApiError && e.status === 0) {
        setMissing(true);
        return setUpdates((u) => u ?? []);
      }
      toastError(e);
      onClose();
    }
  }, [itemId, onClose]);

  useEffect(() => {
    setUpdates(null);
    setSummary(null);
    load();
  }, [load]);
  useOnResume(load);

  // live updates
  useEffect(
    () =>
      b.actions.onUpdate((u) => {
        if (u.item_id !== itemId) return;
        if ("deleted" in u) setUpdates((x) => x?.filter((y) => y.id !== u.deleted) ?? x);
        else setUpdates((x) => (x ? (x.some((y) => y.id === u.id) ? x.map((y) => (y.id === u.id ? u : y)) : [...x, u]) : x));
      }),
    [b.actions, itemId],
  );

  // presence: tell the room which item I'm looking at
  useEffect(() => {
    b.send({ t: "presence", itemId });
    return () => b.send({ t: "presence", itemId: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(e.target as HTMLElement).closest("input,textarea,[data-popover]")) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const viewers = b.presence.filter((p) => p.itemId === itemId && p.userId !== me?.id);

  const summarize = async () => {
    setSummarizing(true);
    try {
      const r = await api.post<{ summary: string }>("/ai/summarize-item", { itemId });
      setSummary(r.summary);
    } catch (e) {
      toastError(e);
    } finally {
      setSummarizing(false);
    }
  };

  if (!item)
    return (
      <Drawer onClose={onClose}>
        <div className="flex-1 flex items-center justify-center"><Spinner size={28} /></div>
      </Drawer>
    );

  const parent = item.parent_id ? b.bundle.items.find((i) => i.id === item.parent_id) : null;

  return (
    <Drawer onClose={onClose}>
      <div className="px-6 pt-4 pb-0 border-b border-line-soft">
        <div className="flex items-center gap-2 text-xs text-fg-3 mb-1">
          {parent ? (
            <button className="flex items-center gap-1 hover:text-primary" onClick={() => onOpenItem(parent.id)}><CornerDownRight size={12} /> Subitem of {parent.name}</button>
          ) : group ? (
            <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full" style={{ background: group.color }} />{group.name}</span>
          ) : null}
          <div className="flex-1" />
          {viewers.length > 0 && <span className="flex items-center gap-1"><Eye size={12} /> {viewers.map((v) => v.name).join(", ")} viewing</span>}
        </div>
        <div className="flex items-start gap-2">
          <div className="flex-1 min-w-0 text-xl font-semibold py-1">
            <InlineEdit value={item.name} disabled={b.readOnly} onSave={(n) => b.actions.renameItem(item.id, n)} inputClassName="text-xl font-semibold w-full" />
          </div>
          <button className="btn-ghost btn-sm" onClick={summarize} disabled={summarizing} title="Summarize with AI">
            {summarizing ? <Spinner size={14} /> : <Sparkles size={14} className="text-brand" />} Summarize
          </button>
          <Dropdown placement="bottom-end" trigger={({ toggle, ref }) => <button ref={ref} onClick={toggle} className="icon-btn"><MoreHorizontal size={18} /></button>}>
            {(close) => (
              <div className="menu">
                <MenuItem icon={<Link2 size={14} />} onClick={() => { close(); navigator.clipboard.writeText(`${location.origin}/boards/${item.board_id}?item=${item.id}`); toast("Link copied", { icon: "🔗" }); }}>Copy item link</MenuItem>
                {!b.readOnly && (
                  <>
                    <MenuItem icon={<Copy size={14} />} onClick={() => { close(); b.actions.duplicateItem(item.id); }}>Duplicate</MenuItem>
                    <MenuItem icon={<Archive size={14} />} onClick={() => { close(); b.actions.archiveItem(item.id); onClose(); }}>Archive</MenuItem>
                    <MenuDivider />
                    <MenuItem danger icon={<Trash2 size={14} />} onClick={async () => { close(); if (await confirmDialog(`Delete “${item.name}”?`, { danger: true, ok: "Delete" })) { b.actions.deleteItem(item.id); onClose(); } }}>Delete</MenuItem>
                  </>
                )}
              </div>
            )}
          </Dropdown>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={20} /></button>
        </div>
        {summary && (
          <div className="mt-2 mb-1 rounded-lg bg-primary-soft p-3 text-sm relative">
            <button className="absolute top-1.5 right-1.5 icon-btn w-6 h-6" onClick={() => setSummary(null)}><X size={13} /></button>
            <div className="font-medium flex items-center gap-1 mb-1"><Sparkles size={13} className="text-brand" /> AI summary</div>
            <Markdown text={summary} />
          </div>
        )}
        <Tabs
          className="mt-2"
          value={tab}
          onChange={setTab}
          tabs={[
            { id: "updates", label: <span className="flex items-center gap-1.5"><MessageSquare size={14} /> Updates</span>, count: updates?.filter((u) => !u.parent_id).length },
            { id: "info", label: <span className="flex items-center gap-1.5"><Info size={14} /> Info</span> },
            { id: "files", label: <span className="flex items-center gap-1.5"><Paperclip size={14} /> Files</span>, count: files.length || undefined },
            ...(b.derived.columns.some((c) => c.type === "time_tracking") ? [{ id: "time" as const, label: <span className="flex items-center gap-1.5"><Timer size={14} /> Time</span> }] : []),
            { id: "activity", label: <span className="flex items-center gap-1.5"><History size={14} /> Activity log</span> },
          ]}
        />
      </div>
      <div className="flex-1 overflow-y-auto">
        {tab === "updates" && <UpdatesTab missing={missing} item={item} updates={updates} setUpdates={setUpdates} />}
        {tab === "info" && <InfoTab item={item} onOpenItem={onOpenItem} />}
        {tab === "files" && <FilesTab item={item} files={files} reload={load} />}
        {tab === "time" && <ItemTime item={item} />}
        {tab === "activity" && <ActivityTab item={item} />}
      </div>
    </Drawer>
  );
}

function Drawer({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <>
      <div className="fixed inset-0 z-30 bg-black/10" onMouseDown={onClose} />
      <aside className="safe-right fixed top-0 right-0 bottom-0 z-30 w-[min(720px,100vw)] bg-surface shadow-pop border-l border-line flex flex-col animate-slide">{children}</aside>
    </>
  );
}

// ---------------- Updates ----------------
function UpdatesTab({ item, updates, setUpdates, missing }: { item: Item; missing: boolean; updates: Update[] | null; setUpdates: React.Dispatch<React.SetStateAction<Update[] | null>> }) {
  const { canComment } = useBoardCtx();
  if (!updates) return <div className="p-10 flex justify-center"><Spinner /></div>;
  const roots = updates.filter((u) => !u.parent_id).sort((a, b) => b.pinned - a.pinned || b.created_at - a.created_at);
  const add = (u: Update) => setUpdates((x) => (x ? (x.some((y) => y.id === u.id) ? x.map((y) => (y.id === u.id ? u : y)) : [...x, u]) : [u]));
  return (
    <div className="p-6 space-y-4 bg-bg min-h-full">
      {canComment && <Composer itemId={item.id} onPosted={add} />}
      {missing && <p className="text-sm text-fg-3 text-center">You're offline. Earlier updates will load when you're connected.</p>}
      {roots.length === 0 && !missing && (
        <EmptyState icon={<MessageSquare size={32} />} title="No updates yet">
          Share progress, mention teammates with @, and attach files. Everyone on the board sees it live.
        </EmptyState>
      )}
      {roots.map((u) => (
        <UpdateCard key={u.id} update={u} replies={updates.filter((r) => r.parent_id === u.id).sort((a, b) => a.created_at - b.created_at)} itemId={item.id} onChange={add} onDelete={(id) => setUpdates((x) => x?.filter((y) => y.id !== id && y.parent_id !== id) ?? x)} />
      ))}
    </div>
  );
}

function Composer({ itemId, parentId, onPosted, compact, autoFocus }: { itemId: string; parentId?: string; onPosted: (u: Update) => void; compact?: boolean; autoFocus?: boolean }) {
  const { me, members } = useApp();
  const { bundle } = useBoardCtx();
  const [open, setOpen] = useState(!!compact || !!autoFocus);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [mention, setMention] = useState<{ q: string; start: number } | null>(null);
  const [mIdx, setMIdx] = useState(0);
  const [fileIds, setFileIds] = useState<{ id: string; name: string }[]>([]);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const matches = useMemo(() => (mention ? members.filter((m) => m.name.toLowerCase().includes(mention.q.toLowerCase())).slice(0, 6) : []), [mention, members]);

  const onInput = (v: string, caret: number) => {
    setText(v);
    const before = v.slice(0, caret);
    const m = /(^|\s)@([\w .-]{0,30})$/.exec(before);
    if (m) {
      setMention({ q: m[2], start: caret - m[2].length - 1 });
      setMIdx(0);
    } else setMention(null);
  };
  const pick = (m: { id: string; name: string }) => {
    if (!mention || !ta.current) return;
    const caret = ta.current.selectionStart;
    const token = `@[${m.name}](user:${m.id}) `;
    const v = text.slice(0, mention.start) + token + text.slice(caret);
    setText(v);
    setMention(null);
    requestAnimationFrame(() => {
      ta.current?.focus();
      const p = mention.start + token.length;
      ta.current?.setSelectionRange(p, p);
    });
  };
  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const now = Date.now();
      const draft: Update = { id: newId("up_"), item_id: itemId, board_id: bundle.board.id, parent_id: parentId ?? null, user_id: me!.id, body: text.trim(), pinned: 0, created_at: now, edited_at: null, reactions: [] };
      const sent = await sendChange<Update>({ kind: "comment", method: "POST", path: `/items/${itemId}/updates`, body: { id: draft.id, body: draft.body, parentId: draft.parent_id, fileIds: fileIds.map((f) => f.id) }, key: `comment:${draft.id}`, target: itemId, name: bundle.items.find((i) => i.id === itemId)?.name ?? "", update: draft });
      onPosted(sent ?? draft);
      setText("");
      setFileIds([]);
      if (!compact) setOpen(false);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const improve = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      const r = await api.post<{ text: string }>("/ai/write", { text });
      setText(r.text);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const upload = async (fl: FileList | null) => {
    if (!fl) return;
    for (const f of Array.from(fl)) {
      const fd = new FormData();
      fd.append("file", f);
      fd.append("itemId", itemId);
      try {
        const r = await api.upload<FileRecord>("/files", fd);
        setFileIds((x) => [...x, { id: r.id, name: r.name }]);
      } catch (e) {
        toastError(e);
      }
    }
  };

  if (!open)
    return (
      <button className="card w-full text-left px-4 py-3 text-fg-3 hover:border-primary" onClick={() => { setOpen(true); requestAnimationFrame(() => ta.current?.focus()); }}>
        Write an update and mention others with @
      </button>
    );
  return (
    <div className={cn("card relative", compact ? "p-2" : "p-3")}>
      <textarea
        ref={ta}
        autoFocus={autoFocus || !compact}
        className="w-full bg-transparent outline-none resize-y text-sm min-h-[72px]"
        rows={compact ? 2 : 4}
        placeholder={parentId ? "Write a reply…" : "Write an update… use @ to mention, **bold**, - lists"}
        value={text}
        onChange={(e) => onInput(e.target.value, e.target.selectionStart)}
        onKeyDown={(e) => {
          if (mention && matches.length) {
            if (e.key === "ArrowDown") { e.preventDefault(); setMIdx((i) => (i + 1) % matches.length); return; }
            if (e.key === "ArrowUp") { e.preventDefault(); setMIdx((i) => (i - 1 + matches.length) % matches.length); return; }
            if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(matches[mIdx]); return; }
            if (e.key === "Escape") { e.stopPropagation(); setMention(null); return; }
          }
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
        }}
      />
      {mention && matches.length > 0 && (
        <div className="absolute left-3 top-full -mt-2 z-10 menu w-[240px]">
          {matches.map((m, i) => (
            <button key={m.id} className={cn("menu-item", i === mIdx && "bg-hover")} onMouseDown={(e) => { e.preventDefault(); pick(m); }}>
              <Avatar user={m} size={20} /> {m.name}
            </button>
          ))}
        </div>
      )}
      {fileIds.length > 0 && (
        <div className="flex flex-wrap gap-1 mb-2">
          {fileIds.map((f) => <span key={f.id} className="chip bg-surface-3"><Paperclip size={11} /> {f.name}</span>)}
        </div>
      )}
      <div className="flex items-center gap-1 pt-2 border-t border-line-soft">
        <button className="icon-btn" title="Attach files" onClick={() => fileInput.current?.click()}><Paperclip size={15} /></button>
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => upload(e.target.files)} />
        <button className="icon-btn" title="Mention someone" onClick={() => { const v = text + (text && !text.endsWith(" ") ? " @" : "@"); onInput(v, v.length); ta.current?.focus(); }}>@</button>
        <button className="btn-ghost btn-sm" title="Improve writing with AI" onClick={improve} disabled={busy || !text.trim()}><Wand2 size={14} className="text-brand" /> Improve</button>
        <div className="flex-1" />
        {!compact && <button className="btn-ghost btn-sm" onClick={() => setOpen(false)}>Cancel</button>}
        <button className="btn-primary btn-sm" disabled={!text.trim() || busy} onClick={submit}>{busy ? <Spinner size={14} className="text-white" /> : parentId ? "Reply" : "Update"}</button>
      </div>
    </div>
  );
}

function UpdateCard({ update: u, replies, itemId, onChange, onDelete }: { update: Update; replies: Update[]; itemId: string; onChange: (u: Update) => void; onDelete: (id: string) => void }) {
  const { me, userById } = useApp();
  const { derived, readOnly, canComment } = useBoardCtx();
  const author = userById(u.user_id) ?? derived.users[u.user_id];
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(u.body);
  const [replying, setReplying] = useState(false);
  const mine = u.user_id === me?.id;
  const act = async (p: Promise<Update>) => {
    try {
      onChange(await p);
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <div className={cn("card", u.pinned && "border-primary")}>
      <div className="p-4">
        <div className="flex items-center gap-2 mb-2">
          <Avatar user={author ?? { name: "?" }} size={32} />
          <div className="flex-1 min-w-0">
            <div className="font-medium text-sm">{author?.name ?? "Someone"}</div>
            <div className="text-xs text-fg-3">{timeAgo(u.created_at)}{u.edited_at ? " · edited" : ""}</div>
          </div>
          {!!u.pinned && <span className="chip bg-primary-soft text-primary"><Pin size={11} /> Pinned</span>}
          {(u.seen_by?.length ?? 0) > 0 && <span className="text-xs text-fg-3 flex items-center gap-1" title={u.seen_by!.map((id) => userById(id)?.name ?? "").join(", ")}><Eye size={12} /> {u.seen_by!.length}</span>}
          {!readOnly && (
            <Dropdown placement="bottom-end" trigger={({ toggle, ref }) => <button ref={ref} onClick={toggle} className="icon-btn w-7 h-7"><MoreHorizontal size={15} /></button>}>
              {(close) => (
                <div className="menu">
                  <MenuItem icon={<Pin size={14} />} onClick={() => { close(); act(api.patch<Update>(`/items/updates/${u.id}`, { pinned: !u.pinned })); }}>{u.pinned ? "Unpin" : "Pin to top"}</MenuItem>
                  <MenuItem icon={<Copy size={14} />} onClick={() => { close(); navigator.clipboard.writeText(u.body); toast("Copied"); }}>Copy text</MenuItem>
                  {mine && <MenuItem icon={<Pencil size={14} />} onClick={() => { close(); setDraft(u.body); setEditing(true); }}>Edit</MenuItem>}
                  <MenuItem danger icon={<Trash2 size={14} />} onClick={async () => { close(); if (await confirmDialog("Delete this update?", { danger: true, ok: "Delete" })) { await api.del(`/items/updates/${u.id}`).catch(toastError); onDelete(u.id); } }}>Delete</MenuItem>
                </div>
              )}
            </Dropdown>
          )}
        </div>
        {editing ? (
          <div>
            <textarea className="input min-h-[90px]" value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus />
            <div className="flex justify-end gap-2 mt-2">
              <button className="btn-ghost btn-sm" onClick={() => setEditing(false)}>Cancel</button>
              <button className="btn-primary btn-sm" onClick={() => { setEditing(false); act(api.patch<Update>(`/items/updates/${u.id}`, { body: draft })); }}>Save</button>
            </div>
          </div>
        ) : (
          <Markdown text={u.body} className="text-sm" />
        )}
        <Attachments updateId={u.id} itemId={itemId} />
      </div>
      <div className="flex items-center gap-1 px-3 py-1.5 border-t border-line-soft flex-wrap">
        {u.reactions.map((r) => (
          <button key={r.emoji} onClick={() => act(api.post<Update>(`/items/updates/${u.id}/react`, { emoji: r.emoji }))} className={cn("chip h-6 border", r.user_ids.includes(me?.id ?? "") ? "border-primary bg-primary-soft" : "border-line")} title={r.user_ids.map((id) => userById(id)?.name).join(", ")}>
            {r.emoji} {r.user_ids.length}
          </button>
        ))}
        <Dropdown trigger={({ toggle, ref }) => <button ref={ref} onClick={toggle} className="btn-ghost btn-sm"><SmilePlus size={14} /> React</button>}>
          {(close) => (
            <div className="menu flex p-1">
              {REACTIONS.map((e) => <button key={e} className="w-8 h-8 rounded hover:bg-hover text-lg" onClick={() => { close(); act(api.post<Update>(`/items/updates/${u.id}/react`, { emoji: e })); }}>{e}</button>)}
            </div>
          )}
        </Dropdown>
        {canComment && <button className="btn-ghost btn-sm" onClick={() => setReplying((r) => !r)}><Reply size={14} /> Reply</button>}
      </div>
      {(replies.length > 0 || replying) && (
        <div className="border-t border-line-soft bg-surface-2 px-4 py-3 space-y-3 rounded-b-xl">
          {replies.map((r) => {
            const a = userById(r.user_id) ?? derived.users[r.user_id];
            return (
              <div key={r.id} className="flex gap-2 group/rep">
                <Avatar user={a ?? { name: "?" }} size={24} />
                <div className="flex-1 min-w-0 bg-surface rounded-lg px-3 py-2">
                  <div className="text-xs mb-0.5"><span className="font-medium">{a?.name}</span> <span className="text-fg-3">{timeAgo(r.created_at)}</span></div>
                  <Markdown text={r.body} className="text-sm" />
                </div>
                {(r.user_id === me?.id) && <button className="icon-btn w-6 h-6 opacity-0 group-hover/rep:opacity-100" onClick={async () => { await api.del(`/items/updates/${r.id}`).catch(toastError); onDelete(r.id); }}><Trash2 size={12} /></button>}
              </div>
            );
          })}
          {replying && <Composer itemId={itemId} parentId={u.id} compact autoFocus onPosted={(x) => { onChange(x); }} />}
        </div>
      )}
    </div>
  );
}

const attachmentCache = new Map<string, FileRecord[]>();
function Attachments({ updateId, itemId }: { updateId: string; itemId: string }) {
  const [files, setFiles] = useState<FileRecord[]>(attachmentCache.get(itemId) ?? []);
  useEffect(() => {
    if (attachmentCache.has(itemId)) return;
    api.get<{ files: FileRecord[] }>(`/items/${itemId}`).then((r) => { attachmentCache.set(itemId, r.files); setFiles(r.files); setTimeout(() => attachmentCache.delete(itemId), 5000); }).catch(() => undefined);
  }, [itemId]);
  const mine = files.filter((f) => f.update_id === updateId);
  if (!mine.length) return null;
  return (
    <div className="flex flex-wrap gap-2 mt-3">
      {mine.map((f) => <FileChip key={f.id} f={f} />)}
    </div>
  );
}

function FileChip({ f, onDelete }: { f: FileRecord; onDelete?: () => void }) {
  const isImg = f.mime.startsWith("image/");
  return (
    <div className="group/f relative border border-line rounded-lg overflow-hidden w-[150px] bg-surface">
      <a href={fileUrl(f.id)} target="_blank" rel="noreferrer" className="block">
        {isImg ? <img src={fileUrl(f.id)} alt={f.name} className="w-full h-[96px] object-cover" loading="lazy" /> : <div className="h-[96px] flex items-center justify-center bg-surface-2 text-fg-3"><Paperclip size={28} /></div>}
        <div className="px-2 py-1.5 text-xs truncate" title={f.name}>{f.name}</div>
        <div className="px-2 pb-1.5 text-[10px] text-fg-3">{fmtBytes(f.size)}</div>
      </a>
      <div className="absolute top-1 right-1 flex gap-0.5 opacity-0 group-hover/f:opacity-100">
        <a className="icon-btn w-6 h-6 bg-surface" href={fileUrl(f.id, true)}><Download size={12} /></a>
        {onDelete && <button className="icon-btn w-6 h-6 bg-surface" onClick={onDelete}><Trash2 size={12} /></button>}
      </div>
    </div>
  );
}

// ---------------- Info ----------------
function InfoTab({ item, onOpenItem }: { item: Item; onOpenItem: (id: string) => void }) {
  const { derived, actions, readOnly, bundle } = useBoardCtx();
  const env = useCellEnv();
  const subs = derived.subitemsOf(item.id);
  const [name, setName] = useState("");
  const creator = derived.users[item.created_by ?? ""];
  return (
    <div className="p-6 space-y-6">
      <div className="grid grid-cols-[180px_1fr] gap-x-4 gap-y-1">
        {derived.columns.map((c) => (
          <div key={c.id} className="contents">
            <div className="flex items-center gap-2 text-sm text-fg-2 h-10">
              <Icon name={COLUMN_TYPE_MAP[c.type]?.icon ?? "Square"} size={14} className="opacity-60" />
              <span className="truncate" title={c.description ?? undefined}>{c.title}</span>
            </div>
            <div className="h-10 border border-line-soft rounded-md flex items-stretch overflow-hidden"><div className="cell w-full border-0"><Cell item={item} column={c} env={env} /></div></div>
          </div>
        ))}
      </div>
      <div>
        <div className="font-semibold mb-2 flex items-center gap-2">Subitems <span className="text-fg-3 font-normal text-sm">{subs.length}</span></div>
        <div className="card divide-y divide-line-soft">
          {subs.map((s) => {
            const st = derived.columns.find((c) => c.type === "status");
            return (
              <div key={s.id} className="flex items-center gap-2 px-3 h-10 hover:bg-surface-2">
                <CornerDownRight size={13} className="text-fg-3" />
                <button className="flex-1 text-left text-sm truncate hover:text-primary" onClick={() => onOpenItem(s.id)}>{s.name}</button>
                {st && <div className="w-[130px] h-8 flex"><Cell item={s} column={st} env={env} /></div>}
              </div>
            );
          })}
          {!readOnly && (
            <div className="px-3 h-10 flex items-center">
              <input className="w-full bg-transparent outline-none text-sm placeholder:text-fg-3" placeholder={`+ Add subitem`} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={async (e) => { if (e.key === "Enter" && name.trim()) { await actions.addItem({ parentId: item.id, name: name.trim() }); setName(""); } }} />
            </div>
          )}
        </div>
      </div>
      <div className="text-xs text-fg-3 space-y-0.5">
        <div>Created {timeAgo(item.created_at)}{creator ? ` by ${creator.name}` : ""} · Updated {timeAgo(item.updated_at)}</div>
        <div>Board: {bundle.board.name} · ID <code className="kbd">{item.id}</code></div>
      </div>
    </div>
  );
}

// ---------------- Files ----------------
function FilesTab({ item, files, reload }: { item: Item; files: FileRecord[]; reload: () => void }) {
  const { readOnly } = useBoardCtx();
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const upload = async (fl: FileList | null) => {
    if (!fl?.length) return;
    setBusy(true);
    for (const f of Array.from(fl)) {
      const fd = new FormData();
      fd.append("file", f);
      fd.append("itemId", item.id);
      await api.upload("/files", fd).catch(toastError);
    }
    setBusy(false);
    reload();
  };
  return (
    <div className="p-6">
      {!readOnly && (
        <label
          className={cn("flex flex-col items-center justify-center gap-2 border-2 border-dashed rounded-xl h-32 cursor-pointer text-fg-3 mb-5", over ? "border-primary bg-primary-soft" : "border-line")}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); upload(e.dataTransfer.files); }}
        >
          {busy ? <Spinner /> : <Upload size={22} />}
          <span className="text-sm">Drop files here or <span className="text-primary">browse</span></span>
          <input type="file" multiple hidden onChange={(e) => upload(e.target.files)} />
        </label>
      )}
      {files.length === 0 ? (
        <div className="text-center text-sm text-fg-3 py-6">No files on this item yet.</div>
      ) : (
        <div className="flex flex-wrap gap-3">
          {files.map((f) => <FileChip key={f.id} f={f} onDelete={readOnly ? undefined : async () => { if (await confirmDialog(`Delete ${f.name}?`, { danger: true, ok: "Delete" })) { await api.del(`/files/${f.id}`).catch(toastError); reload(); } }} />)}
        </div>
      )}
    </div>
  );
}

// ---------------- Activity ----------------
export function describeActivity(a: Activity, columns: Column[], userName: (id: string | null) => string, ctx: ValueContext = {}) {
  const who = userName(a.user_id);
  const col = columns.find((c) => c.id === a.column_id);
  const show = (s: string | null) => {
    if (s === null || s === "null" || s === "") return "empty";
    let v: unknown = s;
    try {
      v = JSON.parse(s);
    } catch {
      /* plain string */
    }
    const text = col ? valueToText(col, v, undefined, ctx) : typeof v === "string" ? v : "";
    return text ? (text.length > 60 ? text.slice(0, 60) + "…" : text) : "a value";
  };
  switch (a.action) {
    case "item_created": return `${who} created the item`;
    case "subitem_created": return `${who} created a subitem`;
    case "column_changed": return `${who} changed ${col?.title ?? "a column"}: ${show(a.old_value)} → ${show(a.new_value)}`;
    case "renamed": return `${who} renamed “${a.old_value}” → “${a.new_value}”`;
    case "moved_group": return `${who} moved the item to another group`;
    case "moved_board": return `${who} moved the item to another board`;
    case "archived": return `${who} archived the item`;
    case "restored": return `${who} restored the item`;
    case "deleted": return `${who} deleted the item`;
    case "update_created": return `${who} posted an update`;
    case "reply_created": return `${who} replied to an update`;
    case "file_uploaded": return `${who} uploaded ${a.new_value ?? "a file"}`;
    case "column_created": return `${who} added the column ${a.new_value ?? ""}`;
    case "column_deleted": return `${who} deleted a column`;
    case "group_created": return `${who} created the group ${a.new_value ?? ""}`;
    case "board_renamed": return `${who} renamed the board to “${a.new_value}”`;
    case "imported": return `${who} imported ${a.new_value ?? "items"}`;
    default: return `${who} ${a.action.replace(/_/g, " ")}`;
  }
}

function ActivityTab({ item }: { item: Item }) {
  const { derived, bundle } = useBoardCtx();
  const [rows, setRows] = useState<Activity[] | null>(null);
  useEffect(() => {
    api.get<Activity[]>(`/boards/${bundle.board.id}/activity?item=${item.id}`).then(setRows).catch(toastError);
  }, [item.id, item.updated_at, bundle.board.id]);
  if (!rows) return <div className="p-10 flex justify-center"><Spinner /></div>;
  if (!rows.length) return <div className="p-10 text-center text-sm text-fg-3">No activity yet.</div>;
  return (
    <div className="p-6">
      <ol className="relative border-l border-line ml-3">
        {rows.map((a) => {
          const u = derived.users[a.user_id ?? ""];
          return (
            <li key={a.id} className="ml-5 mb-4">
              <span className="absolute -left-3 mt-0.5"><Avatar user={u ?? { name: "⚙" }} size={22} /></span>
              <div className="text-sm">{describeActivity(a, derived.columns, (id) => derived.users[id ?? ""]?.name ?? "Automation", derived.ctx)}</div>
              <div className="text-xs text-fg-3">{new Date(a.created_at).toLocaleString()}</div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
