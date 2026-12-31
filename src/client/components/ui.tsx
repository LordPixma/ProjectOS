import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import {
  AlignLeft, Archive, BarChart3, BatteryMedium, Bell, Cable, Calendar, CalendarCheck, CalendarClock, CalendarDays, CheckSquare, ChevronDownSquare, CircleDot, ClipboardList, Columns3, Copy, Eraser, FilePlus, Fingerprint, GanttChart, GitBranch, Hash, History, Hourglass, Link, ListTree, Mail, MapPin, MessageSquare, MoveRight, Palette, Paperclip, PenLine, Phone, PlusSquare, Repeat, Sigma, Sparkles, Star, Table2, Tag, ThumbsUp, Timer, Trash2, Type, UserPlus, Users, Webhook, Rows3, Zap, Square,
} from "lucide-react";
import { X, Loader2 } from "lucide-react";
import { cn, initials } from "../lib/util";
import { avatarUrl } from "../lib/api";
import { PALETTE } from "../../shared/columns";

// ---- Icon by name (column types store lucide icon names) ----
// An explicit map (not `import * as`) keeps the whole lucide set out of the bundle. Add new names here.
const ICONS: Record<string, React.ComponentType<{ size?: number; className?: string }>> = { AlignLeft, Archive, BarChart3, BatteryMedium, Bell, Cable, Calendar, CalendarCheck, CalendarClock, CalendarDays, CheckSquare, ChevronDownSquare, CircleDot, ClipboardList, Columns3, Copy, Eraser, FilePlus, Fingerprint, GanttChart, GitBranch, Hash, History, Hourglass, Link, ListTree, Mail, MapPin, MessageSquare, MoveRight, Palette, Paperclip, PenLine, Phone, PlusSquare, Repeat, Sigma, Sparkles, Star, Table2, Tag, ThumbsUp, Timer, Trash2, Type, UserPlus, Users, Webhook, Rows3, Zap, Square };
export function Icon({ name, size = 16, className }: { name: string; size?: number; className?: string }) {
  const C = ICONS[name] ?? Square;
  return <C size={size} className={className} />;
}

// ---- Popover anchored to an element ----
export function Popover({
  anchor,
  open,
  onClose,
  children,
  placement = "bottom-start",
  className,
  width,
}: {
  anchor: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  placement?: "bottom-start" | "bottom-end" | "bottom" | "right-start";
  className?: string;
  width?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<CSSProperties>({ visibility: "hidden" });
  useLayoutEffect(() => {
    if (!open || !anchor) return;
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const el = ref.current;
      const w = el?.offsetWidth ?? width ?? 220;
      const h = el?.offsetHeight ?? 200;
      let left = placement === "bottom-end" ? r.right - w : placement === "bottom" ? r.left + r.width / 2 - w / 2 : placement === "right-start" ? r.right + 4 : r.left;
      let top = placement === "right-start" ? r.top : r.bottom + 4;
      left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
      if (top + h > window.innerHeight - 8) top = Math.max(8, (placement === "right-start" ? window.innerHeight - h - 8 : r.top - h - 4));
      setPos({ left, top, width, visibility: "visible" });
    };
    place();
    const ro = new ResizeObserver(place);
    if (ref.current) ro.observe(ref.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, anchor, placement, width]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor?.contains(t)) return;
      // clicks inside nested popovers (portaled) should not close parents
      if ((t as HTMLElement).closest?.("[data-popover]")) {
        const host = (t as HTMLElement).closest("[data-popover]");
        if (host && host !== ref.current && host.compareDocumentPosition(ref.current!) & Node.DOCUMENT_POSITION_PRECEDING) return;
      }
      onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const t = setTimeout(() => document.addEventListener("mousedown", onDown), 0);
    document.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(t);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, anchor, onClose]);
  if (!open) return null;
  return createPortal(
    <div ref={ref} data-popover className={cn("fixed z-50 animate-pop", className)} style={pos} onMouseDown={(e) => e.stopPropagation()}>
      {children}
    </div>,
    document.body,
  );
}

