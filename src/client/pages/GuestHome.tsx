// Home for guests: the boards shared with them, and what they've been asked to do.
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ArrowRight } from "lucide-react";
import type { Column, Item } from "../../shared/types";
import { api } from "../lib/api";
import { useApp } from "../lib/app";
import { useOnResume } from "../lib/pwa";
import { timeAgo } from "../lib/util";
import { EmptyState, Spinner } from "../components/ui";
import { dueOf, isDone } from "./Home";

export function GuestHome() {
  const { workspace, tree, me } = useApp();
  const [work, setWork] = useState<{ items: (Item & { board_name: string })[]; columns: Column[] }>({ items: [], columns: [] });
  const load = () => void api.get<typeof work>("/my-work").then(setWork).catch(() => undefined);
  useEffect(load, [workspace?.id]);
  useOnResume(load);
  const boards = tree?.boards ?? [];
  const mine = work.items
    .filter((i) => boards.some((b) => b.id === i.board_id) && !isDone(i, work.columns))
    .map((i) => ({ ...i, due: dueOf(i, work.columns) }))
    .sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999"));
  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-[960px] mx-auto px-4 sm:px-8 py-8">
        <h1 className="text-2xl font-semibold">Hello, {me?.name.split(" ")[0]}</h1>
        <p className="text-fg-3 text-sm mt-1 mb-6">Shared with you by {workspace?.name}</p>
        {!tree ? (
          <Spinner />
        ) : !boards.length ? (
          <EmptyState icon="📭" title="Nothing shared with you right now">Boards appear here as soon as someone shares one with you.</EmptyState>
        ) : (
          <div className="grid sm:grid-cols-2 gap-3">
            {boards.map((b) => (
              <Link key={b.id} to={`/boards/${b.id}`} className="card flex items-center gap-3 p-4 hover:border-primary/50 transition-colors">
                <span className="text-2xl">{b.icon ?? "📋"}</span>
                <span className="flex-1 min-w-0">
                  <span className="block font-medium truncate">{b.name}</span>
                  <span className="block text-xs text-fg-3">Updated {timeAgo(b.updated_at)}</span>
                </span>
                <ArrowRight size={16} className="text-fg-3" />
              </Link>
            ))}
          </div>
        )}
        {mine.length > 0 && (
          <>
            <h2 className="font-semibold mt-8 mb-2">Waiting for you</h2>
            <div className="card divide-y divide-line-soft">
              {mine.slice(0, 20).map((i) => (
                <Link key={i.id} to={`/boards/${i.board_id}?item=${i.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-hover text-sm">
                  <span className="flex-1 min-w-0 truncate">{i.name}</span>
                  <span className="text-fg-3 text-xs truncate max-w-[40%]">{i.board_name}</span>
                  {i.due && <span className="text-xs text-fg-2 shrink-0">{new Date(i.due + "T00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>}
                </Link>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
