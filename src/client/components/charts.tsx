// Dependency-free SVG/HTML chart kit shared by the Chart view, dashboards and goals.
//
// Method (dataviz skill): thin marks, 4px rounded data-ends square at the baseline, 2px surface
// gaps between touching fills, recessive hairline grid, text always in text tokens (never the
// series colour), hover/focus tooltips on every mark, a legend whenever there are >= 2 series.
// Colour follows the entity: status labels, dropdown options, groups and people keep the colour
// they have on the board. Anything without an entity colour takes the validated categorical
// palette below in fixed order (never cycled — past 8 slices we fold into "Other").
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Column, ID, Item } from "../../shared/types";
import { numericValue, optionLabels, statusLabel, valueToText, type ValueContext } from "../../shared/columns";
import { withComputed } from "../../shared/derived";
import { cn, textOn } from "../lib/util";

// ---------------------------------------------------------------------------------------------
// Palette & theme
// ---------------------------------------------------------------------------------------------

/** Categorical slots, validated (validate_palette.js) against #ffffff (light) and #1f2240 (dark). */
const SERIES_LIGHT = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
const SERIES_DARK = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];
export const EMPTY_COLOR = "#c4c4c4";
export const OTHER_COLOR = "#9699a6";
export const MAX_SLICES = 8;

