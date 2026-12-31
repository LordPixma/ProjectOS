// Installed-app pieces: offline screens, install prompt and instructions, and the page error screen.
import { Component, useEffect, useState, type ReactNode } from "react";
import { Download, MoreVertical, RefreshCw, Share, SquarePlus, TriangleAlert, WifiOff, X } from "lucide-react";
import { valueToText } from "../../shared/columns";
import { api } from "../lib/api";
import { useApp } from "../lib/app";
import { resolve, sendAll, useOutbox, type Op } from "../lib/offline";
import { promptInstall, useInstallWay, useOnResume, useOnline } from "../lib/pwa";
import { toast, toastError } from "../lib/toast";
import { EmptyState, Modal } from "./ui";

/** Shown at startup when the server can't be reached, so we can't tell who is signed in. */
export function OfflineScreen() {
  const { refreshMe } = useApp();
  const online = useOnline();
  useEffect(() => {
    const t = setInterval(refreshMe, 10_000);
    return () => clearInterval(t);
  }, [refreshMe]);
  return (
    <div className="h-full flex flex-col items-center justify-center">
      <EmptyState
        icon={<img src="/favicon.svg" width={56} height={56} alt="" />}
        title={online ? "Can't reach ProjectOS" : "You're offline"}
        action={<button className="btn-primary" onClick={refreshMe}>Try again</button>}
      >
        Your boards will open as soon as you're connected.
      </EmptyState>
    </div>
  );
}

const changes = (n: number) => `${n} change${n === 1 ? "" : "s"}`;

/** Offline, changes waiting to be sent, or changes the server refused because someone else got there first. */
export function OfflineBanner() {
  const online = useOnline();
  const { waiting, sending, problems } = useOutbox();
  const [open, setOpen] = useState(false);
  // most sends take a moment, so only say so when it doesn't
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!online || !waiting) return setSlow(false);
    const t = setTimeout(() => setSlow(true), 1500);
    return () => clearTimeout(t);
  }, [online, !waiting]);
  const bar = "shrink-0 flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium bg-surface-3 border-b border-line text-fg";
  return (
    <>
      {!online ? (
        <div role="status" className={bar}><WifiOff size={13} className="shrink-0 text-warning" /> {waiting ? `You're offline. ${changes(waiting)} saved on this device.` : "You're offline. Changes to items and docs are saved on this device."}</div>
      ) : slow && waiting > 0 && (
        <div role="status" className={bar}>
          <RefreshCw size={13} className={`shrink-0 text-primary ${sending ? "animate-spin" : ""}`} /> {sending ? `Sending ${changes(waiting)}…` : `${changes(waiting)} waiting to be sent.`}
          {!sending && <button className="text-primary hover:underline" onClick={() => void sendAll()}>Send now</button>}
        </div>
      )}
      {problems.length > 0 && (
        <div role="alert" className={bar}>
          <TriangleAlert size={13} className="shrink-0 text-warning" /> {changes(problems.length)} you made offline {problems.length === 1 ? "needs" : "need"} a decision.
          <button className="text-primary hover:underline" onClick={() => setOpen(true)}>Review</button>
        </div>
      )}
      {open && problems.length > 0 && <Problems ops={problems} onClose={() => setOpen(false)} />}
    </>
  );
}

const WHAT: Record<Op["kind"], string> = { value: "Change", name: "Rename", create: "New item", move: "Move", delete: "Delete", archive: "Archive", comment: "Update", doc: "Doc edit" };

