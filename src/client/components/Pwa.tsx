// Installed-app pieces: offline screens, install prompt and instructions, and the page error screen.
import { Component, useEffect, useState, type ReactNode } from "react";
import { Download, MoreVertical, Share, SquarePlus, WifiOff, X } from "lucide-react";
import { useApp } from "../lib/app";
import { promptInstall, useInstallWay, useOnResume, useOnline } from "../lib/pwa";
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

export function OfflineBanner() {
  if (useOnline()) return null;
  return (
    <div role="status" className="shrink-0 flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium bg-surface-3 border-b border-line text-fg">
      <WifiOff size={13} className="shrink-0 text-warning" /> You're offline. Changes won't save.
    </div>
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
