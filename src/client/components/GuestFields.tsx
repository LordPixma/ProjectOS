// Choosing what a guest gets: which boards, and whether they may edit items.
import { useApp } from "../lib/app";
import { cn } from "../lib/util";

export interface GuestAccess {
  boardIds: string[];
  access: "viewer" | "editor";
}

export function AccessPicker({ value, onChange }: { value: GuestAccess["access"]; onChange: (v: GuestAccess["access"]) => void }) {
  return (
    <div className="grid sm:grid-cols-2 gap-2 mt-3" role="radiogroup" aria-label="What the guest can do">
      {([["viewer", "Can comment", "See the board, comment and reply"], ["editor", "Can edit items", "Also add and change items, and upload files"]] as const).map(([id, title, desc]) => (
        <button key={id} role="radio" aria-checked={value === id} className={cn("text-left rounded-xl border px-3 py-2", value === id ? "border-primary bg-selected" : "border-line hover:bg-hover")} onClick={() => onChange(id)}>
          <span className="block text-sm font-medium">{title}</span>
          <span className="block text-xs text-fg-3">{desc}</span>
        </button>
      ))}
    </div>
  );
}

export function GuestFields({ value, onChange }: { value: GuestAccess; onChange: (v: GuestAccess) => void }) {
  const { tree } = useApp();
  const boards = tree?.boards.filter((b) => !b.is_template) ?? [];
  const toggle = (id: string) => onChange({ ...value, boardIds: value.boardIds.includes(id) ? value.boardIds.filter((x) => x !== id) : [...value.boardIds, id] });
  return (
    <div className="mt-3">
      <div className="label">Boards they can open</div>
      <div className="border border-line-soft rounded-xl max-h-[200px] overflow-y-auto p-1">
        {boards.map((b) => (
          <label key={b.id} className="flex items-center gap-2 text-sm px-2 py-1.5 rounded-lg hover:bg-hover">
            <input type="checkbox" checked={value.boardIds.includes(b.id)} onChange={() => toggle(b.id)} />
            <span>{b.icon ?? "📋"}</span> <span className="truncate">{b.name}</span>
          </label>
        ))}
        {!boards.length && <div className="text-sm text-fg-3 p-2">Create a board first.</div>}
      </div>
      <AccessPicker value={value.access} onChange={(access) => onChange({ ...value, access })} />
    </div>
  );
}
