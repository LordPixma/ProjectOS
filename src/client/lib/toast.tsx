import { useEffect, useState } from "react";
import { X } from "lucide-react";

interface ToastMsg {
  id: number;
  text: string;
  icon?: string;
  kind?: "info" | "error" | "success";
  action?: { label: string; run: () => void };
}

let seq = 0;
const listeners = new Set<(t: ToastMsg) => void>();

export function toast(text: string, opts: Omit<ToastMsg, "id" | "text"> = {}) {
  const t = { id: ++seq, text, ...opts };
  listeners.forEach((l) => l(t));
}
export const toastError = (e: unknown) => toast(e instanceof Error ? e.message : String(e), { kind: "error", icon: "⚠️" });

export function Toaster() {
  const [items, setItems] = useState<ToastMsg[]>([]);
  useEffect(() => {
    const l = (t: ToastMsg) => {
      setItems((x) => [...x.slice(-3), t]);
      setTimeout(() => setItems((x) => x.filter((y) => y.id !== t.id)), t.action ? 7000 : 4000);
    };
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return (
    <div className="above-tabs fixed left-1/2 -translate-x-1/2 z-[100] w-max max-w-[calc(100vw-1.5rem)] flex flex-col gap-2 items-center pointer-events-none">
      {items.map((t) => (
        <div
          key={t.id}
          className={`animate-pop pointer-events-auto flex items-center gap-3 rounded-lg px-4 py-2.5 shadow-pop text-sm text-white max-w-[520px] ${t.kind === "error" ? "bg-danger" : t.kind === "success" ? "bg-[#00854d]" : "bg-surface-3 border border-line !text-fg"}`}
        >
          {t.icon && <span>{t.icon}</span>}
          <span className="line-clamp-2">{t.text}</span>
          {t.action && (
            <button
              className="font-semibold underline underline-offset-2"
              onClick={() => {
                t.action!.run();
                setItems((x) => x.filter((y) => y.id !== t.id));
              }}
            >
              {t.action.label}
            </button>
          )}
          <button className="opacity-70 hover:opacity-100" onClick={() => setItems((x) => x.filter((y) => y.id !== t.id))}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
