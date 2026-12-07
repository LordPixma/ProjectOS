// Chart view: visualise the (already filtered) board items as a bar / pie / donut / line chart,
// grouped by any groupable column (or by group), measuring item count or sum/avg of a number.
import { useMemo, type ReactNode } from "react";
import { BarChart3, ChartLine, ChartPie, ChevronDown, Donut, Layers, Check } from "lucide-react";
import type { Column, ViewSettings } from "../../shared/types";
import type { ViewProps } from "./types";
import { useBoardCtx } from "../lib/board";
import { cn } from "../lib/util";
import { Dropdown, EmptyState, Icon, MenuDivider, MenuItem, MenuLabel } from "../components/ui";
import { COLUMN_TYPE_MAP } from "../../shared/columns";
import {
  BarChart, LineChart, PieChart, Swatch, aggregate, aggregateStacked, columnFormatter, groupableColumns, numericColumns, seriesPalette, useIsDark,
  type Agg, type Datum,
} from "../components/charts";

type ChartType = NonNullable<ViewSettings["chart"]>["type"];
type ChartSettings = NonNullable<ViewSettings["chart"]>;

const TYPES: { type: ChartType; label: string; icon: typeof BarChart3 }[] = [
  { type: "bar", label: "Bar", icon: BarChart3 },
  { type: "pie", label: "Pie", icon: ChartPie },
  { type: "donut", label: "Donut", icon: Donut },
  { type: "line", label: "Line", icon: ChartLine },
];

const AGG_LABEL: Record<Agg, string> = { count: "Count", sum: "Sum", avg: "Average", min: "Min", max: "Max" };

