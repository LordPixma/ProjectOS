// Tiny fetch wrapper for the Worker API.
import { copyOf, dropCopy, forgetCopies, isKept, keepCopy, madeHere, withWaiting } from "./offline";
import { answered } from "./pwa";

export class ApiError extends Error {
  constructor(public status: number, message: string, public data?: { current?: unknown }) {
    super(message);
  }
  /** No answer, or a server fault: says nothing about whether you're signed in or the thing exists. */
  get temporary() {
    return this.status === 0 || this.status >= 500;
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin", headers: {} };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
  }
  const res = await fetch(`/api${path}`, init).catch(() => {
    answered(false);
    throw new ApiError(0, navigator.onLine ? "Can't reach ProjectOS. Check your connection and try again." : "You're offline. Try again when you're connected.");
  });
  answered(true);
  if (!res.ok) {
    let msg = res.statusText;
    let data: { error?: string; current?: unknown } | undefined;
    try {
      data = (await res.json()) as { error?: string; current?: unknown };
      msg = data.error ?? msg;
    } catch {
      /* not json */
    }
    if (res.status === 401 && !path.startsWith("/auth")) {
      void forgetCopies();
      window.dispatchEvent(new Event("dw:unauthorized"));
    }
    throw new ApiError(res.status, msg, data);
  }
  const ct = res.headers.get("Content-Type") ?? "";
  return (ct.includes("json") ? res.json() : res.text()) as Promise<T>;
}

/** Boards, docs and lists opened before still open without a connection, with changes that haven't been sent yet. */
async function read<T>(path: string): Promise<T> {
  if (!isKept(path)) return request<T>("GET", path);
  let data: T | undefined;
  try {
    data = await request<T>("GET", path);
    void keepCopy(path, data);
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    if (e.status === 403 || e.status === 404) void dropCopy(path); // no longer theirs to see
    if (e.status !== 0) throw e;
    data = ((await copyOf(path)) ?? (await madeHere(path))) as T | undefined;
    if (data === undefined) throw navigator.onLine ? e : new ApiError(0, "This hasn't been opened on this device yet. It will load when you're connected.");
  }
  return withWaiting(path, data);
}

export const api = {
  request,
  get: <T = unknown>(p: string) => read<T>(p),
  post: <T = unknown>(p: string, b?: unknown) => request<T>("POST", p, b ?? {}),
  put: <T = unknown>(p: string, b?: unknown) => request<T>("PUT", p, b ?? {}),
  patch: <T = unknown>(p: string, b?: unknown) => request<T>("PATCH", p, b ?? {}),
  del: <T = unknown>(p: string) => request<T>("DELETE", p),
  upload: <T = unknown>(p: string, fd: FormData) => request<T>("POST", p, fd),
};

export const fileUrl = (id: string, download = false) => `/api/files/${id}${download ? "?download=1" : ""}`;
export const avatarUrl = (userId: string) => `/api/auth/avatar/${userId}`;
