// Installed-app support: service worker, install prompt, connection state, and coming back from the background.
import { useEffect, useRef, useSyncExternalStore } from "react";

interface InstallPromptEvent extends Event {
  prompt: () => Promise<{ outcome: "accepted" | "dismissed" }>;
}

export const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(navigator.userAgent);
export const standalone = () => matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

let promptEvent: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Call once at startup: the browser may offer the install prompt before anything has rendered. */
export function startPwa() {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // we show our own button
    promptEvent = e as InstallPromptEvent;
    changed();
  });
  window.addEventListener("appinstalled", () => {
    promptEvent = null;
    changed();
  });
  window.addEventListener("offline", changed);
  window.addEventListener("online", () => {
    changed();
    resume();
  });
  // Phones suspend a hidden app and drop its connections without telling it.
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) hiddenAt = Date.now();
    else if (hiddenAt && Date.now() - hiddenAt > 30_000) resume();
  });

  // Not on public forms and shared boards: their visitors aren't using the app.
  if (!/^\/(f|share)\//.test(location.pathname)) void serviceWorker();
}

let registered: Promise<ServiceWorkerRegistration | null> | undefined;
/** Registers the service worker once. Null where there isn't one: old browsers and local development. */
export function serviceWorker() {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return Promise.resolve(null);
  return (registered ??= navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).then(
    () => navigator.serviceWorker.ready,
    () => null,
  ));
}

const resume = () => window.dispatchEvent(new Event("dw:resume"));

/** Run when the app is back after a while in the background, back online, or has sent waiting changes: what's on screen may be out of date. */
export function useOnResume(fn: () => void) {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    const on = () => latest.current();
    window.addEventListener("dw:resume", on);
    window.addEventListener("dw:synced", on);
    return () => {
      window.removeEventListener("dw:resume", on);
      window.removeEventListener("dw:synced", on);
    };
  }, []);
}

// Devices often claim a connection that goes nowhere (a train, a hotel's sign-in page), so what happens to requests counts too.
let reached = true;
let probe: ReturnType<typeof setInterval> | undefined;
export function answered(yes: boolean) {
  if (yes === reached) return;
  reached = yes;
  changed();
  clearInterval(probe);
  if (!yes) probe = setInterval(() => navigator.onLine && fetch("/api/health", { cache: "no-store" }).then((r) => {
    if (!r.ok || reached) return;
    answered(true);
    resume();
  }).catch(() => undefined), 8000);
}
export const isOnline = () => navigator.onLine && reached;
export const useOnline = () => useSyncExternalStore(subscribe, isOnline);

/** How this device can install the app: its own prompt, instructions to follow, or null (installed, or can't). */
export type InstallWay = "prompt" | "ios" | "android" | null;
export const useInstallWay = (): InstallWay =>
  useSyncExternalStore(subscribe, () => (standalone() ? null : promptEvent ? "prompt" : isIOS ? "ios" : isAndroid ? "android" : null));

export async function promptInstall() {
  const e = promptEvent;
  promptEvent = null; // the browser allows one use
  await e?.prompt();
  changed();
}
