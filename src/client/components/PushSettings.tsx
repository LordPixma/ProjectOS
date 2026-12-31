// Push notifications for this device: the switch in Account settings, and the suggestion in the Inbox.
import { useEffect, useState } from "react";
import { BellRing, X } from "lucide-react";
import { useApp } from "../lib/app";
import { disablePush, enablePush, pushState, testPush, type PushState } from "../lib/push";
import { useOnResume } from "../lib/pwa";
import { toast, toastError } from "../lib/toast";
import { Switch } from "./ui";

function usePush() {
  const { me, config } = useApp();
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const check = () => void (me && pushState(me.id).then(setState));
  useEffect(check, [me?.id]);
  useOnResume(check); // permission may have been changed in the device's settings
  const key = config?.pushKey;
  const set = async (on: boolean) => {
    if (busy || !me || !key) return;
    setBusy(true);
    try {
      if (on) setState(await enablePush(me.id, key));
      else {
        await disablePush();
        setState("off");
      }
    } catch (e) {
      toastError(e);
      check();
    } finally {
      setBusy(false);
    }
  };
  return { state: key ? state : null, set, busy };
}

const HELP: Partial<Record<PushState, string>> = {
  unsupported: "This browser can't show push notifications.",
  install: "On iPhone and iPad, first add ProjectOS to your home screen (Share → Add to Home Screen), then turn this on in the app.",
  blocked: "Notifications from ProjectOS are blocked on this device. Allow them in your browser's or phone's settings, then come back.",
};

export function PushSettings() {
  const { state, set, busy } = usePush();
  if (!state) return null;
  const help = HELP[state];
  return (
    <div className="space-y-2">
      {help ? (
        <>
          <div className="text-sm">Push notifications on this device</div>
          <div className="text-xs text-fg-3">{help}</div>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Switch checked={state === "on"} onChange={set} label="Push notifications on this device" />
          {state === "on" && <button className="btn-outline btn-sm" disabled={busy} onClick={() => testPush().then(() => toast("Test sent"), toastError)}>Send a test</button>}
        </div>
      )}
    </div>
  );
}

const DISMISSED = "dw:push-dismissed";

export function PushSuggestion() {
  const { state, set, busy } = usePush();
  const [hidden, setHidden] = useState(() => localStorage.getItem(DISMISSED) === "1");
  if (state !== "off" || hidden) return null;
  const dismiss = () => {
    localStorage.setItem(DISMISSED, "1");
    setHidden(true);
  };
  return (
    <div className="card flex items-center gap-3 px-4 py-3 mb-4">
      <BellRing size={18} className="text-primary shrink-0" />
      <span className="flex-1 min-w-0 text-sm">Get these on this device, even when ProjectOS is closed.</span>
      <button className="btn-primary" disabled={busy} onClick={() => set(true)}>Turn on</button>
      <button className="icon-btn" onClick={dismiss} aria-label="Dismiss"><X size={16} /></button>
    </div>
  );
}
