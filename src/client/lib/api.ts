// Tiny fetch wrapper for the Worker API.
export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin", headers: {} };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
  }
  const res = await fetch(`/api${path}`, init);
  if (!res.ok) {
    let msg = res.statusText;
    try {
      msg = ((await res.json()) as { error?: string }).error ?? msg;
    } catch {
      /* not json */
    }
    if (res.status === 401 && !path.startsWith("/auth")) window.dispatchEvent(new Event("dw:unauthorized"));
    throw new ApiError(res.status, msg);
  }
  const ct = res.headers.get("Content-Type") ?? "";
  return (ct.includes("json") ? res.json() : res.text()) as Promise<T>;
}

export const api = {
  get: <T = unknown>(p: string) => request<T>("GET", p),
  post: <T = unknown>(p: string, b?: unknown) => request<T>("POST", p, b ?? {}),
  put: <T = unknown>(p: string, b?: unknown) => request<T>("PUT", p, b ?? {}),
  patch: <T = unknown>(p: string, b?: unknown) => request<T>("PATCH", p, b ?? {}),
  del: <T = unknown>(p: string) => request<T>("DELETE", p),
  upload: <T = unknown>(p: string, fd: FormData) => request<T>("POST", p, fd),
};

export const fileUrl = (id: string, download = false) => `/api/files/${id}${download ? "?download=1" : ""}`;
export const avatarUrl = (userId: string) => `/api/auth/avatar/${userId}`;
