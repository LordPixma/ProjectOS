// Global app state: session, workspaces, sidebar tree, members, notifications.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { NotificationPrefs } from "../../shared/prefs";
import type { BoardSummary, Dashboard, Doc, Folder, Member, Notification, Team, User, Workspace } from "../../shared/types";
import { api, ApiError } from "./api";
import { useNavigate } from "react-router";
import { forgetAll, startOutbox } from "./offline";
import { serviceWorker, useOnResume } from "./pwa";
import { removeDevice, syncDevice } from "./push";
import { useRoom } from "./realtime";
import { toast } from "./toast";

export interface Me extends User {
  settings: NotificationPrefs & { theme?: "light" | "dark" | "system"; [k: string]: unknown };
}

export interface Tree {
  role: string;
  folders: Folder[];
  boards: BoardSummary[];
  docs: Pick<Doc, "id" | "workspace_id" | "folder_id" | "title" | "icon" | "position" | "updated_at">[];
  dashboards: Dashboard[];
  favorites: { target_type: string; target_id: string }[];
}

interface AppCtx {
  me: Me | null;
  loading: boolean;
  /** the server didn't answer, so we don't know whether you're signed in */
  unreachable: boolean;
  config: { appName: string; turnstileSiteKey: string | null; accessEnabled: boolean; emailEnabled: boolean; pushKey: string | null } | null;
  workspaces: Workspace[];
  workspace: Workspace | null;
  setWorkspaceId: (id: string) => void;
  tree: Tree | null;
  /** a guest in this workspace: sees only the boards shared with them */
  guest: boolean;
  members: Member[];
  teams: Team[];
  unread: number;
  /** personal realtime channel is connected (drives the "Live sync" indicator) */
  live: boolean;
  setUnread: (n: number) => void;
  refreshMe: () => Promise<void>;
  refreshWorkspaces: () => Promise<void>;
  refreshTree: () => Promise<void>;
  refreshMembers: () => Promise<void>;
  logout: () => Promise<void>;
  isFavorite: (type: string, id: string) => boolean;
  toggleFavorite: (type: "board" | "doc" | "dashboard", id: string) => Promise<void>;
  userById: (id: string | null | undefined) => Member | undefined;
}

const Ctx = createContext<AppCtx | null>(null);

