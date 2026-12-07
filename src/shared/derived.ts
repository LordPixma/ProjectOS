// Values of computed columns (formula, progress, mirror) — evaluated on read, on both sides.
import type { Column, Item } from "./types";
import { statusLabel, valueToText, numericValue, type ValueContext } from "./columns";
import { computeFormula, type FVal } from "./formula";

export function computedValue(col: Column, item: Item, columns: Column[], ctx: ValueContext = {}): FVal {
  switch (col.type) {
    case "formula":
      return computeFormula(col, item, columns, { ...ctx, columns });
    case "progress": {
      const ids = col.settings.statusColumnIds?.length
        ? col.settings.statusColumnIds
        : columns.filter((c) => c.type === "status").map((c) => c.id);
      const cols = columns.filter((c) => ids.includes(c.id));
      if (!cols.length) return 0;
      const done = cols.filter((c) => statusLabel(c, item.vals[c.id])?.done).length;
      return (done / cols.length) * 100;
    }
    case "mirror": {
      const rel = col.settings.relationColumnId;
      const target = col.settings.mirrorColumnId;
      if (!rel || !target) return null;
      const ids = (item.vals[rel] as { ids?: string[] } | null)?.ids ?? [];
      const tcol = (ctx.relatedColumns ?? []).find((c) => c.id === target);
      const relItems = ids.map((id) => ctx.related?.[id]).filter(Boolean) as { name: string; vals: Record<string, unknown> }[];
      if (!tcol) return relItems.map((r) => r.name).join(", ");
      const asItems = relItems.map((r) => ({ ...item, name: r.name, vals: r.vals }) as Item);
      if (["numbers", "rating", "time_tracking"].includes(tcol.type)) {
        return asItems.reduce((s, it) => s + (numericValue(tcol, it.vals[tcol.id], it, ctx) ?? 0), 0);
      }
      return asItems.map((it) => valueToText(tcol, it.vals[tcol.id], it, ctx)).filter(Boolean).join(", ");
    }
    default:
      return null;
  }
}

/** Item vals with computed columns filled in — handy for sorting, filtering, export, AI. */
export function withComputed(item: Item, columns: Column[], ctx: ValueContext = {}): Item {
  const computed = columns.filter((c) => c.type === "formula" || c.type === "progress" || c.type === "mirror");
  if (!computed.length) return item;
  const vals = { ...item.vals };
  for (const c of computed) vals[c.id] = computedValue(c, item, columns, ctx);
  return { ...item, vals };
}