export default function ChartView(props: ViewProps) {
  const { derived } = useBoardCtx();
  const { columns, groups, users, ctx } = derived;
  const dark = useIsDark();

  const xCols = useMemo(() => groupableColumns(columns), [columns]);
  const yCols = useMemo(() => numericColumns(columns), [columns]);

  const saved = props.view.settings.chart;
  const chart: ChartSettings = {
    type: saved?.type ?? "bar",
    xColumnId: saved?.xColumnId && (saved.xColumnId === "group" || xCols.some((c) => c.id === saved.xColumnId)) ? saved.xColumnId : xCols.find((c) => c.type === "status")?.id ?? "group",
    yColumnId: saved?.yColumnId && yCols.some((c) => c.id === saved.yColumnId) ? saved.yColumnId : undefined,
    agg: saved?.yColumnId ? saved.agg ?? "sum" : "count",
  };
  const stackRaw = props.view.settings.chartStackBy as string | undefined;
  const stackBy = chart.type === "bar" && stackRaw && stackRaw !== chart.xColumnId && (stackRaw === "group" || xCols.some((c) => c.id === stackRaw)) ? stackRaw : undefined;

  const save = (p: Partial<ChartSettings>) => props.updateSettings({ chart: { ...chart, ...p } });

  const xName = (id: string) => (id === "group" ? "Group" : columns.find((c) => c.id === id)?.title ?? "—");
  const yCol = yCols.find((c) => c.id === chart.yColumnId);
  const agg: Agg = chart.yColumnId ? chart.agg ?? "sum" : "count";
  const fmt = columnFormatter(yCol, agg);
  const measure = yCol ? `${AGG_LABEL[agg]} of ${yCol.title}` : "Item count";
  const aggOpts = { groups, users, ctx };

  const { data, series } = useMemo(() => {
    if (stackBy) return aggregateStacked(props.items, columns, chart.xColumnId, stackBy, chart.yColumnId, agg, aggOpts);
    return { data: aggregate(props.items, columns, chart.xColumnId, chart.yColumnId, agg, aggOpts), series: undefined };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.items, columns, groups, users, chart.xColumnId, chart.yColumnId, agg, stackBy]);

  const title = `${measure} by ${xName(chart.xColumnId)}${stackBy ? `, stacked by ${xName(stackBy)}` : ""}`;
  const total = data.reduce((s, d) => s + d.value, 0);
  const pal = seriesPalette(dark);

  return (
    <div className="h-full overflow-auto px-6 py-4">
      {/* toolbar: one row of controls above the chart */}
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <div className="inline-flex rounded-lg border border-line p-0.5 bg-surface" role="radiogroup" aria-label="Chart type">
          {TYPES.map((t) => (
            <button
              key={t.type}
              role="radio"
              aria-checked={chart.type === t.type}
              className={cn("inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-sm transition-colors", chart.type === t.type ? "bg-primary-soft text-primary font-medium" : "text-fg-2 hover:bg-hover")}
              onClick={() => save({ type: t.type })}
            >
              <t.icon size={15} />
              {t.label}
            </button>
          ))}
        </div>

        <ColumnPicker
          prefix="X-axis"
          value={chart.xColumnId}
          display={xName(chart.xColumnId)}
          columns={xCols}
          includeGroup
          onPick={(id) => save({ xColumnId: id })}
        />

        <Dropdown
          width={240}
          trigger={({ toggle, ref }) => (
            <button ref={ref} className="btn-outline" onClick={toggle}>
              <span className="text-fg-3">Y-axis</span>
              <span className="font-medium">{measure}</span>
              <ChevronDown size={14} className="text-fg-3" />
            </button>
          )}
        >
          {(close) => (
            <div className="menu max-h-[360px] overflow-auto">
              <MenuItem icon={<Icon name="Hash" size={14} />} active={!chart.yColumnId} onClick={() => { save({ yColumnId: undefined, agg: "count" }); close(); }}>
                Count items
              </MenuItem>
              {yCols.length > 0 && <MenuDivider />}
              {yCols.map((c) => (
                <div key={c.id}>
                  <MenuLabel>{c.title}</MenuLabel>
                  {(["sum", "avg"] as const).map((a) => (
                    <MenuItem key={a} icon={<Icon name={COLUMN_TYPE_MAP[c.type]?.icon ?? "Hash"} size={14} />} active={chart.yColumnId === c.id && agg === a} onClick={() => { save({ yColumnId: c.id, agg: a }); close(); }}>
                      {AGG_LABEL[a]} of {c.title}
                    </MenuItem>
                  ))}
                </div>
              ))}
              {yCols.length === 0 && <div className="px-3 py-2 text-xs text-fg-3">Add a Numbers or Formula column to chart sums and averages.</div>}
            </div>
          )}
        </Dropdown>

        {chart.type === "bar" && (
          <ColumnPicker
            prefix={<Layers size={14} className="text-fg-3" />}
            value={stackBy ?? ""}
            display={stackBy ? `Stack by ${xName(stackBy)}` : "Stack"}
            columns={xCols.filter((c) => c.id !== chart.xColumnId)}
            includeGroup={chart.xColumnId !== "group"}
            allowNone="No stacking"
            onPick={(id) => props.updateSettings({ chartStackBy: id || undefined })}
          />
        )}
      </div>

      {props.items.length === 0 || data.length === 0 ? (
        <div className="card">
          <EmptyState icon="📊" title="Nothing to chart yet">
            {props.items.length === 0 ? "No items match the current filters." : `None of the items have a value for ${xName(chart.xColumnId)}.`}
          </EmptyState>
        </div>
      ) : (
        <>
          <section className="card p-5" aria-label={title}>
            <div className="flex items-baseline justify-between gap-4 mb-3">
              <h3 className="font-semibold text-fg truncate">{title}</h3>
              <span className="text-xs text-fg-3 shrink-0">
                {props.items.length} item{props.items.length === 1 ? "" : "s"}
              </span>
            </div>
            <div className="h-[min(56vh,480px)] min-h-[280px]">
              {chart.type === "bar" && <BarChart data={data} series={series} format={fmt} ariaLabel={title} />}
              {chart.type === "line" && <LineChart data={data} format={fmt} ariaLabel={title} />}
              {(chart.type === "pie" || chart.type === "donut") && <PieChart data={data} donut={chart.type === "donut"} format={fmt} ariaLabel={title} centerLabel={yCol ? AGG_LABEL[agg] : "Items"} />}
            </div>
          </section>

          <DataTable data={data} series={series} fmt={fmt} total={agg === "avg" ? null : total} measure={measure} xLabel={xName(chart.xColumnId)} fallback={chart.type === "bar" || chart.type === "line" ? pal[0]! : undefined} paletteFor={pal} />
        </>
      )}
    </div>
  );
}

