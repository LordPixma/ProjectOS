// Files: gallery of every file uploaded to this board (column files and update attachments).
import { useCallback, useEffect, useMemo, useState, type ComponentType } from "react";
import { ArrowUpDown, Download, File as FileIcon, FileArchive, FileAudio, FileCode, FileSpreadsheet, FileText, FileVideo, Presentation, RefreshCw, Search, X } from "lucide-react";
import type { FileRecord } from "../../shared/types";
import { useBoardCtx } from "../lib/board";
import { api, fileUrl } from "../lib/api";
import { Avatar, Dropdown, EmptyState, MenuItem, Spinner } from "../components/ui";
import { cn, fmtBytes, timeAgo } from "../lib/util";
import type { ViewProps } from "./types";

type BoardFile = FileRecord & { item_name?: string | null };
type Kind = "image" | "pdf" | "doc" | "sheet" | "slides" | "archive" | "video" | "audio" | "code" | "other";
type TypeFilter = "all" | "images" | "documents" | "other";
type SortKey = "newest" | "oldest" | "name" | "size";

const DOC_KINDS: Kind[] = ["pdf", "doc", "sheet", "slides", "code"];

const KIND_STYLE: Record<Exclude<Kind, "image">, { icon: ComponentType<{ size?: number; className?: string }>; color: string }> = {
  pdf: { icon: FileText, color: "#df2f4a" },
  doc: { icon: FileText, color: "#579bfc" },
  sheet: { icon: FileSpreadsheet, color: "#00c875" },
  slides: { icon: Presentation, color: "#fdab3d" },
  archive: { icon: FileArchive, color: "#7f5347" },
  video: { icon: FileVideo, color: "#a25ddc" },
  audio: { icon: FileAudio, color: "#ff158a" },
  code: { icon: FileCode, color: "#175a63" },
  other: { icon: FileIcon, color: "#9699a6" },
};