/** Button + popover in one. */
export function Dropdown({
  trigger,
  children,
  placement,
  width,
  className,
}: {
  trigger: (props: { open: boolean; toggle: () => void; ref: (el: HTMLElement | null) => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
  placement?: "bottom-start" | "bottom-end" | "bottom" | "right-start";
  width?: number;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setOpen(false);
  return (
    <>
      {trigger({ open, toggle: () => setOpen((o) => !o), ref: setAnchor })}
      <Popover anchor={anchor} open={open} onClose={close} placement={placement} width={width} className={className}>
        {children(close)}
      </Popover>
    </>
  );
}

export function MenuItem({ icon, children, onClick, danger, shortcut, active }: { icon?: ReactNode; children: ReactNode; onClick?: () => void; danger?: boolean; shortcut?: string; active?: boolean }) {
  return (
    <button className={cn("menu-item", danger && "text-danger", active && "bg-selected")} onClick={onClick}>
      {icon && <span className="w-4 flex justify-center text-fg-2">{icon}</span>}
      <span className="flex-1">{children}</span>
      {shortcut && <span className="kbd">{shortcut}</span>}
    </button>
  );
}
export const MenuDivider = () => <div className="my-1 border-t border-line-soft" />;
export const MenuLabel = ({ children }: { children: ReactNode }) => <div className="px-3 pt-2 pb-1 text-[11px] uppercase tracking-wide font-semibold text-fg-3">{children}</div>;

// ---- Modal ----
export function Modal({ open, onClose, title, children, width = 520, footer }: { open: boolean; onClose: () => void; title?: ReactNode; children: ReactNode; width?: number; footer?: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-40 bg-black/40 flex items-start justify-center pt-[10vh] px-4" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" className="card animate-pop w-full max-h-[80vh] flex flex-col shadow-pop" style={{ maxWidth: width }} onMouseDown={(e) => e.stopPropagation()}>
        {title !== undefined && (
          <div className="flex items-center justify-between px-5 pt-4 pb-2">
            <h2 className="text-lg font-semibold">{title}</h2>
            <button className="icon-btn" onClick={onClose} aria-label="Close">
              <X size={18} />
            </button>
          </div>
        )}
        <div className="px-5 pb-4 overflow-y-auto">{children}</div>
        {footer && <div className="px-5 py-3 border-t border-line-soft flex justify-end gap-2">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

// ---- Confirm ----
let confirmImpl: ((msg: string, opts?: { danger?: boolean; ok?: string }) => Promise<boolean>) | null = null;
export const confirmDialog = (msg: string, opts?: { danger?: boolean; ok?: string }) => (confirmImpl ? confirmImpl(msg, opts) : Promise.resolve(window.confirm(msg)));
export function ConfirmHost() {
  const [state, setState] = useState<{ msg: string; danger?: boolean; ok?: string; resolve: (v: boolean) => void } | null>(null);
  useEffect(() => {
    confirmImpl = (msg, opts) => new Promise((resolve) => setState({ msg, ...opts, resolve }));
    return () => void (confirmImpl = null);
  }, []);
  const done = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };
  return (
    <Modal
      open={!!state}
      onClose={() => done(false)}
      title="Are you sure?"
      width={420}
      footer={
        <>
          <button className="btn-ghost" onClick={() => done(false)}>Cancel</button>
          <button autoFocus className={state?.danger ? "btn-danger" : "btn-primary"} onClick={() => done(true)}>
            {state?.ok ?? "Confirm"}
          </button>
        </>
      }
    >
      <p className="text-fg-2">{state?.msg}</p>
    </Modal>
  );
}

// ---- Prompt ----
let promptImpl: ((title: string, init?: string) => Promise<string | null>) | null = null;
export const promptDialog = (title: string, init = "") => (promptImpl ? promptImpl(title, init) : Promise.resolve(window.prompt(title, init)));
export function PromptHost() {
  const [state, setState] = useState<{ title: string; value: string; resolve: (v: string | null) => void } | null>(null);
  useEffect(() => {
    promptImpl = (title, init) => new Promise((resolve) => setState({ title, value: init ?? "", resolve }));
    return () => void (promptImpl = null);
  }, []);
  const done = (v: string | null) => {
    state?.resolve(v);
    setState(null);
  };
  return (
    <Modal open={!!state} onClose={() => done(null)} title={state?.title} width={440}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          done(state?.value.trim() || null);
        }}
      >
        <input autoFocus className="input" value={state?.value ?? ""} onChange={(e) => setState((s) => (s ? { ...s, value: e.target.value } : s))} />
        <div className="flex justify-end gap-2 mt-4">
          <button type="button" className="btn-ghost" onClick={() => done(null)}>Cancel</button>
          <button className="btn-primary">OK</button>
        </div>
      </form>
    </Modal>
  );
}

// ---- Avatars ----
export function Avatar({ user, size = 26, ring }: { user?: { id?: string; name: string; color?: string; avatar_key?: string | null } | null; size?: number; ring?: boolean }) {
  const [imgOk, setImgOk] = useState(true);
  if (!user) return <span className="inline-flex rounded-full bg-surface-3 border border-dashed border-line" style={{ width: size, height: size }} />;
  return (
    <span
      title={user.name}
      className={cn("inline-flex items-center justify-center rounded-full text-white font-semibold shrink-0 overflow-hidden select-none", ring && "ring-2 ring-surface")}
      style={{ width: size, height: size, background: user.color ?? "#579bfc", fontSize: size * 0.4 }}
    >
      {user.avatar_key && user.id && imgOk ? <img src={avatarUrl(user.id)} alt="" className="w-full h-full object-cover" onError={() => setImgOk(false)} /> : initials(user.name)}
    </span>
  );
}

export function AvatarStack({ users, max = 3, size = 26 }: { users: { id?: string; name: string; color?: string; avatar_key?: string | null }[]; max?: number; size?: number }) {
  const shown = users.slice(0, max);
  return (
    <span className="inline-flex items-center">
      {shown.map((u, i) => (
        <span key={u.id ?? i} style={{ marginLeft: i ? -size * 0.3 : 0 }}>
          <Avatar user={u} size={size} ring />
        </span>
      ))}
      {users.length > max && (
        <span className="inline-flex items-center justify-center rounded-full bg-surface-3 text-fg-2 text-[11px] font-semibold ring-2 ring-surface" style={{ width: size, height: size, marginLeft: -size * 0.3 }}>
          +{users.length - max}
        </span>
      )}
    </span>
  );
}

export const Spinner = ({ size = 18, className }: { size?: number; className?: string }) => <Loader2 size={size} className={cn("animate-spin text-fg-3", className)} />;

export function PageLoader() {
  return (
    <div className="flex-1 flex items-center justify-center p-10">
      <Spinner size={28} />
    </div>
  );
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-16 px-6 gap-2">
      {icon && <div className="text-5xl mb-2">{icon}</div>}
      <h3 className="text-lg font-semibold">{title}</h3>
      {children && <div className="text-fg-2 max-w-md">{children}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function ColorGrid({ value, onChange, colors = PALETTE }: { value?: string; onChange: (c: string) => void; colors?: string[] }) {
  return (
    <div className="grid grid-cols-5 gap-1.5 p-2">
      {colors.map((c) => (
        <button key={c} className={cn("w-7 h-7 rounded-md hover:scale-110 transition-transform", value === c && "ring-2 ring-offset-2 ring-primary ring-offset-surface")} style={{ background: c }} onClick={() => onChange(c)} />
      ))}
    </div>
  );
}

const EMOJIS = "📋 🚀 💼 🐞 📝 🎯 🧑‍💼 📅 💡 🔥 ✅ ⭐ 📈 📊 🛠️ 🎨 📦 🧪 💬 🏆 🌍 🎉 🔒 ⚙️ 🧭 📣 💰 🧾 🏗️ 🤝 📚 🗂️".split(" ");
export function EmojiGrid({ onPick }: { onPick: (e: string) => void }) {
  return (
    <div className="grid grid-cols-8 gap-1 p-2">
      {EMOJIS.map((e) => (
        <button key={e} className="w-8 h-8 rounded hover:bg-hover text-lg" onClick={() => onPick(e)}>
          {e}
        </button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode }) {
  return (
    <label className="inline-flex items-center gap-2 cursor-pointer select-none">
      <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className={cn("relative shrink-0 w-9 h-5 rounded-full transition-colors", checked ? "bg-primary" : "bg-line")}>
        <span className={cn("absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform shadow", checked && "translate-x-4")} />
      </button>
      {label && <span className="text-sm">{label}</span>}
    </label>
  );
}

export function Tabs<T extends string>({ value, onChange, tabs, className }: { value: T; onChange: (v: T) => void; tabs: { id: T; label: ReactNode; count?: number }[]; className?: string }) {
  return (
    <div className={cn("flex items-center gap-1 border-b border-line-soft", className)}>
      {tabs.map((t) => (
        <button key={t.id} onClick={() => onChange(t.id)} className={cn("px-3 py-2 text-sm whitespace-nowrap -mb-px border-b-2 transition-colors", value === t.id ? "border-primary text-fg font-medium" : "border-transparent text-fg-2 hover:text-fg")}>
          {t.label}
          {t.count ? <span className="ml-1.5 text-xs text-fg-3">{t.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

/** Inline editable text: click to edit, Enter/blur to save, Esc to cancel. */
export function InlineEdit({ value, onSave, className, inputClassName, placeholder, disabled, autoFocus }: { value: string; onSave: (v: string) => void; className?: string; inputClassName?: string; placeholder?: string; disabled?: boolean; autoFocus?: boolean }) {
  const [editing, setEditing] = useState(!!autoFocus);
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  if (editing && !disabled)
    return (
      <input
        autoFocus
        className={cn("bg-surface border border-primary rounded px-1.5 outline-none min-w-0", inputClassName)}
        value={v}
        placeholder={placeholder}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => {
          setEditing(false);
          if (v.trim() && v !== value) onSave(v.trim());
          else setV(value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            setV(value);
            setEditing(false);
          }
        }}
        onClick={(e) => e.stopPropagation()}
      />
    );
  return (
    <span className={cn("cursor-text rounded px-1.5 -mx-1.5 hover:outline hover:outline-1 hover:outline-line truncate", disabled && "hover:outline-none cursor-default", className)} onClick={(e) => { if (!disabled) { e.stopPropagation(); setEditing(true); } }}>
      {value || <span className="text-fg-3">{placeholder}</span>}
    </span>
  );
}

export function Markdown({ text, className }: { text: string; className?: string }) {
  // lazy import avoided: markdown is tiny
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return <div className={cn("prose-dw", className)} dangerouslySetInnerHTML={{ __html: renderMd(text) }} />;
}
import { renderMarkdown as renderMd } from "../lib/markdown";
