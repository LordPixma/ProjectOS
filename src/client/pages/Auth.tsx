import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { api } from "../lib/api";
import { useApp } from "../lib/app";
import { Spinner } from "../components/ui";

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2.5 font-semibold text-lg tracking-tight">
      <img src="/favicon.svg" width={size} height={size} alt="" className="drop-shadow-[0_0_10px_rgba(34,211,238,0.45)]" />
      <span>Daywin <span className="grad-text">// OS</span></span>
    </span>
  );
}

type TurnstileApi = {
  render: (el: HTMLElement, o: object) => string;
  remove: (id: string) => void;
};
let turnstileScript: Promise<TurnstileApi> | null = null;
function loadTurnstile(): Promise<TurnstileApi> {
  const w = window as unknown as { turnstile?: TurnstileApi };
  if (w.turnstile) return Promise.resolve(w.turnstile);
  turnstileScript ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => (w.turnstile ? resolve(w.turnstile) : reject(new Error("Turnstile failed to load")));
    s.onerror = () => {
      turnstileScript = null;
      reject(new Error("Turnstile failed to load"));
    };
    document.head.appendChild(s);
  });
  return turnstileScript;
}

/**
 * Cloudflare Turnstile widget (only rendered when a site key is configured).
 * Calls onToken("") when the token expires or the challenge errors, so callers
 * never submit a stale token. Remount it (change its `key`) after a failed
 * submit: tokens are single-use.
 */
export function Turnstile({ siteKey, onToken, action }: { siteKey: string; onToken: (t: string) => void; action?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [loadError, setLoadError] = useState(false);
  useEffect(() => {
    let id: string | undefined;
    let api: TurnstileApi | undefined;
    let cancelled = false;
    loadTurnstile()
      .then((t) => {
        if (cancelled || !ref.current) return;
        api = t;
        id = t.render(ref.current, {
          sitekey: siteKey,
          action,
          theme: document.documentElement.classList.contains("dark") ? "dark" : "light",
          callback: onToken,
          "expired-callback": () => onToken(""),
          "error-callback": () => onToken(""),
        });
      })
      .catch(() => !cancelled && setLoadError(true));
    return () => {
      cancelled = true;
      if (api && id) api.remove(id);
    };
  }, [siteKey, onToken, action]);
  return (
    <div className="my-2">
      <div ref={ref} />
      {loadError && <div className="text-danger text-sm">Couldn't load the verification check. Disable blockers for challenges.cloudflare.com and reload.</div>}
    </div>
  );
}

/** Split layout shared by the sign-in pages: brand panel on wide screens, form on the right. */
function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-full flex">
      <div className="hidden lg:flex flex-1 relative overflow-hidden border-r border-line-soft p-12 flex-col justify-between bg-surface/40">
        <div className="absolute -top-40 -left-32 w-[520px] h-[520px] rounded-full blur-3xl opacity-40" style={{ background: "radial-gradient(circle, #22d3ee 0%, transparent 65%)" }} />
        <div className="absolute -bottom-48 right-[-120px] w-[560px] h-[560px] rounded-full blur-3xl opacity-35" style={{ background: "radial-gradient(circle, #a855f7 0%, transparent 65%)" }} />
        <div className="relative"><Logo /></div>
        <div className="relative">
          <span className="pill" style={{ ["--pill" as string]: "var(--accent)" }}><span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse" /> Live on Cloudflare's edge</span>
          <h1 className="text-[40px] font-semibold tracking-tight leading-[1.1] max-w-lg mt-5">Plan, track and ship work, <span className="grad-text">together in real time.</span></h1>
          <p className="mt-4 text-fg-2 max-w-md">Boards, automations, dashboards, docs and an AI copilot, all in one workspace.</p>
          <div className="mt-8 grid grid-cols-3 gap-3 max-w-lg">
            {[["Portfolio health", "96%", "var(--success)"], ["Done this week", "+24", "var(--accent)"], ["At risk", "2", "var(--warning)"]].map(([l, v, c]) => (
              <div key={l} className="card p-4">
                <div className="text-[11px] text-fg-3">{l}</div>
                <div className="text-2xl font-semibold mt-1" style={{ color: c }}>{v}</div>
              </div>
            ))}
          </div>
          <div className="mt-3 card p-4 max-w-lg grid gap-2.5">
            {[["Website relaunch", 72], ["Mobile app v2", 45], ["Q1 launch", 28]].map(([n, v]) => (
              <div key={n} className="flex items-center gap-3 text-[13px]">
                <span className="w-32 truncate text-fg-2">{n}</span>
                <div className="progress flex-1"><span style={{ width: `${v}%` }} /></div>
                <span className="w-9 text-right text-fg-3 text-xs">{v}%</span>
              </div>
            ))}
          </div>
        </div>
        <div className="relative text-fg-3 text-xs tracking-wide">Workers · D1 · Durable Objects · R2 · Queues · Workflows · Workers AI · Vectorize</div>
      </div>
      {children}
    </div>
  );
}