function ext(name: string) {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

function kindOf(f: BoardFile): Kind {
  const m = (f.mime || "").toLowerCase();
  const e = ext(f.name);
  if (m.startsWith("image/") || ["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp"].includes(e)) return "image";
  if (m === "application/pdf" || e === "pdf") return "pdf";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  if (/spreadsheet|excel|csv/.test(m) || ["xls", "xlsx", "csv", "ods", "tsv", "numbers"].includes(e)) return "sheet";
  if (/presentation|powerpoint/.test(m) || ["ppt", "pptx", "key", "odp"].includes(e)) return "slides";
  if (/zip|compressed|tar|rar|7z|gzip/.test(m) || ["zip", "rar", "7z", "tar", "gz", "tgz"].includes(e)) return "archive";
  if (["js", "ts", "tsx", "jsx", "json", "html", "css", "py", "go", "rs", "java", "sql", "yml", "yaml", "xml", "sh"].includes(e)) return "code";
  if (/word|document|rtf|text\/|opendocument\.text/.test(m) || ["doc", "docx", "txt", "md", "rtf", "odt", "pages"].includes(e)) return "doc";
  return "other";
}

export default function FilesView({ items, openItem }: ViewProps) {
  const { bundle, derived } = useBoardCtx();
  const boardId = bundle.board.id;
  const [files, setFiles] = useState<BoardFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState("");
  const [type, setType] = useState<TypeFilter>("all");
  const [sort, setSort] = useState<SortKey>("newest");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setFiles(await api.get<BoardFile[]>(`/boards/${boardId}/files`));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [boardId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Respect the board toolbar's search/filter: keep files of visible items (and their subitems) plus board-level files.
  const visibleItemIds = useMemo(() => {
    const ids = new Set<string>();
    for (const it of items) {
      ids.add(it.id);
      for (const sub of derived.subitemsOf(it.id)) ids.add(sub.id);
    }
    return ids;
  }, [items, derived]);

  const shown = useMemo(() => {
    if (!files) return [];
    const needle = q.trim().toLowerCase();
    const out = files.filter((f) => {
      if (f.item_id && !visibleItemIds.has(f.item_id)) return false;
      const k = kindOf(f);
      if (type === "images" && k !== "image") return false;
      if (type === "documents" && !DOC_KINDS.includes(k)) return false;
      if (type === "other" && (k === "image" || DOC_KINDS.includes(k))) return false;
      if (needle && !f.name.toLowerCase().includes(needle) && !(f.item_name ?? "").toLowerCase().includes(needle)) return false;
      return true;
    });
    const cmp: Record<SortKey, (a: BoardFile, b: BoardFile) => number> = {
      newest: (a, b) => b.created_at - a.created_at,
      oldest: (a, b) => a.created_at - b.created_at,
      name: (a, b) => a.name.localeCompare(b.name),
      size: (a, b) => b.size - a.size,
    };
    return out.sort(cmp[sort]);
  }, [files, q, type, sort, visibleItemIds]);

  const counts = useMemo(() => {
    const c = { all: 0, images: 0, documents: 0, other: 0 };
    for (const f of files ?? []) {
      if (f.item_id && !visibleItemIds.has(f.item_id)) continue;
      const k = kindOf(f);
      c.all++;
      if (k === "image") c.images++;
      else if (DOC_KINDS.includes(k)) c.documents++;
      else c.other++;
    }
    return c;
  }, [files, visibleItemIds]);

  const totalSize = shown.reduce((t, f) => t + f.size, 0);
  const noun = bundle.board.item_noun || "item";

  if (!files && !error)
    return (
      <div className="flex justify-center py-16">
        <Spinner size={26} />
      </div>
    );
  if (error && !files)
    return (
      <EmptyState icon="⚠️" title="Couldn't load files" action={<button className="btn-outline" onClick={() => void load()}><RefreshCw size={14} /> Try again</button>}>
        {error}
      </EmptyState>
    );

  const sortLabels: Record<SortKey, string> = { newest: "Newest first", oldest: "Oldest first", name: "Name", size: "Largest first" };

  return (
    <div className="h-full flex flex-col min-h-0">
      {/* toolbar */}
      <div className="px-6 pb-3 flex items-center gap-2 flex-wrap">
        <div className="relative">
          <Search size={14} className="absolute left-2.5 top-2 text-fg-3" />
          <input className="input h-7 pl-8 w-[220px] text-[13px]" placeholder="Search files" value={q} onChange={(e) => setQ(e.target.value)} />
          {q && (
            <button className="absolute right-2 top-1.5 text-fg-3 hover:text-fg" onClick={() => setQ("")} aria-label="Clear search">
              <X size={14} />
            </button>
          )}
        </div>
        <div className="flex rounded-md border border-line overflow-hidden">
          {(["all", "images", "documents", "other"] as const).map((t) => (
            <button key={t} className={cn("px-3 h-7 text-xs font-medium capitalize flex items-center gap-1.5", type === t ? "bg-primary text-white" : "text-fg-2 hover:bg-hover")} onClick={() => setType(t)}>
              {t}
              <span className={cn("text-[10px]", type === t ? "text-white/80" : "text-fg-3")}>{counts[t]}</span>
            </button>
          ))}
        </div>
        <Dropdown
          trigger={({ toggle, ref }) => (
            <button ref={ref} onClick={toggle} className="btn-ghost btn-sm">
              <ArrowUpDown size={14} /> {sortLabels[sort]}
            </button>
          )}
        >
          {(close) => (
            <div className="menu">
              {(Object.keys(sortLabels) as SortKey[]).map((k) => (
                <MenuItem key={k} active={sort === k} onClick={() => { setSort(k); close(); }}>
                  {sortLabels[k]}
                </MenuItem>
              ))}
            </div>
          )}
        </Dropdown>
        <button className="icon-btn w-7 h-7" onClick={() => void load()} title="Refresh" disabled={loading}>
          <RefreshCw size={14} className={cn(loading && "animate-spin")} />
        </button>
        <span className="ml-auto text-xs text-fg-3">
          {shown.length} file{shown.length === 1 ? "" : "s"} · {fmtBytes(totalSize)}
        </span>
      </div>

      {/* grid */}
      <div className="flex-1 min-h-0 overflow-y-auto px-6 pb-6">
        {!shown.length ? (
          files?.length ? (
            <EmptyState icon="🔍" title="No files match" action={<button className="btn-outline" onClick={() => { setQ(""); setType("all"); }}>Clear filters</button>}>
              Try a different search or file type.
            </EmptyState>
          ) : (
            <EmptyState icon="📎" title="No files yet">
              Files attached to {noun}s (in a Files column or on updates) will show up here. Open a {noun} and drop a file into its Files tab to get started.
            </EmptyState>
          )
        ) : (
          <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))" }}>
            {shown.map((f) => (
              <FileCard key={f.id} file={f} uploader={f.uploaded_by ? derived.users[f.uploaded_by] : undefined} onOpenItem={f.item_id ? () => openItem(f.item_id!) : undefined} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function FileCard({ file, uploader, onOpenItem }: { file: BoardFile; uploader?: { id: string; name: string; color: string; avatar_key?: string | null }; onOpenItem?: () => void }) {
  const kind = kindOf(file);
  const [imgOk, setImgOk] = useState(true);
  const e = ext(file.name);
  const style = kind === "image" ? null : KIND_STYLE[kind];
  return (
    <div className="card group/file overflow-hidden flex flex-col hover:shadow-pop transition-shadow">
      <div className="relative h-36 border-b border-line-soft">
        <a href={fileUrl(file.id)} target="_blank" rel="noreferrer" className="absolute inset-0 bg-surface-2 flex items-center justify-center overflow-hidden" title={`Open ${file.name}`}>
          {kind === "image" && imgOk ? (
            <img src={fileUrl(file.id)} alt={file.name} loading="lazy" className="w-full h-full object-cover group-hover/file:scale-[1.03] transition-transform" onError={() => setImgOk(false)} />
          ) : (
            (() => {
              const s = style ?? KIND_STYLE.other;
              const Ico = s.icon;
              return (
                <div className="flex flex-col items-center gap-1.5">
                  <span className="w-14 h-14 rounded-xl flex items-center justify-center" style={{ background: `${s.color}22`, color: s.color }}>
                    <Ico size={30} />
                  </span>
                  {e && <span className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: s.color }}>{e}</span>}
                </div>
              );
            })()
          )}
        </a>
        <a
          href={fileUrl(file.id, true)}
          download={file.name}
          className="absolute top-2 right-2 w-8 h-8 rounded-md bg-surface/90 border border-line-soft shadow-card flex items-center justify-center text-fg-2 hover:text-primary opacity-0 group-hover/file:opacity-100 focus:opacity-100 transition-opacity"
          title="Download"
        >
          <Download size={15} />
        </a>
      </div>
      <div className="p-3 flex flex-col gap-1 min-w-0 flex-1">
        <div className="text-[13px] font-medium truncate" title={file.name}>{file.name}</div>
        <div className="text-[11px] text-fg-3">{fmtBytes(file.size)} · {timeAgo(file.created_at)}</div>
        <div className="flex items-center gap-2 mt-auto pt-1.5 min-w-0">
          {onOpenItem ? (
            <button className="text-[12px] text-fg-2 hover:text-primary truncate text-left flex-1 min-w-0" onClick={onOpenItem} title={file.item_name ?? undefined}>
              {file.item_name || "Open item"}
            </button>
          ) : (
            <span className="text-[12px] text-fg-3 flex-1">Board file</span>
          )}
          {uploader && <Avatar user={uploader} size={22} />}
        </div>
      </div>
    </div>
  );
}
