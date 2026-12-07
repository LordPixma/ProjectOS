import type { Item, View, ViewSettings } from "../../shared/types";

/**
 * Contract every board view implements.
 * Views read the board via `useBoardCtx()` (src/client/lib/board.tsx) and render values with
 * `<Cell item column env={useCellEnv()} />` (src/client/cells). Mutations go through `useBoardCtx().actions`.
 */
export interface ViewProps {
  /** The persisted view (type + settings). */
  view: View;
  /** Top-level items after the board toolbar's search/filter/sort/person filter. Subitems via derived.subitemsOf(id). */
  items: Item[];
  /** Open the item side panel (updates, files, activity). */
  openItem: (id: string) => void;
  /** Persist a partial settings change on this view (e.g. which date column a calendar uses). */
  /** Merged into the view settings server-side; pass `null` (not undefined) to clear a key. */
  updateSettings: (s: Partial<ViewSettings>) => void;
}