function Problems({ ops, onClose }: { ops: Op[]; onClose: () => void }) {
  const { members, workspace, refreshTree } = useApp();
  const [busy, setBusy] = useState(false);
  const users = Object.fromEntries(members.map((m) => [m.id, m]));
  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    await f().catch(toastError);
    setBusy(false);
  };
  const show = (op: Op, v: unknown) => (op.kind === "value" && op.column ? valueToText(op.column, v, undefined, { users }) : op.kind === "name" ? String(v ?? "") : "") || "Empty";
  const bothDocs = async (op: Op) => {
    const { title, content } = { ...(op.problem!.current as { title: string; content: string }), ...op.body } as { title: string; content: string };
    await api.post("/docs", { workspaceId: workspace!.id, title: `${title} (my offline copy)`.slice(0, 300), content });
    await resolve(op, "theirs");
    refreshTree().catch(() => undefined);
    toast("Your version was saved as a separate doc");
  };
  return (
    <Modal open onClose={onClose} title="Changes you made offline" width={560}>
      <ul className="divide-y divide-line-soft">
        {ops.map((op) => {
          const clash = op.problem!.status === 409;
          return (
            <li key={op.id} className="py-3 space-y-2">
              <div className="text-sm"><b>{op.name || "Untitled"}</b> <span className="text-fg-3">· {op.column?.title ?? WHAT[op.kind]}</span></div>
              {clash && op.kind !== "doc" ? (
                <div className="grid sm:grid-cols-2 gap-2">
                  {([["mine", "Yours", op.kind === "name" ? op.body?.name : op.body?.value], ["theirs", "Now on the board", op.problem!.current]] as const).map(([keep, label, v]) => (
                    <button key={keep} disabled={busy} onClick={() => act(() => resolve(op, keep))} className="text-left p-2.5 rounded-lg border border-line-soft hover:border-primary hover:bg-surface-2 min-w-0">
                      <span className="block text-xs text-fg-3">{label}</span>
                      <span className="block text-sm font-medium line-clamp-3 break-words">{show(op, v)}</span>
                      <span className="block text-xs text-primary mt-1">Keep this</span>
                    </button>
                  ))}
                </div>
              ) : clash ? (
                <>
                  <p className="text-sm text-fg-2">Someone else edited this doc while you were offline.</p>
                  <div className="flex flex-wrap gap-2">
                    <button className="btn-primary btn-sm" disabled={busy} onClick={() => act(() => bothDocs(op))}>Keep both</button>
                    <button className="btn-outline btn-sm" disabled={busy} onClick={() => act(() => resolve(op, "mine"))}>Replace with mine</button>
                    <button className="btn-ghost btn-sm" disabled={busy} onClick={() => act(() => resolve(op, "theirs"))}>Discard mine</button>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-sm text-fg-2">This couldn't be saved: {op.problem!.message}.</p>
                  {op.kind === "comment" && <p className="text-sm whitespace-pre-wrap break-words border-l-2 border-line pl-3">{op.update?.body}</p>}
                  <div className="flex gap-2">
                    <button className="btn-outline btn-sm" disabled={busy} onClick={() => act(() => resolve(op, "mine"))}>Try again</button>
                    <button className="btn-ghost btn-sm" disabled={busy} onClick={() => act(() => resolve(op, "theirs"))}>Discard</button>
                  </div>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}

const DISMISSED = "dw:install-dismissed";

/** One-time suggestion on phones; "Install app" stays in the profile menu. */
export function InstallBanner({ onInstall }: { onInstall: () => void }) {
  const way = useInstallWay();
  const [hidden, setHidden] = useState(() => localStorage.getItem(DISMISSED) === "1");
  if (!way || hidden) return null;
  const dismiss = () => {
    localStorage.setItem(DISMISSED, "1");
    setHidden(true);
  };
  return (
    <div className="phone-only shrink-0 items-center gap-2.5 px-3 py-2 bg-surface border-b border-line-soft">
      <img src="/favicon.svg" width={28} height={28} alt="" />
      <span className="flex-1 min-w-0 text-[13px] leading-tight">Put ProjectOS on your home screen</span>
      <button className="btn-primary" onClick={() => { dismiss(); onInstall(); }}>Install</button>
      <button className="icon-btn" onClick={dismiss} aria-label="Dismiss"><X size={16} /></button>
    </div>
  );
}

/** Returns a function that installs the app or shows how, plus the dialog to render. */
export function useInstall() {
  const way = useInstallWay();
  const [open, setOpen] = useState(false);
  const step = (icon: ReactNode, text: ReactNode) => (
    <li className="flex items-center gap-3">
      <span className="w-9 h-9 shrink-0 rounded-lg bg-surface-3 flex items-center justify-center text-primary">{icon}</span>
      <span>{text}</span>
    </li>
  );
  return {
    way,
    install: () => (way === "prompt" ? void promptInstall() : setOpen(true)),
    dialog: (
      <Modal open={open} onClose={() => setOpen(false)} title="Install ProjectOS" width={400}>
        <ol className="grid gap-3 py-1 text-sm">
          {way === "ios" ? (
            <>
              {step(<Share size={17} />, <>Tap <b>Share</b> in your browser's toolbar. It may be under the <b>•••</b> button.</>)}
              {step(<SquarePlus size={17} />, <>Choose <b>Add to Home Screen</b>, then <b>Add</b>.</>)}
              {step(<Download size={17} />, <>Open ProjectOS from your home screen and log in once.</>)}
            </>
          ) : (
            <>
              {step(<MoreVertical size={17} />, <>Open your browser's menu.</>)}
              {step(<SquarePlus size={17} />, <>Choose <b>Install app</b> or <b>Add to Home screen</b>.</>)}
            </>
          )}
        </ol>
      </Modal>
    ),
  };
}

/** Keeps the menus usable when one page fails, e.g. its code couldn't be downloaded. A new path gets a new try. */
export class PageBoundary extends Component<{ path: string; children: ReactNode }, { failed: boolean; path: string }> {
  state = { failed: false, path: this.props.path };
  static getDerivedStateFromProps(props: { path: string }, state: { path: string }) {
    return props.path === state.path ? null : { failed: false, path: props.path };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <PageFailed /> : this.props.children;
  }
}

function PageFailed() {
  const online = useOnline();
  const reload = () => window.location.reload();
  useOnResume(() => navigator.onLine && reload());
  return (
    <EmptyState title={online ? "This page couldn't open" : "You're offline"} action={<button className="btn-primary" onClick={reload}>Try again</button>}>
      {online ? "Reload to try again." : "This page hasn't been opened on this device yet. It will load when you're connected."}
    </EmptyState>
  );
}
