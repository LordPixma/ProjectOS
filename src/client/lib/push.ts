// Push notifications on this device: turning them on and off, and keeping the subscription current.
import { api } from "./api";
import { isIOS, serviceWorker, standalone } from "./pwa";

/** "install": iPhones and iPads only allow notifications for apps on the home screen. */
export type PushState = "unsupported" | "install" | "blocked" | "off" | "on";

// Who turned it on here. Someone else signing in on this device has to choose for themselves.
const OWNER = "dw:push";
const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

const subscription = async () => (await serviceWorker())?.pushManager.getSubscription() ?? null;

export async function pushState(userId: string): Promise<PushState> {
  if (!supported()) return isIOS && !standalone() ? "install" : "unsupported";
  if (!(await serviceWorker())) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  return localStorage.getItem(OWNER) === userId && Notification.permission === "granted" && (await subscription()) ? "on" : "off";
}

const bytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function subscribe(key: string) {
  const manager = (await serviceWorker())!.pushManager;
  let sub = await manager.getSubscription();
  // The server's key changed since: messages to the old subscription would be refused.
  if (sub && String(new Uint8Array(sub.options.applicationServerKey!)) !== String(bytes(key))) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await manager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
  await api.post("/auth/push", sub.toJSON());
}

/** Call straight from a click: browsers only show the permission question then. */
export async function enablePush(userId: string, key: string): Promise<PushState> {
  if ((await Notification.requestPermission()) !== "granted") return pushState(userId);
  await subscribe(key);
  localStorage.setItem(OWNER, userId);
  return "on";
}

export async function disablePush() {
  localStorage.removeItem(OWNER);
  await removeDevice();
}

/** Stops notifications here but remembers the choice, so they come back when the same person signs in again. */
export async function removeDevice() {
  try {
    if (!supported()) return;
    const sub = await subscription();
    if (!sub) return;
    await api.post("/auth/push/remove", { endpoint: sub.endpoint }).catch(() => undefined);
    await sub.unsubscribe();
  } catch {
    /* nothing to remove */
  }
}

/** At startup: browsers can replace or drop a subscription at any time. */
export async function syncDevice(userId: string, key: string) {
  if (!supported() || Notification.permission !== "granted" || localStorage.getItem(OWNER) !== userId) return;
  await subscribe(key).catch(() => undefined);
}

export async function testPush() {
  const sub = await subscription();
  if (sub) await api.post("/auth/push/test", { endpoint: sub.endpoint });
}