export function useApp() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useApp outside provider");
  return c;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [unreachable, setUnreachable] = useState(false);
  const [config, setConfig] = useState<AppCtx["config"]>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [wsId, setWsId] = useState<string | null>(() => localStorage.getItem("dw:ws"));
  const [tree, setTree] = useState<Tree | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [unread, setUnread] = useState(0);

  const refreshMe = useCallback(async () => {
    try {
      setMe((await api.get<{ user: Me | null }>("/auth/me")).user);
      setUnreachable(false);
    } catch (e) {
      // Without an answer we don't know, so don't treat it as signed out.
      if (e instanceof ApiError && e.temporary) setUnreachable(true);
      else setMe(null);
    }
  }, []);

  useEffect(() => {
    Promise.all([refreshMe(), api.get<AppCtx["config"]>("/auth/config").then(setConfig).catch(() => undefined)]).finally(() => setLoading(false));
    const onUnauth = () => setMe(null);
    window.addEventListener("dw:unauthorized", onUnauth);
    return () => window.removeEventListener("dw:unauthorized", onUnauth);
  }, [refreshMe]);

  const refreshUnread = useCallback(() => api.get<{ unread: number }>("/notifications?unread=1").then((r) => setUnread(r.unread)).catch(() => undefined), []);

  const refreshWorkspaces = useCallback(async () => {
    const list = await api.get<Workspace[]>("/workspaces");
    setWorkspaces(list);
    setWsId((cur) => (cur && list.some((w) => w.id === cur) ? cur : list[0]?.id ?? null));
  }, []);

  useEffect(() => {
    if (me) {
      refreshWorkspaces().catch(() => undefined);
      refreshUnread();
    }
  }, [me, refreshWorkspaces, refreshUnread]);

  // Unread count on the installed app's icon, where the device supports it
  useEffect(() => {
    if ("setAppBadge" in navigator) (me ? navigator.setAppBadge(unread) : navigator.clearAppBadge()).catch(() => undefined);
  }, [me, unread]);

  const refreshTree = useCallback(async () => {
    if (!wsId) return;
    setTree(await api.get<Tree>(`/workspaces/${wsId}/tree`));
  }, [wsId]);

  const refreshMembers = useCallback(async () => {
    if (!wsId) return;
    const r = await api.get<{ members: Member[]; teams: Team[] }>(`/workspaces/${wsId}/members`);
    setMembers(r.members);
    setTeams(r.teams);
  }, [wsId]);

  useEffect(() => {
    if (!me || !wsId) return;
    localStorage.setItem("dw:ws", wsId);
    refreshTree().catch(() => undefined);
    refreshMembers().catch(() => undefined);
  }, [me, wsId, refreshTree, refreshMembers]);

  useEffect(() => startOutbox(me?.id ?? "", api.request), [me?.id]);

  // Push notifications: keep this device's subscription current, and open what a tapped notification points to.
  const nav = useNavigate();
  useEffect(() => {
    if (me?.id && config?.pushKey) void syncDevice(me.id, config.pushKey);
  }, [me?.id, config?.pushKey]);
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const on = (e: MessageEvent<{ open?: string }>) => {
      if (!e.data?.open) return;
      nav(e.data.open);
      void refreshUnread();
    };
    navigator.serviceWorker.addEventListener("message", on);
    return () => navigator.serviceWorker.removeEventListener("message", on);
  }, [nav, refreshUnread]);
  useEffect(() => {
    if (me && unread === 0) void serviceWorker().then(async (r) => (await r?.getNotifications())?.forEach((n) => n.close()));
  }, [me, unread]);

  useOnResume(() => {
    if (!me) return void refreshMe();
    refreshWorkspaces().catch(() => undefined);
    refreshTree().catch(() => undefined);
    refreshMembers().catch(() => undefined);
    refreshUnread();
  });

  // Theme
  useEffect(() => {
    const pref = me?.settings?.theme ?? (JSON.parse(localStorage.getItem("dw:theme") ?? '"dark"') as string);
    const system = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = pref === "dark" || (pref === "system" && system.matches);
      document.documentElement.classList.toggle("dark", dark);
      // colours the phone's status bar to match
      document.querySelector("meta[name=theme-color]")?.setAttribute("content", dark ? "#070b16" : "#eef2f9");
    };
    apply();
    system.addEventListener("change", apply);
    localStorage.setItem("dw:theme", JSON.stringify(pref));
    return () => system.removeEventListener("change", apply);
  }, [me?.settings?.theme]);

  // Personal realtime channel (notifications)
  const { connected: live } = useRoom(me ? "user" : null, (e) => {
    if (e.t === "notification") {
      const n = (e as unknown as { notification: Notification }).notification;
      setUnread((u) => u + 1);
      toast(n.text, { icon: "🔔" });
      window.dispatchEvent(new CustomEvent("dw:notification", { detail: n }));
    }
  });

  const workspace = useMemo(() => workspaces.find((w) => w.id === wsId) ?? null, [workspaces, wsId]);
  const userMap = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);

  const value: AppCtx = {
    me,
    loading,
    unreachable,
    config,
    workspaces,
    workspace,
    setWorkspaceId: setWsId,
    tree,
    guest: workspace?.role === "guest",
    members,
    teams,
    unread,
    live,
    setUnread,
    refreshMe,
    refreshWorkspaces,
    refreshTree,
    refreshMembers,
    logout: async () => {
      await removeDevice(); // the next person on this device mustn't get your notifications
      await api.post("/auth/logout");
      await forgetAll();
      setMe(null);
      setTree(null);
      setWorkspaces([]);
    },
    isFavorite: (type, id) => !!tree?.favorites.some((f) => f.target_type === type && f.target_id === id),
    toggleFavorite: async (type, id) => {
      const on = !tree?.favorites.some((f) => f.target_type === type && f.target_id === id);
      await api.post("/workspaces/favorites", { type, id, on });
      await refreshTree();
    },
    userById: (id) => (id ? userMap.get(id) : undefined),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