export function AuthPage({ mode }: { mode: "login" | "signup" }) {
  const { refreshMe, config, me } = useApp();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [token, setToken] = useState("");
  const [turnstileKey, setTurnstileKey] = useState(0);
  const onToken = useCallback((t: string) => setToken(t), []);
  const needsToken = mode === "signup" && !!config?.turnstileSiteKey;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const next = params.get("next") || "/";
  const invite = params.get("invite") ?? undefined;
  // the connector sign-in page is served by the Worker, not by a route in this app
  const goNext = useCallback(() => (next.startsWith("/oauth/") ? window.location.replace(next) : nav(next, { replace: true })), [next, nav]);

  useEffect(() => {
    if (me) goNext();
  }, [me, goNext]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (needsToken && !token) {
      setError("Please complete the verification check.");
      return;
    }
    setBusy(true);
    try {
      if (mode === "signup") await api.post("/auth/signup", { email, password, name, invite, turnstileToken: token || undefined });
      else await api.post("/auth/login", { email, password });
      await refreshMe();
      goNext();
    } catch (err) {
      setError((err as Error).message);
      if (needsToken) {
        // tokens are single-use: get a fresh challenge
        setToken("");
        setTurnstileKey((k) => k + 1);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell>
      <div className="flex-1 flex items-center justify-center p-6">
        <form onSubmit={submit} className="w-full max-w-sm">
          <div className="lg:hidden mb-8"><Logo /></div>
          <h2 className="text-2xl font-bold mb-1">{mode === "login" ? "Log in to your account" : "Create your account"}</h2>
          <p className="text-fg-2 mb-6">{mode === "login" ? "Welcome back 👋" : invite ? "You've been invited to join a workspace." : "Free, fast, and yours."}</p>
          {mode === "signup" && (
            <label className="label">Full name<input required className="input mt-1 mb-3" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} /></label>
          )}
          <label className="label">Email<input required type="email" className="input mt-1 mb-3" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          {mode === "login" && <Link to={`/forgot${email ? `?email=${encodeURIComponent(email)}` : ""}`} className="float-right text-xs text-primary mt-0.5">Forgot password?</Link>}
          <label className="label">Password<input required type="password" minLength={mode === "signup" ? 8 : 1} className="input mt-1 mb-3" autoComplete={mode === "login" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          {needsToken && <Turnstile key={turnstileKey} siteKey={config!.turnstileSiteKey!} onToken={onToken} action="signup" />}
          {error && <div className="text-danger text-sm mb-3">{error}</div>}
          <button className="btn-primary w-full h-10" disabled={busy}>{busy ? <Spinner size={16} className="text-white" /> : mode === "login" ? "Log in" : "Sign up"}</button>
          <p className="text-sm text-fg-2 mt-5 text-center">
            {mode === "login" ? (
              <>Don't have an account? <Link className="text-primary" to={`/signup${params.toString() ? "?" + params : ""}`}>Sign up</Link></>
            ) : (
              <>Already have an account? <Link className="text-primary" to={`/login${params.toString() ? "?" + params : ""}`}>Log in</Link></>
            )}
          </p>
        </form>
      </div>
    </AuthShell>
  );
}

export function InvitePage() {
  const { token } = useParams();
  const { me, loading, refreshWorkspaces, setWorkspaceId } = useApp();
  const nav = useNavigate();
  const [info, setInfo] = useState<{ valid: boolean; workspaceName?: string; inviter?: string } | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    api.get<{ valid: boolean; workspaceName?: string; inviter?: string }>(`/auth/invites/${token}`).then(setInfo).catch(() => setInfo({ valid: false }));
  }, [token]);
  if (loading || !info) return <div className="h-full flex items-center justify-center"><Spinner /></div>;
  if (!info.valid) return <div className="h-full flex items-center justify-center text-fg-2">This invite link has expired or is invalid.</div>;
  return (
    <div className="h-full flex items-center justify-center p-6">
      <div className="card p-8 max-w-md w-full text-center">
        <Logo />
        <h2 className="text-xl font-bold mt-6">{info.inviter} invited you to “{info.workspaceName}”</h2>
        {err && <p className="text-danger mt-2">{err}</p>}
        {me ? (
          <button
            className="btn-primary mt-6 w-full"
            onClick={async () => {
              try {
                const r = await api.post<{ workspaceId: string }>(`/auth/invites/${token}/accept`);
                await refreshWorkspaces();
                setWorkspaceId(r.workspaceId);
                nav("/");
              } catch (e) {
                setErr((e as Error).message);
              }
            }}
          >
            Join workspace
          </button>
        ) : (
          <div className="flex gap-2 mt-6">
            <Link className="btn-primary flex-1" to={`/signup?invite=${token}&next=/`}>Sign up</Link>
            <Link className="btn-outline flex-1" to={`/login?next=/invite/${token}`}>Log in</Link>
          </div>
        )}
      </div>
    </div>
  );
}

