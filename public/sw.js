// Service worker: lets the installed app open instantly and without a connection.
// It stores only the app's own files (HTML shell, scripts, styles, fonts). API responses always
// go to the network: the app itself keeps copies for offline use, and removes them at logout (lib/offline.ts).
const SHELL = "pos-shell-v1";
const ASSETS = "pos-assets-v1";
const MAX_ASSETS = 200;
const SLOW_MS = 4000;
// The saved files are the same whoever asks, so a Vary header must not stop them matching.
const ANY = { ignoreVary: true };
const SERVER_PATHS = /^\/(api|ws|mcp|oauth|\.well-known)(\/|$)/;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      await saveShell(await fetch("/", { cache: "reload" }));
      await (await caches.open(SHELL)).add("/favicon.svg");
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name.startsWith("pos-") && name !== SHELL && name !== ASSETS) await caches.delete(name);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || SERVER_PATHS.test(url.pathname)) return;
  if (request.mode === "navigate") return void event.respondWith(page(event));
  if (url.pathname.startsWith("/assets/")) return void event.respondWith(asset(request));
  if (url.pathname === "/favicon.svg") event.respondWith(fetch(request).catch(() => fromShell("/favicon.svg")));
});

/** Pages: the network's version, or the saved shell when there's no connection or it's very slow. */
async function page(event) {
  const network = fetch(event.request);
  event.waitUntil(network.then((res) => saveShell(res.clone())).catch(() => undefined));
  const slow = new Promise((resolve) => setTimeout(resolve, SLOW_MS)).then(() => caches.match("/", { cacheName: SHELL, ...ANY })).then((hit) => hit ?? network);
  return Promise.race([network, slow]).catch(() => fromShell("/"));
}

async function fromShell(path) {
  return (await caches.match(path, { cacheName: SHELL, ...ANY })) ?? Response.error();
}

/** Built files have a hash in their name, so a saved copy is always right. */
async function asset(request) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(request, ANY);
  if (hit) return hit;
  const res = await fetch(request);
  if (isFile(res)) {
    await cache.put(request, res.clone());
    const keys = await cache.keys();
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_ASSETS))) await cache.delete(old);
  }
  return res;
}

/** The server answers unknown paths with the HTML page, so a missing file looks like a 200. */
const isFile = (res) => res.status === 200 && !(res.headers.get("Content-Type") ?? "").includes("text/html");

/** Save the HTML only once every file it needs is saved too, so the saved app always starts. */
async function saveShell(res) {
  if (res.status !== 200 || !(res.headers.get("Content-Type") ?? "").includes("text/html")) return;
  const html = await res.clone().text();
  const cache = await caches.open(ASSETS);
  for (const [, path] of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
    if (await cache.match(path, ANY)) continue;
    const file = await fetch(path);
    if (!isFile(file)) return;
    await cache.put(path, file);
  }
  await (await caches.open(SHELL)).put("/", res);
}

/* ---- push notifications ---- */

// Safari takes the permission away from apps that receive a message without showing it.
const MUST_SHOW = /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium/.test(navigator.userAgent);

self.addEventListener("push", (event) => {
  const n = event.data?.json() ?? {};
  event.waitUntil(
    (async () => {
      if (typeof n.unread === "number") await self.navigator.setAppBadge?.(n.unread).catch(() => undefined);
      const windows = await self.clients.matchAll({ type: "window" });
      if (windows.some((w) => w.focused) && !MUST_SHOW && !n.test) return; // the open app shows its own message
      await self.registration.showNotification(n.title ?? "ProjectOS", {
        body: n.body,
        icon: "/icons/icon-192.png",
        badge: "/icons/badge-96.png",
        tag: n.id,
        data: { url: n.url ?? "/inbox", id: n.id },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { url, id } = event.notification.data;
  event.waitUntil(
    (async () => {
      const read = id && fetch("/api/notifications/read", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [id] }) }).catch(() => undefined);
      const [open] = await self.clients.matchAll({ type: "window" });
      if (open) {
        await open.focus();
        await read;
        open.postMessage({ open: url });
      } else {
        await self.clients.openWindow(url);
        await read;
      }
    })(),
  );
});