function ColumnPicker({
  prefix,
  value,
  display,
  columns,
  includeGroup,
  allowNone,
  onPick,
}: {
  prefix: ReactNode;
  value: string;
  display: string;
  columns: Column[];
  includeGroup?: boolean;
  allowNone?: string;
  onPick: (id: string) => void;
}) {
  return (
    <Dropdown
      width={230}
      trigger={({ toggle, ref }) => (
        <button ref={ref} className="btn-outline" onClick={toggle}>
          {typeof prefix === "string" ? <span className="text-fg-3">{prefix}</span> : prefix}
          <span className="font-medium max-w-[180px] truncate">{display}</span>
          <ChevronDown size={14} className="text-fg-3" />
        </button>
      )}
    >
      {(close) => (
        <div className="menu max-h-[360px] overflow-auto">
          {allowNone && (
            <MenuItem active={!value} onClick={() => { onPick(""); close(); }}>
              {allowNone}
            </MenuItem>
          )}
          {includeGroup && (
            <MenuItem icon={<Icon name="Rows3" size={14} />} active={value === "group"} onClick={() => { onPick("group"); close(); }}>
              Group
            </MenuItem>
          )}
          {columns.map((c) => (
            <MenuItem key={c.id} icon={<Icon name={COLUMN_TYPE_MAP[c.type]?.icon ?? "Square"} size={14} />} active={value === c.id} onClick={() => { onPick(c.id); close(); }}>
              <span className="flex items-center justify-between gap-2">
                {c.title}
                {value === c.id && <Check size={14} className="text-primary" />}
              </span>
            </MenuItem>
          ))}
        </div>
      )}
    </Dropdown>
  );
}

/** The table view of the chart: every value, so nothing depends on colour or hover. */
function DataTable({
  data,
  series,
  fmt,
  total,
  measure,
  xLabel,
  fallback,
  paletteFor,
}: {
  data: Datum[];
  series?: { key: string; label: string; color?: string }[];
  fmt: (n: number) => string;
  total: number | null;
  measure: string;
  xLabel: string;
  fallback?: string;
  paletteFor: string[];
}) {
  // mirror the chart's colour assignment for un-coloured buckets (fixed slot order)
  let slot = 0;
  const colorOf = (d: { color?: string }) => d.color ?? fallback ?? paletteFor[Math.min(slot++, paletteFor.length - 1)]!;
  let sslot = 0;
  const sColors = (series ?? []).map((s) => s.color ?? paletteFor[Math.min(sslot++, paletteFor.length - 1)]!);
  return (
    <section className="card mt-4 overflow-hidden" aria-label="Chart data">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-surface-2 text-fg-2 text-xs">
              <th className="text-left font-medium px-4 py-2">{xLabel}</th>
              {series?.map((s, i) => (
                <th key={s.key} className="text-right font-medium px-3 py-2 whitespace-nowrap">
                  <span className="inline-flex items-center gap-1.5">
                    <Swatch color={sColors[i]!} />
                    {s.label}
                  </span>
                </th>
              ))}
              <th className="text-right font-medium px-4 py-2">{measure}</th>
              {total !== null && <th className="text-right font-medium px-4 py-2 w-24">Share</th>}
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.key ?? d.label} className="border-t border-line-soft">
                <td className="px-4 py-2">
                  <span className="inline-flex items-center gap-2">
                    <Swatch color={colorOf(d)} />
                    {d.label}
                  </span>
                </td>
                {series?.map((s) => (
                  <td key={s.key} className="px-3 py-2 text-right tabular-nums text-fg-2">
                    {d.parts?.[s.key] ? fmt(d.parts[s.key]!) : "–"}
                  </td>
                ))}
                <td className="px-4 py-2 text-right tabular-nums font-medium">{fmt(d.value)}</td>
                {total !== null && <td className="px-4 py-2 text-right tabular-nums text-fg-2">{total ? `${Math.round((d.value / total) * 100)}%` : "–"}</td>}
              </tr>
            ))}
          </tbody>
          {total !== null && data.length > 1 && (
            <tfoot>
              <tr className="border-t border-line bg-surface-2">
                <td className="px-4 py-2 font-medium">Total</td>
                {series?.map((s) => (
                  <td key={s.key} className="px-3 py-2 text-right tabular-nums text-fg-2">
                    {fmt(data.reduce((sum, d) => sum + (d.parts?.[s.key] ?? 0), 0))}
                  </td>
                ))}
                <td className="px-4 py-2 text-right tabular-nums font-semibold">{fmt(total)}</td>
                <td className="px-4 py-2 text-right text-fg-2">100%</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </section>
  );
}