export function ForgotPage() {
  const { config } = useApp();
  const [params] = useSearchParams();
  const [email, setEmail] = useState(params.get("email") ?? "");
  const [token, setToken] = useState("");
  const [turnstileKey, setTurnstileKey] = useState(0);
  const onToken = useCallback((t: string) => setToken(t), []);
  const needsToken = !!config?.turnstileSiteKey;
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (needsToken && !token) return setError("Please complete the verification check.");
    setBusy(true);
    try {
      await api.post("/auth/forgot", { email, turnstileToken: token || undefined });
      setSent(true);
    } catch (err) {
      setError((err as Error).message);
      if (needsToken) {
        setToken("");
        setTurnstileKey((k) => k + 1);
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthShell>
      <div className="flex-1 flex items-center justify-center p-6">
        {sent ? (
          <div className="w-full max-w-sm">
            <div className="lg:hidden mb-8"><Logo /></div>
            <h2 className="text-2xl font-bold mb-2">Check your inbox</h2>
            <p className="text-fg-2">If an account exists for <span className="text-fg font-medium">{email}</span>, we've sent it a link to choose a new password. The link expires in 1 hour.</p>
            <p className="text-sm text-fg-3 mt-4">Nothing after a few minutes? Check spam, or <button className="text-primary" onClick={() => { setSent(false); setToken(""); setTurnstileKey((k) => k + 1); }}>try again</button>.</p>
            <Link to="/login" className="btn-outline w-full h-10 mt-6">Back to log in</Link>
          </div>
        ) : (
          <form onSubmit={submit} className="w-full max-w-sm">
            <div className="lg:hidden mb-8"><Logo /></div>
            <h2 className="text-2xl font-bold mb-1">Reset your password</h2>
            <p className="text-fg-2 mb-6">Enter your account's email and we'll send you a reset link.</p>
            <label className="label">Email<input required type="email" className="input mt-1 mb-3" autoComplete="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} /></label>
            {needsToken && <Turnstile key={turnstileKey} siteKey={config!.turnstileSiteKey!} onToken={onToken} action="forgot" />}
            {error && <div className="text-danger text-sm mb-3">{error}</div>}
            <button className="btn-primary w-full h-10" disabled={busy}>{busy ? <Spinner size={16} className="text-white" /> : "Send reset link"}</button>
            <p className="text-sm text-fg-2 mt-5 text-center">Remembered it? <Link className="text-primary" to="/login">Log in</Link></p>
          </form>
        )}
      </div>
    </AuthShell>
  );
}

export function ResetPage() {
  const { refreshMe } = useApp();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (password !== confirm) return setError("The two passwords don't match.");
    setBusy(true);
    try {
      await api.post("/auth/reset", { token, password });
      await refreshMe();
      nav("/", { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthShell>
      <div className="flex-1 flex items-center justify-center p-6">
        <form onSubmit={submit} className="w-full max-w-sm">
          <div className="lg:hidden mb-8"><Logo /></div>
          <h2 className="text-2xl font-bold mb-1">Choose a new password</h2>
          <p className="text-fg-2 mb-6">At least 8 characters. Other devices will be signed out.</p>
          {!token ? (
            <p className="text-danger text-sm">This link is missing its reset code. <Link className="text-primary" to="/forgot">Ask for a new link</Link>.</p>
          ) : (
            <>
              <label className="label">New password<input required type="password" minLength={8} className="input mt-1 mb-3" autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} /></label>
              <label className="label">Confirm new password<input required type="password" minLength={8} className="input mt-1 mb-3" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label>
              {error && <div className="text-danger text-sm mb-3">{error} {/expired|invalid/i.test(error) && <Link className="text-primary" to="/forgot">Get a new link</Link>}</div>}
              <button className="btn-primary w-full h-10" disabled={busy}>{busy ? <Spinner size={16} className="text-white" /> : "Save and log in"}</button>
            </>
          )}
        </form>
      </div>
    </AuthShell>
  );
}
