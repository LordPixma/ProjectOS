// Inbox: notifications (mentions, assignments, replies, reminders, automations), live.
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { Bell, CheckCheck, Trash2, AtSign, UserPlus, MessageSquare, Clock, Workflow, Mail, Smile } from "lucide-react";
import type { Notification } from "../../shared/types";
import { useApp } from "../lib/app";
import { api } from "../lib/api";
import { PushSuggestion } from "../components/PushSettings";
import { useOnResume } from "../lib/pwa";
import { toastError } from "../lib/toast";
import { cn, timeAgo } from "../lib/util";
import { Avatar, EmptyState, Spinner, Tabs } from "../components/ui";

type N = Notification & { board_name?: string; item_name?: string };
const ICON: Record<string, React.ReactNode> = {
  mention: <AtSign size={13} />,
  assigned: <UserPlus size={13} />,
  reply: <MessageSquare size={13} />,
  due: <Clock size={13} />,
  automation: <Workflow size={13} />,
  invite: <Mail size={13} />,
  reaction: <Smile size={13} />,
};

export default function Inbox() {
  const { setUnread, userById } = useApp();
  const nav = useNavigate();
  const [list, setList] = useState<N[] | null>(null);
  const [tab, setTab] = useState<"all" | "unread" | "mentions">("all");
  const load = () =>
    api.get<{ notifications: N[]; unread: number }>("/notifications").then((r) => {
      setList(r.notifications);
      setUnread(r.unread);
    }).catch(toastError);
  useEffect(() => {
    load();
    const on = () => load();
    window.addEventListener("dw:notification", on);
    return () => window.removeEventListener("dw:notification", on);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useOnResume(load);

  const mark = async (ids: string[] | "all", unread = false) => {
    setList((l) => l?.map((n) => (ids === "all" || ids.includes(n.id) ? { ...n, read_at: unread ? null : Date.now() } : n)) ?? l);
    await api.post("/notifications/read", ids === "all" ? { all: true } : { ids, unread }).catch(toastError);
    load();
  };
  const open = (n: N) => {
    if (!n.read_at) mark([n.id]);
    if (n.board_id) nav(`/boards/${n.board_id}${n.item_id ? `?item=${n.item_id}` : ""}`);
    else if (n.type === "invite") nav("/");
  };

  const shown = (list ?? []).filter((n) => (tab === "unread" ? !n.read_at : tab === "mentions" ? n.type === "mention" : true));
  const unreadCount = list?.filter((n) => !n.read_at).length ?? 0;

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-[860px] mx-auto px-4 sm:px-8 py-8">
        <div className="flex items-center gap-3 mb-4">
          <h1 className="text-2xl font-semibold flex-1">Inbox</h1>
          <button className="btn-outline" disabled={!unreadCount} onClick={() => mark("all")}><CheckCheck size={15} /> Mark all as read</button>
        </div>
        <PushSuggestion />
        <Tabs className="mb-4" value={tab} onChange={setTab} tabs={[{ id: "all", label: "All" }, { id: "unread", label: "Unread", count: unreadCount || undefined }, { id: "mentions", label: "I was mentioned" }]} />
        {!list ? (
          <div className="flex justify-center py-10"><Spinner /></div>
        ) : shown.length === 0 ? (
          <EmptyState icon={<Bell size={36} />} title={tab === "unread" ? "You're all caught up" : "No notifications"}>
            Mentions, assignments, replies and due-date reminders show up here in real time.
          </EmptyState>
        ) : (
          <div className="card divide-y divide-line-soft">
            {shown.map((n) => {
              const actor = userById(n.actor_id);
              return (
                <div key={n.id} className={cn("flex gap-3 px-4 py-3 group cursor-pointer hover:bg-surface-2", !n.read_at && "bg-primary-soft/40")} onClick={() => open(n)}>
                  <div className="relative shrink-0 self-start">
                    <Avatar user={actor ?? { name: "⚙" }} size={36} />
                    <span className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-primary text-white flex items-center justify-center border-2 border-surface">{ICON[n.type] ?? <Bell size={11} />}</span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm">{n.text}</div>
                    <div className="text-xs text-fg-3 mt-0.5">{n.board_name && <>{n.board_name} · </>}{timeAgo(n.created_at)}</div>
                  </div>
                  {!n.read_at && <span className="w-2 h-2 rounded-full bg-primary mt-2 shrink-0" />}
                  <div className="flex gap-1 opacity-0 group-hover:opacity-100 shrink-0" onClick={(e) => e.stopPropagation()}>
                    <button className="icon-btn w-7 h-7" title={n.read_at ? "Mark unread" : "Mark read"} onClick={() => mark([n.id], !!n.read_at)}><CheckCheck size={14} /></button>
                    <button className="icon-btn w-7 h-7" title="Delete" onClick={async () => { setList((l) => l?.filter((x) => x.id !== n.id) ?? l); await api.del(`/notifications/${n.id}`).catch(toastError); }}><Trash2 size={14} /></button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