/** Tracks the `.dark` class on <html> so charts re-step their categorical colours. */
export function useIsDark() {
  const [dark, setDark] = useState(() => typeof document !== "undefined" && document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const el = document.documentElement;
    const mo = new MutationObserver(() => setDark(el.classList.contains("dark")));
    mo.observe(el, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, []);
  return dark;
}

export function seriesPalette(dark: boolean) {
  return dark ? SERIES_DARK : SERIES_LIGHT;
}

/** Fill in missing colours from the categorical palette in fixed order. */
function withColors<T extends { color?: string }>(data: T[], dark: boolean, single = false): (T & { color: string })[] {
  const pal = seriesPalette(dark);
  let slot = 0;
  return data.map((d) => ({ ...d, color: d.color ?? (single ? pal[0]! : pal[Math.min(slot++, pal.length - 1)]!) }));
}

// ---------------------------------------------------------------------------------------------
// Data shapes & formatting
// ---------------------------------------------------------------------------------------------

export interface Datum {
  label: string;
  value: number;
  color?: string;
  key?: string;
  /** Stacked bars: series key -> value. */
  parts?: Record<string, number>;
  /** Number of items that landed in this bucket (for tooltips/tables). */
  count?: number;
}

export interface StackSeries {
  key: string;
  label: string;
  color?: string;
}

export type Formatter = (n: number) => string;

/** Full numbers under 10,000, compact (12.9K / 4.2M) above. */
export function fmtCompact(n: number): string {
  if (!isFinite(n)) return "–";
  const a = Math.abs(n);
  if (a < 10000) return n.toLocaleString(undefined, { maximumFractionDigits: a < 10 ? 2 : a < 100 ? 1 : 0 });
  return new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

/** Formatter honouring a numbers column's unit/decimals. */
export function columnFormatter(col: Column | undefined, agg: Agg = "sum"): Formatter {
  if (!col || agg === "count") return fmtCompact;
  const unit = col.settings.unit ?? "";
  return (n) => {
    const s = fmtCompact(n);
    if (!unit) return s;
    return col.settings.unitPosition === "left" ? unit + s : `${s} ${unit}`;
  };
}

function pct(part: number, total: number) {
  if (!total) return "0%";
  const p = (part / total) * 100;
  return `${p < 1 && p > 0 ? p.toFixed(1) : Math.round(p)}%`;
}

/** Group everything past `max - 1` largest slices into a single "Other". */
export function foldOther(data: Datum[], max = MAX_SLICES): Datum[] {
  if (data.length <= max) return data;
  const keep = new Set([...data].sort((a, b) => b.value - a.value).slice(0, max - 1));
  const rest = data.filter((d) => !keep.has(d));
  return [
    ...data.filter((d) => keep.has(d)),
    { key: "__other", label: `Other (${rest.length})`, value: rest.reduce((s, d) => s + d.value, 0), count: rest.reduce((s, d) => s + (d.count ?? 0), 0), color: OTHER_COLOR },
  ];
}

function niceScale(min: number, max: number, count = 4) {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  if (hi === lo) return { lo: 0, hi: 1, ticks: [0, 1] };
  const raw = (hi - lo) / count;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / p;
  const step = (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
  const start = Math.floor(lo / step) * step;
  const end = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= end + step / 2; v += step) ticks.push(+v.toFixed(10));
  return { lo: start, hi: end, ticks };
}

const CHAR_W = 6.4; // approx width of an 11px sans glyph
/** Horizontal room an axis label wants (capped so long names truncate rather than thin out every tick). */
const labelNeed = (data: { label: string }[]) => Math.min(12, Math.max(3, ...data.map((d) => d.label.length))) * CHAR_W + 10;
function fit(label: string, px: number) {
  const max = Math.floor(px / CHAR_W);
  if (max <= 1) return "";
  return label.length <= max ? label : label.slice(0, Math.max(1, max - 1)) + "…";
}

// ---------------------------------------------------------------------------------------------
// Layout helpers
// ---------------------------------------------------------------------------------------------

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize({ w: Math.round(el.clientWidth), h: Math.round(el.clientHeight) });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

function Frame({ height, className, children, label }: { height?: number; className?: string; children: (s: { w: number; h: number }) => ReactNode; label?: string }) {
  const [ref, size] = useSize<HTMLDivElement>();
  return (
    <div ref={ref} className={cn("relative w-full min-w-0", height === undefined && "h-full min-h-0", className)} style={height !== undefined ? { height } : undefined} aria-label={label}>
      {size.w > 0 && size.h > 0 && children(size)}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Tooltip & legend
// ---------------------------------------------------------------------------------------------

export function Swatch({ color, className, round }: { color: string; className?: string; round?: boolean }) {
  return <span className={cn("inline-block w-2.5 h-2.5 shrink-0", round ? "rounded-full" : "rounded-[3px]", className)} style={{ background: color }} />;
}

function Tooltip({ x, y, width, children }: { x: number; y: number; width: number; children: ReactNode }) {
  const left = Math.max(70, Math.min(x, width - 70));
  return (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-20 bg-surface border border-line-soft shadow-pop rounded-lg px-2.5 py-1.5 text-xs text-fg whitespace-nowrap"
      style={{ left, top: y, transform: "translate(-50%, calc(-100% - 10px))" }}
    >
      {children}
    </div>
  );
}

function TipRow({ color, label, value, sub }: { color?: string; label: string; value: string; sub?: string }) {
  return (
    <div className="flex items-center gap-2">
      {color && <Swatch color={color} />}
      <span className="text-fg-2 max-w-[200px] truncate">{label}</span>
      <span className="ml-auto pl-2 font-semibold tabular-nums">{value}</span>
      {sub && <span className="text-fg-3 tabular-nums">{sub}</span>}
    </div>
  );
}

export function Legend({
  items,
  className,
  active,
  onHover,
  vertical,
}: {
  items: { key?: string; label: string; color: string; value?: string }[];
  className?: string;
  active?: number | null;
  onHover?: (i: number | null) => void;
  vertical?: boolean;
}) {
  return (
    <ul className={cn("flex text-xs text-fg-2", vertical ? "flex-col gap-1.5" : "flex-wrap gap-x-4 gap-y-1.5", className)}>
      {items.map((it, i) => (
        <li
          key={it.key ?? it.label + i}
          className={cn("flex items-center gap-1.5 min-w-0 transition-opacity", active !== null && active !== undefined && active !== i && "opacity-50")}
          onMouseEnter={() => onHover?.(i)}
          onMouseLeave={() => onHover?.(null)}
        >
          <Swatch color={it.color} />
          <span className="truncate">{it.label}</span>
          {it.value !== undefined && <span className="ml-auto pl-2 text-fg font-medium tabular-nums whitespace-nowrap shrink-0">{it.value}</span>}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------------------------
// Bar chart (vertical, optional stacked)
// ---------------------------------------------------------------------------------------------

/** Column path: rounded data-end (top for positive values, bottom for negative), square at the baseline. */
function columnPath(x: number, y: number, w: number, h: number, r: number, roundTop: boolean) {
  if (h <= 0 || w <= 0) return "";
  const rr = Math.min(r, w / 2, h);
  if (roundTop)
    return `M${x},${y + h}L${x},${y + rr}Q${x},${y} ${x + rr},${y}L${x + w - rr},${y}Q${x + w},${y} ${x + w},${y + rr}L${x + w},${y + h}Z`;
  return `M${x},${y}L${x + w},${y}L${x + w},${y + h - rr}Q${x + w},${y + h} ${x + w - rr},${y + h}L${x + rr},${y + h}Q${x},${y + h} ${x},${y + h - rr}Z`;
}

export interface BarChartProps {
  data: Datum[];
  /** Provide to stack: each datum's `parts[series.key]` is drawn bottom-up in series order. */
  series?: StackSeries[];
  height?: number;
  format?: Formatter;
  ariaLabel?: string;
  /** Print the value on each column cap (when there's room). Default true for <= 12 columns. */
  showValues?: boolean;
  /** Single-series colour when a datum has none (defaults to categorical slot 1). */
  color?: string;
  className?: string;
}

export function BarChart({ data, series, height, format = fmtCompact, ariaLabel = "Bar chart", showValues, color, className }: BarChartProps) {
  const dark = useIsDark();
  const [hover, setHover] = useState<number | null>(null);
  const stacked = !!series?.length;
  const seriesC = useMemo(() => withColors(series ?? [], dark), [series, dark]);
  const bars = useMemo(() => withColors(data.map((d) => ({ ...d, color: d.color ?? color })), dark, true), [data, dark, color]);
  const totals = bars.map((d) => (stacked ? Object.values(d.parts ?? {}).reduce((s, v) => s + Math.max(0, v), 0) : d.value));
  const legend = stacked ? <Legend className="mt-2 justify-center" items={seriesC.map((s) => ({ key: s.key, label: s.label, color: s.color }))} /> : null;

  return (
    <div className={cn("flex flex-col w-full min-w-0", height === undefined && "h-full min-h-0", className)} style={height !== undefined ? { height } : undefined}>
      <Frame className="flex-1" label={ariaLabel}>
        {({ w, h }) => {
          const scale = niceScale(Math.min(0, ...totals), Math.max(0, ...totals));
          const tickW = Math.max(...scale.ticks.map((t) => format(t).length)) * CHAR_W + 10;
          const m = { top: 18, right: 8, bottom: 24, left: Math.max(28, tickW) };
          const pw = Math.max(10, w - m.left - m.right);
          const ph = Math.max(10, h - m.top - m.bottom);
          const n = Math.max(1, bars.length);
          const band = pw / n;
          const bw = Math.max(2, Math.min(24, band * 0.62));
          const y = (v: number) => m.top + ph - ((v - scale.lo) / (scale.hi - scale.lo)) * ph;
          const y0 = y(0);
          // categories: truncate to the band first; only thin out when even ~6 characters won't fit
          const labelEvery = Math.max(1, Math.ceil(Math.min(labelNeed(bars), CHAR_W * 6 + 8) / band));
          const values = showValues ?? n <= 12;
          return (
            <>
              <svg width={w} height={h} role="img" aria-label={ariaLabel} className="block overflow-visible">
                <title>{ariaLabel}</title>
                {scale.ticks.map((t) => (
                  <g key={t}>
                    <line x1={m.left} x2={w - m.right} y1={y(t)} y2={y(t)} className={t === 0 ? "stroke-line" : "stroke-line-soft"} strokeWidth={1} shapeRendering="crispEdges" />
                    <text x={m.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-fg-3 text-[11px] tabular-nums">
                      {format(t)}
                    </text>
                  </g>
                ))}
                {bars.map((d, i) => {
                  const cx = m.left + band * i + band / 2;
                  const x = cx - bw / 2;
                  const dim = hover !== null && hover !== i;
                  let marks: ReactNode;
                  if (stacked) {
                    let acc = 0;
                    const segs = seriesC.map((s) => ({ s, v: Math.max(0, d.parts?.[s.key] ?? 0) })).filter((p) => p.v > 0);
                    marks = segs.map((p, si) => {
                      const top = y(acc + p.v);
                      const bottom = y(acc);
                      acc += p.v;
                      const last = si === segs.length - 1;
                      const gapB = si > 0 ? 1 : 0;
                      const gapT = last ? 0 : 1;
                      const hh = bottom - top - gapB - gapT;
                      if (hh <= 0.5) return null;
                      return <path key={p.s.key} d={columnPath(x, top + gapT, bw, hh, last ? 4 : 0, true)} fill={p.s.color} />;
                    });
                  } else {
                    const pos = d.value >= 0;
                    const top = pos ? y(d.value) : y0;
                    const hh = Math.abs(y(d.value) - y0);
                    marks = <path d={columnPath(x, top, bw, hh, 4, pos)} fill={d.color} />;
                  }
                  const total = totals[i]!;
                  const capY = total >= 0 ? y(total) - 6 : y(total) + 14;
                  const valueText = format(stacked ? total : d.value);
                  return (
                    <g key={d.key ?? d.label + i} className="transition-opacity" style={{ opacity: dim ? 0.45 : 1 }}>
                      {marks}
                      {values && valueText.length * CHAR_W <= band + 4 && total !== 0 && (
                        <text x={cx} y={capY} textAnchor="middle" className="fill-fg-2 text-[11px] font-medium tabular-nums">
                          {valueText}
                        </text>
                      )}
                      {i % labelEvery === 0 && (
                        <text x={cx} y={h - 6} textAnchor="middle" className="fill-fg-2 text-[11px]">
                          {fit(d.label, band * labelEvery - 4)}
                        </text>
                      )}
                      {/* hit target: the whole band, taller than the mark */}
                      <rect
                        x={m.left + band * i}
                        y={m.top}
                        width={band}
                        height={ph}
                        fill="transparent"
                        tabIndex={0}
                        role="graphics-symbol"
                        aria-label={`${d.label}: ${valueText}`}
                        className="outline-none cursor-default"
                        onMouseEnter={() => setHover(i)}
                        onMouseLeave={() => setHover(null)}
                        onFocus={() => setHover(i)}
                        onBlur={() => setHover(null)}
                      />
                    </g>
                  );
                })}
              </svg>
              {hover !== null && bars[hover] && (
                <Tooltip x={m.left + band * hover + band / 2} y={Math.min(y(Math.max(0, totals[hover]!)), y0)} width={w}>
                  <div className="font-semibold mb-1 max-w-[220px] truncate">{bars[hover]!.label}</div>
                  {stacked ? (
                    <>
                      {seriesC
                        .filter((s) => (bars[hover]!.parts?.[s.key] ?? 0) !== 0)
                        .map((s) => (
                          <TipRow key={s.key} color={s.color} label={s.label} value={format(bars[hover]!.parts?.[s.key] ?? 0)} />
                        ))}
                      <div className="border-t border-line-soft mt-1 pt-1">
                        <TipRow label="Total" value={format(totals[hover]!)} />
                      </div>
                    </>
                  ) : (
                    <TipRow
                      color={bars[hover]!.color}
                      label={bars[hover]!.count !== undefined ? `${bars[hover]!.count} item${bars[hover]!.count === 1 ? "" : "s"}` : "Value"}
                      value={format(bars[hover]!.value)}
                    />
                  )}
                </Tooltip>
              )}
            </>
          );
        }}
      </Frame>
      {legend}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Line chart (single series over ordered categories)
// ---------------------------------------------------------------------------------------------

export interface LineChartProps {
  data: Datum[];
  height?: number;
  format?: Formatter;
  ariaLabel?: string;
  color?: string;
  area?: boolean;
  className?: string;
}

export function LineChart({ data, height, format = fmtCompact, ariaLabel = "Line chart", color, area = true, className }: LineChartProps) {
  const dark = useIsDark();
  const stroke = color ?? seriesPalette(dark)[0]!;
  const [hover, setHover] = useState<number | null>(null);
  const gid = useId().replace(/:/g, "");
  return (
    <Frame height={height} className={className} label={ariaLabel}>
      {({ w, h }) => {
        const vals = data.map((d) => d.value);
        const scale = niceScale(Math.min(0, ...vals), Math.max(0, ...vals));
        const tickW = Math.max(...scale.ticks.map((t) => format(t).length)) * CHAR_W + 10;
        const lastLabel = data.length ? format(data[data.length - 1]!.value) : "";
        const m = { top: 16, right: Math.max(14, lastLabel.length * CHAR_W * 0.5 + 6), bottom: 24, left: Math.max(28, tickW) };
        const pw = Math.max(10, w - m.left - m.right);
        const ph = Math.max(10, h - m.top - m.bottom);
        const n = data.length;
        const x = (i: number) => (n <= 1 ? m.left + pw / 2 : m.left + (i / (n - 1)) * pw);
        const y = (v: number) => m.top + ph - ((v - scale.lo) / (scale.hi - scale.lo)) * ph;
        const pts = data.map((d, i) => [x(i), y(d.value)] as const);
        const line = pts.map(([px, py], i) => `${i ? "L" : "M"}${px},${py}`).join("");
        const areaPath = pts.length ? `${line}L${pts[pts.length - 1]![0]},${y(Math.max(scale.lo, 0))}L${pts[0]![0]},${y(Math.max(scale.lo, 0))}Z` : "";
        const step = n > 1 ? pw / (n - 1) : pw;
        const labelEvery = Math.max(1, Math.ceil(labelNeed(data) / Math.max(1, step)));
        const showDots = n <= 24;
        const pick = (clientX: number, rect: DOMRect) => {
          if (!n) return;
          const rel = clientX - rect.left - m.left;
          setHover(Math.max(0, Math.min(n - 1, Math.round(n <= 1 ? 0 : (rel / pw) * (n - 1)))));
        };
        return (
          <>
            <svg width={w} height={h} role="img" aria-label={ariaLabel} className="block overflow-visible">
              <title>{ariaLabel}</title>
              <defs>
                <linearGradient id={`lg${gid}`} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor={stroke} stopOpacity={0.14} />
                  <stop offset="100%" stopColor={stroke} stopOpacity={0.04} />
                </linearGradient>
              </defs>
              {scale.ticks.map((t) => (
                <g key={t}>
                  <line x1={m.left} x2={w - m.right} y1={y(t)} y2={y(t)} className={t === 0 ? "stroke-line" : "stroke-line-soft"} strokeWidth={1} shapeRendering="crispEdges" />
                  <text x={m.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-fg-3 text-[11px] tabular-nums">
                    {format(t)}
                  </text>
                </g>
              ))}
              {data.map((d, i) =>
                i % labelEvery === 0 && (i === n - 1 || n - 1 - i >= labelEvery) || i === n - 1 ? (
                  <text key={i} x={x(i)} y={h - 6} textAnchor={n > 1 && i === 0 ? "start" : n > 1 && i === n - 1 ? "end" : "middle"} className="fill-fg-2 text-[11px]">
                    {fit(d.label, step * labelEvery - 8)}
                  </text>
                ) : null,
              )}
              {area && n > 1 && <path d={areaPath} fill={`url(#lg${gid})`} />}
              {n > 1 && <path d={line} fill="none" stroke={stroke} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />}
              {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={m.top} y2={m.top + ph} className="stroke-line" strokeWidth={1} />}
              {pts.map(([px, py], i) =>
                showDots || i === n - 1 || i === hover ? (
                  <circle key={i} cx={px} cy={py} r={i === hover ? 5 : 4} fill={stroke} className="stroke-surface" strokeWidth={2} />
                ) : null,
              )}
              {n > 0 && (
                <text x={pts[n - 1]![0]} y={pts[n - 1]![1] - 10} textAnchor="middle" className="fill-fg-2 text-[11px] font-medium tabular-nums">
                  {lastLabel}
                </text>
              )}
              <rect
                x={m.left - 6}
                y={m.top}
                width={pw + 12}
                height={ph}
                fill="transparent"
                tabIndex={0}
                aria-label={`${ariaLabel}. Use left and right arrow keys to read values.`}
                className="outline-none"
                onMouseMove={(e) => pick(e.clientX, (e.currentTarget.ownerSVGElement ?? e.currentTarget).getBoundingClientRect())}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover((hv) => hv ?? n - 1)}
                onBlur={() => setHover(null)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowLeft") setHover((hv) => Math.max(0, (hv ?? 0) - 1));
                  if (e.key === "ArrowRight") setHover((hv) => Math.min(n - 1, (hv ?? -1) + 1));
                }}
              />
            </svg>
            {hover !== null && data[hover] && (
              <Tooltip x={x(hover)} y={y(data[hover]!.value)} width={w}>
                <div className="font-semibold mb-1">{data[hover]!.label}</div>
                <TipRow color={stroke} label={data[hover]!.count !== undefined ? `${data[hover]!.count} items` : "Value"} value={format(data[hover]!.value)} />
              </Tooltip>
            )}
          </>
        );
      }}
    </Frame>
  );
}

// ---------------------------------------------------------------------------------------------
// Pie / donut
// ---------------------------------------------------------------------------------------------

function arcPath(cx: number, cy: number, r: number, ir: number, a0: number, a1: number) {
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const p = (rad: number, a: number) => [cx + rad * Math.sin(a), cy - rad * Math.cos(a)] as const;
  const [x0, y0] = p(r, a0);
  const [x1, y1] = p(r, a1);
  if (ir <= 0) return `M${cx},${cy}L${x0},${y0}A${r},${r} 0 ${large} 1 ${x1},${y1}Z`;
  const [x2, y2] = p(ir, a1);
  const [x3, y3] = p(ir, a0);
  return `M${x0},${y0}A${r},${r} 0 ${large} 1 ${x1},${y1}L${x2},${y2}A${ir},${ir} 0 ${large} 0 ${x3},${y3}Z`;
}

export interface PieChartProps {
  data: Datum[];
  donut?: boolean;
  height?: number;
  format?: Formatter;
  ariaLabel?: string;
  /** Text under the total in the donut hole. */
  centerLabel?: string;
  className?: string;
  legend?: boolean;
}

export function PieChart({ data, donut, height, format = fmtCompact, ariaLabel = donut ? "Donut chart" : "Pie chart", centerLabel = "Total", className, legend = true }: PieChartProps) {
  const dark = useIsDark();
  const [hover, setHover] = useState<number | null>(null);
  const slices = useMemo(() => withColors(foldOther(data.filter((d) => d.value > 0)), dark), [data, dark]);
  const total = slices.reduce((s, d) => s + d.value, 0);
  const legendItems = slices.map((d) => ({ key: d.key, label: d.label, color: d.color, value: `${format(d.value)} · ${pct(d.value, total)}` }));
  return (
    <Frame height={height} className={className} label={ariaLabel}>
      {({ w, h }) => {
        const side = legend && w >= 300 && w >= h * 1.25;
        const legendW = side ? Math.min(240, w * 0.45) : 0;
        const legendH = legend && !side ? Math.min(h * 0.4, 22 * Math.ceil(slices.length / Math.max(1, Math.floor(w / 150))) + 8) : 0;
        const cw = w - legendW;
        const ch = h - legendH;
        const r = Math.max(10, Math.min(cw, ch) / 2 - 8);
        const ir = donut ? r * 0.62 : 0;
        const cx = cw / 2;
        const cy = ch / 2;
        let a = 0;
        const arcs = slices.map((d) => {
          const a0 = a;
          a += total ? (d.value / total) * Math.PI * 2 : 0;
          return { d, a0, a1: a };
        });
        const hv = hover !== null ? arcs[hover] : null;
        const tipPos = hv ? (() => {
          const mid = (hv.a0 + hv.a1) / 2;
          const rr = donut ? (r + ir) / 2 : r * 0.62;
          return { x: cx + rr * Math.sin(mid), y: cy - rr * Math.cos(mid) };
        })() : null;
        return (
          <div className={cn("flex w-full h-full", side ? "flex-row items-center" : "flex-col")}>
            <div className="relative" style={{ width: cw, height: ch }}>
              <svg width={cw} height={ch} role="img" aria-label={ariaLabel} className="block">
                <title>{ariaLabel}</title>
                {total === 0 && <circle cx={cx} cy={cy} r={r} className="fill-surface-3" />}
                {arcs.map(({ d, a0, a1 }, i) => {
                  const mid = (a0 + a1) / 2;
                  const off = hover === i ? 4 : 0;
                  const full = a1 - a0 >= Math.PI * 2 - 1e-6;
                  const common = {
                    fill: d.color,
                    className: "stroke-surface outline-none transition-opacity",
                    strokeWidth: 2,
                    tabIndex: 0,
                    role: "graphics-symbol",
                    "aria-label": `${d.label}: ${format(d.value)} (${pct(d.value, total)})`,
                    style: { opacity: hover !== null && hover !== i ? 0.5 : 1 } as CSSProperties,
                    onMouseEnter: () => setHover(i),
                    onMouseLeave: () => setHover(null),
                    onFocus: () => setHover(i),
                    onBlur: () => setHover(null),
                  };
                  if (full)
                    return donut ? (
                      <path key={d.key ?? i} {...common} fillRule="evenodd" d={`M${cx - r},${cy}a${r},${r} 0 1 0 ${2 * r},0a${r},${r} 0 1 0 ${-2 * r},0ZM${cx - ir},${cy}a${ir},${ir} 0 1 0 ${2 * ir},0a${ir},${ir} 0 1 0 ${-2 * ir},0Z`} />
                    ) : (
                      <circle key={d.key ?? i} {...common} cx={cx} cy={cy} r={r} />
                    );
                  return <path key={d.key ?? i} {...common} transform={`translate(${off * Math.sin(mid)},${-off * Math.cos(mid)})`} d={arcPath(cx, cy, r, ir, a0, a1)} />;
                })}
                {donut && ir > 24 && (
                  <g pointerEvents="none">
                    <text x={cx} y={cy} textAnchor="middle" dy={ir > 44 ? "0.1em" : "0.35em"} className="fill-fg font-semibold" style={{ fontSize: Math.min(28, ir * 0.42) }}>
                      {format(hv ? hv.d.value : total)}
                    </text>
                    {ir > 44 && (
                      <text x={cx} y={cy} dy="1.6em" textAnchor="middle" className="fill-fg-3 text-[11px]">
                        {fit(hv ? hv.d.label : centerLabel, ir * 1.5)}
                      </text>
                    )}
                  </g>
                )}
              </svg>
              {hv && tipPos && (
                <Tooltip x={tipPos.x} y={tipPos.y} width={cw}>
                  <TipRow color={hv.d.color} label={hv.d.label} value={format(hv.d.value)} sub={pct(hv.d.value, total)} />
                </Tooltip>
              )}
            </div>
            {legend && (
              <div className={cn("min-w-0 overflow-auto", side ? "pl-2 pr-1" : "pt-2 px-1")} style={side ? { width: legendW, maxHeight: h } : { height: legendH }}>
                <Legend items={legendItems} active={hover} onHover={setHover} vertical={side} className={side ? "" : "justify-center"} />
              </div>
            )}
          </div>
        );
      }}
    </Frame>
  );
}

export const DonutChart = (p: Omit<PieChartProps, "donut">) => <PieChart {...p} donut />;

// ---------------------------------------------------------------------------------------------
// Battery: tall segmented bar of a status distribution (monday "battery" widget)
// ---------------------------------------------------------------------------------------------

export function BatteryBar({
  data,
  height = 28,
  legend = true,
  format = fmtCompact,
  ariaLabel = "Status distribution",
  className,
}: {
  data: Datum[];
  height?: number;
  legend?: boolean;
  format?: Formatter;
  ariaLabel?: string;
  className?: string;
}) {
  const dark = useIsDark();
  const [hover, setHover] = useState<number | null>(null);
  const parts = useMemo(() => withColors(data.filter((d) => d.value > 0), dark), [data, dark]);
  const total = parts.reduce((s, d) => s + d.value, 0);
  const [ref, size] = useSize<HTMLDivElement>();
  const gaps = Math.max(0, parts.length - 1) * 2;
  let left = 0;
  const spans = parts.map((p) => {
    const wpx = total ? ((size.w - gaps) * p.value) / total : 0;
    const s = { left, w: wpx };
    left += wpx + 2;
    return s;
  });
  return (
    <div className={cn("w-full min-w-0", className)}>
      <div
        ref={ref}
        role="img"
        aria-label={`${ariaLabel}: ${parts.map((p) => `${p.label} ${format(p.value)} (${pct(p.value, total)})`).join(", ") || "no data"}`}
        className="relative flex w-full gap-[2px]"
        style={{ height: Math.min(28, height) }}
      >
        {total === 0 && <div className="flex-1 rounded bg-surface-3" />}
        {parts.map((p, i) => {
          const share = pct(p.value, total);
          const fits = (spans[i]?.w ?? 0) >= share.length * 7 + 10;
          return (
            <div
              key={p.key ?? p.label + i}
              tabIndex={0}
              aria-label={`${p.label}: ${format(p.value)} (${share})`}
              className="h-full rounded flex items-center px-1.5 text-[11px] font-semibold tabular-nums overflow-hidden outline-none transition-opacity focus-visible:ring-2 focus-visible:ring-primary"
              style={{ flex: `${p.value} 1 0`, minWidth: 2, background: p.color, color: textOn(p.color), opacity: hover !== null && hover !== i ? 0.55 : 1 }}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
            >
              {fits ? share : null}
            </div>
          );
        })}
        {hover !== null && parts[hover] && spans[hover] && (
          <Tooltip x={spans[hover]!.left + spans[hover]!.w / 2} y={0} width={size.w}>
            <TipRow color={parts[hover]!.color} label={parts[hover]!.label} value={format(parts[hover]!.value)} sub={pct(parts[hover]!.value, total)} />
          </Tooltip>
        )}
      </div>
      {legend && parts.length > 0 && (
        <Legend className="mt-2" active={hover} onHover={setHover} items={parts.map((p) => ({ key: p.key, label: p.label, color: p.color, value: format(p.value) }))} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Number tile, progress ring, meter
// ---------------------------------------------------------------------------------------------

/** Stat tile: label · value (auto-scaled to the tile) · optional sub line. */
export function NumberTile({ label, value, format = fmtCompact, sub, accent, className }: { label?: ReactNode; value: number | string; format?: Formatter; sub?: ReactNode; accent?: string; className?: string }) {
  const [ref, size] = useSize<HTMLDivElement>();
  const text = typeof value === "number" ? format(value) : value;
  const fs = Math.max(20, Math.min(64, size.h * 0.42, (size.w * 0.9) / Math.max(2, text.length * 0.6)));
  return (
    <div ref={ref} className={cn("h-full w-full flex flex-col items-center justify-center text-center min-h-0 overflow-hidden", className)}>
      {label && <div className="text-xs text-fg-2 mb-1 truncate max-w-full">{label}</div>}
      <div className="font-semibold leading-none text-fg flex items-center gap-2" style={{ fontSize: size.w ? fs : 40 }}>
        {accent && <span className="inline-block rounded-full" style={{ width: fs * 0.22, height: fs * 0.22, background: accent }} />}
        {text}
      </div>
      {sub && <div className="text-xs text-fg-3 mt-2 truncate max-w-full">{sub}</div>}
    </div>
  );
}

export function ProgressRing({ value, size = 96, stroke = 9, color = "#00c875", label, sub }: { value: number; size?: number; stroke?: number; color?: string; label?: ReactNode; sub?: ReactNode }) {
  const v = Math.max(0, Math.min(100, value || 0));
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative inline-flex items-center justify-center shrink-0" style={{ width: size, height: size }} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v)}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeOpacity={0.18} strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - v / 100)} style={{ transition: "stroke-dashoffset .4s ease" }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="font-semibold text-fg leading-none" style={{ fontSize: size * 0.22 }}>
          {label ?? `${Math.round(v)}%`}
        </span>
        {sub && <span className="text-[11px] text-fg-3 mt-0.5">{sub}</span>}
      </div>
    </div>
  );
}

/** Thin progress meter; the track is a lighter step of the fill's own hue. */
export function Meter({ value, color = "#00c875", height = 8, className, label }: { value: number; color?: string; height?: number; className?: string; label?: string }) {
  const v = Math.max(0, Math.min(100, value || 0));
  return (
    <div
      className={cn("relative w-full rounded-full overflow-hidden", className)}
      style={{ height, background: `color-mix(in srgb, ${color} 18%, transparent)` }}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(v)}
    >
      <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${v}%`, background: color }} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------------------------

export type Agg = "count" | "sum" | "avg" | "min" | "max";

export interface AggregateOptions {
  /** Board groups (for xKey "group"). */
  groups?: { id: ID; name: string; color: string; position?: number }[];
  /** Users for people buckets (name + colour). Falls back to ctx.users. */
  users?: Record<ID, { name: string; color?: string }>;
  ctx?: ValueContext;
  /** Label of the "no value" bucket; null drops empty values altogether. */
  emptyLabel?: string | null;
}

interface Bucket {
  key: string;
  label: string;
  color?: string;
  /** Natural order; NaN = order by value. */
  order: number;
}

const GROUPABLE: Column["type"][] = ["status", "dropdown", "tags", "people", "checkbox", "date", "timeline", "creation_log", "last_updated", "text", "rating", "location", "email", "color"];
const NUMERIC: Column["type"][] = ["numbers", "formula", "rating", "time_tracking", "vote", "progress"];

export const isGroupable = (c: Column) => GROUPABLE.includes(c.type);
export const isNumeric = (c: Column) => NUMERIC.includes(c.type);
export const groupableColumns = (columns: Column[]) => columns.filter(isGroupable);
export const numericColumns = (columns: Column[]) => columns.filter(isNumeric);

const norm = (s: string) => s.trim().toLowerCase();

/**
 * Resolve a "representative" column on another board: same id, else same title + type.
 * This is how dashboards treat "Status" on board A and "Status" on board B as one column.
 */
export function matchColumn(rep: Column | undefined, boardId: ID, columns: Column[]): Column | undefined {
  if (!rep) return undefined;
  if (rep.board_id === boardId) return rep;
  const t = norm(rep.title);
  return columns.find((c) => c.board_id === boardId && c.type === rep.type && norm(c.title) === t);
}

function monthBucket(iso: string | undefined | null): Bucket | null {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})/.exec(iso);
  if (!m) return null;
  const y = +m[1]!, mo = +m[2]!;
  const label = new Date(y, mo - 1, 1).toLocaleDateString(undefined, { month: "short", year: "numeric" });
  return { key: `m:${m[1]}-${m[2]}`, label, order: y * 12 + mo };
}

function bucketsOf(item: Item, xKey: string, columns: Column[], opts: AggregateOptions): Bucket[] | null {
  if (xKey === "group") {
    const g = opts.groups?.find((x) => x.id === item.group_id);
    const name = g?.name ?? item.group_name ?? "Group";
    return [{ key: `g:${norm(name)}`, label: name, color: g?.color, order: g?.position ?? NaN }];
  }
  if (xKey === "board") {
    const name = item.board_name ?? item.board_id;
    return [{ key: `b:${item.board_id}`, label: name, order: NaN }];
  }
  const rep = columns.find((c) => c.id === xKey);
  const col = matchColumn(rep, item.board_id, columns);
  if (!rep || !col) return null;
  const v = item.vals[col.id];
  switch (col.type) {
    case "status": {
      const l = statusLabel(col, v);
      if (!l) return null;
      const idx = rep.settings.labels?.findIndex((x) => norm(x.label) === norm(l.label)) ?? -1;
      return [{ key: `s:${norm(l.label)}`, label: l.label, color: l.color, order: idx >= 0 ? idx : 100 + (col.settings.labels?.indexOf(l) ?? 0) }];
    }
    case "dropdown":
    case "tags": {
      const opts2 = optionLabels(col, v);
      if (!opts2.length) return null;
      return opts2.map((o) => {
        const idx = rep.settings.options?.findIndex((x) => norm(x.label) === norm(o.label)) ?? -1;
        return { key: `o:${norm(o.label)}`, label: o.label, color: o.color, order: col.type === "dropdown" && idx >= 0 ? idx : NaN };
      });
    }
    case "people": {
      const ids = (v as { ids?: string[] } | null)?.ids ?? [];
      if (!ids.length) return null;
      return ids.map((id) => {
        const u = opts.users?.[id] ?? (opts.ctx?.users?.[id] as { name: string; color?: string } | undefined);
        return { key: `p:${id}`, label: u?.name ?? "Unknown", color: u?.color, order: NaN };
      });
    }
    case "checkbox": {
      const on = !!(v as { checked?: boolean } | null)?.checked;
      return [on ? { key: "c:1", label: "Checked", color: "#00c875", order: 0 } : { key: "c:0", label: "Unchecked", color: EMPTY_COLOR, order: 1 }];
    }
    case "date": {
      const b = monthBucket((v as { date?: string } | null)?.date);
      return b ? [b] : null;
    }
    case "timeline": {
      const b = monthBucket((v as { from?: string } | null)?.from);
      return b ? [b] : null;
    }
    case "creation_log":
    case "last_updated": {
      const t = col.type === "creation_log" ? item.created_at : item.updated_at;
      const b = monthBucket(new Date(t).toISOString());
      return b ? [b] : null;
    }
    case "rating":
    case "numbers":
    case "formula": {
      const n = numericValue(col, v, item, opts.ctx);
      if (n === null) return null;
      return [{ key: `n:${n}`, label: col.type === "rating" ? `${"★".repeat(Math.max(0, Math.min(10, Math.round(n))))}` || "0" : valueToText(col, v, item, opts.ctx), order: n }];
    }
    default: {
      const text = valueToText(col, v, item, opts.ctx).trim();
      if (!text) return null;
      return [{ key: `t:${norm(text)}`, label: text, order: NaN }];
    }
  }
}

interface Acc {
  b: Bucket;
  count: number;
  n: number;
  sum: number;
  min: number;
  max: number;
  parts: Map<string, { b: Bucket; acc: Acc }>;
}
const newAcc = (b: Bucket): Acc => ({ b, count: 0, n: 0, sum: 0, min: Infinity, max: -Infinity, parts: new Map() });
function addTo(a: Acc, y: number | null) {
  a.count++;
  if (y === null) return;
  a.n++;
  a.sum += y;
  a.min = Math.min(a.min, y);
  a.max = Math.max(a.max, y);
}
function accValue(a: Acc, agg: Agg) {
  switch (agg) {
    case "count":
      return a.count;
    case "sum":
      return a.sum;
    case "avg":
      return a.n ? a.sum / a.n : 0;
    case "min":
      return a.n ? a.min : 0;
    case "max":
      return a.n ? a.max : 0;
  }
}
function sortBuckets<T extends { b: Bucket; value: number }>(rows: T[]) {
  const ordered = rows.every((r) => r.b.key === "__empty" || !isNaN(r.b.order));
  return [...rows].sort((a, b) => {
    if (a.b.key === "__empty") return 1;
    if (b.b.key === "__empty") return -1;
    return ordered ? a.b.order - b.b.order : b.value - a.value || a.b.label.localeCompare(b.b.label);
  });
}

function prepare(items: Item[], columns: Column[], keys: (string | undefined)[], ctx?: ValueContext) {
  const used = keys.map((k) => columns.find((c) => c.id === k)).filter(Boolean) as Column[];
  if (!used.some((c) => c.type === "formula" || c.type === "progress" || c.type === "mirror")) return items;
  const byBoard = new Map<string, Column[]>();
  for (const c of columns) byBoard.set(c.board_id, [...(byBoard.get(c.board_id) ?? []), c]);
  return items.map((i) => withComputed(i, byBoard.get(i.board_id) ?? [], { ...ctx, columns: byBoard.get(i.board_id) }));
}

function yOf(item: Item, yRep: Column | undefined, columns: Column[], agg: Agg, ctx?: ValueContext): number | null {
  if (agg === "count" || !yRep) return 1;
  const col = matchColumn(yRep, item.board_id, columns);
  if (!col) return null;
  return numericValue(col, item.vals[col.id], item, ctx);
}

function emptyBucket(opts: AggregateOptions, xKey: string, columns: Column[]): Bucket | null {
  if (opts.emptyLabel === null) return null;
  const rep = columns.find((c) => c.id === xKey);
  const label =
    opts.emptyLabel ??
    (rep?.type === "people" ? "Unassigned" : rep?.type === "date" || rep?.type === "timeline" ? "No date" : rep?.type === "status" ? "Blank" : "(Empty)");
  return { key: "__empty", label, color: EMPTY_COLOR, order: Infinity };
}

/**
 * Group items by a column (or "group" / "board") and aggregate count / sum / avg / min / max of a
 * numeric column. Works across boards: columns on other boards are matched by title + type.
 * Buckets come back in natural order (status label order, group order, chronological months)
 * or by value when there's no natural order; the empty bucket is always last.
 */
export function aggregate(items: Item[], columns: Column[], xKey: string, yColumnId?: string, agg: Agg = "count", opts: AggregateOptions = {}): Datum[] {
  const effAgg: Agg = yColumnId ? agg : "count";
  const yRep = yColumnId ? columns.find((c) => c.id === yColumnId) : undefined;
  const rows = prepare(items, columns, [xKey, yColumnId], opts.ctx);
  const map = new Map<string, Acc>();
  const empty = emptyBucket(opts, xKey, columns);
  for (const it of rows) {
    const bs = bucketsOf(it, xKey, columns, opts) ?? (empty ? [empty] : []);
    const y = yOf(it, yRep, columns, effAgg, opts.ctx);
    for (const b of bs) {
      let a = map.get(b.key);
      if (!a) map.set(b.key, (a = newAcc(b)));
      addTo(a, y);
    }
  }
  return sortBuckets([...map.values()].map((a) => ({ b: a.b, value: accValue(a, effAgg), count: a.count }))).map((r) => ({
    key: r.b.key,
    label: r.b.label,
    value: r.value,
    color: r.b.color,
    count: r.count,
  }));
}

/** Two-level aggregate for stacked bars: x buckets, each split by `seriesKey` buckets. */
export function aggregateStacked(
  items: Item[],
  columns: Column[],
  xKey: string,
  seriesKey: string,
  yColumnId?: string,
  agg: Agg = "count",
  opts: AggregateOptions = {},
): { data: Datum[]; series: StackSeries[] } {
  const effAgg: Agg = yColumnId ? agg : "count";
  const yRep = yColumnId ? columns.find((c) => c.id === yColumnId) : undefined;
  const rows = prepare(items, columns, [xKey, seriesKey, yColumnId], opts.ctx);
  const map = new Map<string, Acc>();
  const seriesMap = new Map<string, Acc>();
  const emptyX = emptyBucket(opts, xKey, columns);
  const emptyS = emptyBucket(opts, seriesKey, columns);
  for (const it of rows) {
    const xs = bucketsOf(it, xKey, columns, opts) ?? (emptyX ? [emptyX] : []);
    const ss = bucketsOf(it, seriesKey, columns, opts) ?? (emptyS ? [emptyS] : []);
    const y = yOf(it, yRep, columns, effAgg, opts.ctx);
    for (const xb of xs) {
      let a = map.get(xb.key);
      if (!a) map.set(xb.key, (a = newAcc(xb)));
      addTo(a, y);
      for (const sb of ss) {
        let p = a.parts.get(sb.key);
        if (!p) a.parts.set(sb.key, (p = { b: sb, acc: newAcc(sb) }));
        addTo(p.acc, y);
        let s = seriesMap.get(sb.key);
        if (!s) seriesMap.set(sb.key, (s = newAcc(sb)));
        addTo(s, y);
      }
    }
  }
  const series = sortBuckets([...seriesMap.values()].map((a) => ({ b: a.b, value: accValue(a, effAgg) }))).map((r) => ({ key: r.b.key, label: r.b.label, color: r.b.color }));
  const data = sortBuckets([...map.values()].map((a) => ({ b: a.b, value: accValue(a, effAgg), count: a.count, a }))).map((r) => ({
    key: r.b.key,
    label: r.b.label,
    value: r.value,
    count: r.count,
    color: r.b.color,
    parts: Object.fromEntries([...r.a.parts.entries()].map(([k, p]) => [k, accValue(p.acc, effAgg)])),
  }));
  return { data, series };
}

/** Single aggregated number across items (number widgets). */
export function aggregateValue(items: Item[], columns: Column[], yColumnId: string | undefined, agg: Agg = "count", ctx?: ValueContext): number {
  if (agg === "count" || !yColumnId) return items.length;
  const yRep = columns.find((c) => c.id === yColumnId);
  const rows = prepare(items, columns, [yColumnId], ctx);
  const a = newAcc({ key: "all", label: "all", order: 0 });
  for (const it of rows) {
    const y = yOf(it, yRep, columns, agg, ctx);
    if (y !== null) addTo(a, y);
  }
  return accValue(a, agg);
}
