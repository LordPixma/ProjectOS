// A small, sandboxed formula language (monday-style):
//   {Price} * {Quantity}
//   IF({Status} = "Done", "✅", DAYS({Due date}, TODAY()) & " days left")
//   {Timeline#start}, {Timeline#end}
// No eval — a hand-written tokenizer + Pratt parser + tree-walking interpreter.
import type { Column, Item } from "./types";
import { numericValue, valueToText, type ValueContext } from "./columns";

type Tok =
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "ref"; v: string }
  | { k: "id"; v: string }
  | { k: "op"; v: string }
  | { k: "(" }
  | { k: ")" }
  | { k: "," };

type Node =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "bool"; v: boolean }
  | { t: "ref"; name: string }
  | { t: "call"; fn: string; args: Node[] }
  | { t: "bin"; op: string; l: Node; r: Node }
  | { t: "neg"; e: Node };

export type FVal = number | string | boolean | null;

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "{") {
      const j = src.indexOf("}", i);
      if (j < 0) throw new Error("Unclosed {");
      out.push({ k: "ref", v: src.slice(i + 1, j).trim() });
      i = j + 1; continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1, s = "";
      while (j < src.length && src[j] !== c) { s += src[j] === "\\" ? src[++j] : src[j]; j++; }
      if (j >= src.length) throw new Error("Unclosed string");
      out.push({ k: "str", v: s }); i = j + 1; continue;
    }
    if (/[0-9.]/.test(c)) {
      let j = i; while (j < src.length && /[0-9.]/.test(src[j])) j++;
      out.push({ k: "num", v: parseFloat(src.slice(i, j)) }); i = j; continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i; while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      out.push({ k: "id", v: src.slice(i, j).toUpperCase() }); i = j; continue;
    }
    if (c === "(") { out.push({ k: "(" }); i++; continue; }
    if (c === ")") { out.push({ k: ")" }); i++; continue; }
    if (c === ",") { out.push({ k: "," }); i++; continue; }
    const two = src.slice(i, i + 2);
    if (["<=", ">=", "<>", "!=", "=="].includes(two)) { out.push({ k: "op", v: two === "==" ? "=" : two === "!=" ? "<>" : two }); i += 2; continue; }
    if ("+-*/^%&<>=".includes(c)) { out.push({ k: "op", v: c }); i++; continue; }
    throw new Error(`Unexpected '${c}'`);
  }
  return out;
}

const PREC: Record<string, number> = { "=": 1, "<>": 1, "<": 1, ">": 1, "<=": 1, ">=": 1, "&": 2, "+": 3, "-": 3, "*": 4, "/": 4, "%": 4, "^": 5 };

export function parseFormula(src: string): Node {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const next = () => toks[p++];
  function primary(): Node {
    const t = next();
    if (!t) throw new Error("Unexpected end");
    if (t.k === "num") return { t: "num", v: t.v };
    if (t.k === "str") return { t: "str", v: t.v };
    if (t.k === "ref") return { t: "ref", name: t.v };
    if (t.k === "op" && t.v === "-") return { t: "neg", e: expr(5) };
    if (t.k === "(") { const e = expr(0); if (next()?.k !== ")") throw new Error("Expected )"); return e; }
    if (t.k === "id") {
      if (t.v === "TRUE") return { t: "bool", v: true };
      if (t.v === "FALSE") return { t: "bool", v: false };
      if (peek()?.k !== "(") throw new Error(`Unknown name ${t.v}`);
      next();
      const args: Node[] = [];
      if (peek()?.k !== ")") {
        for (;;) { args.push(expr(0)); if (peek()?.k === ",") { next(); continue; } break; }
      }
      if (next()?.k !== ")") throw new Error("Expected )");
      return { t: "call", fn: t.v, args };
    }
    throw new Error("Unexpected token");
  }
  function expr(minPrec: number): Node {
    let l = primary();
    for (;;) {
      const t = peek();
      if (!t || t.k !== "op") break;
      const prec = PREC[t.v];
      if (prec === undefined || prec < minPrec) break;
      next();
      const r = expr(t.v === "^" ? prec : prec + 1);
      l = { t: "bin", op: t.v, l, r };
    }
    return l;
  }
  const root = expr(0);
  if (p < toks.length) throw new Error("Unexpected input after expression");
  return root;
}

const DAY = 86400000;
const toNum = (v: FVal): number => (typeof v === "number" ? v : typeof v === "boolean" ? (v ? 1 : 0) : v === null || v === "" ? 0 : isFinite(Number(v)) ? Number(v) : NaN);
const toStr = (v: FVal): string => (v === null ? "" : typeof v === "number" ? String(Math.round(v * 1e6) / 1e6) : String(v));
const toBool = (v: FVal): boolean => (typeof v === "string" ? v !== "" && v.toLowerCase() !== "false" : !!v);
const parseDate = (v: FVal): number => { const t = Date.parse(String(v)); return isNaN(t) ? NaN : t; };
const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const FUNCS: Record<string, (a: FVal[], now: number) => FVal> = {
  SUM: (a) => a.reduce<number>((s, x) => s + (toNum(x) || 0), 0),
  AVERAGE: (a) => (a.length ? a.reduce<number>((s, x) => s + (toNum(x) || 0), 0) / a.length : 0),
  MIN: (a) => Math.min(...a.map(toNum)),
  MAX: (a) => Math.max(...a.map(toNum)),
  ROUND: ([x, d]) => { const f = 10 ** (toNum(d ?? 0) || 0); return Math.round(toNum(x) * f) / f; },
  ROUNDUP: ([x, d]) => { const f = 10 ** (toNum(d ?? 0) || 0); return Math.ceil(toNum(x) * f) / f; },
  ROUNDDOWN: ([x, d]) => { const f = 10 ** (toNum(d ?? 0) || 0); return Math.floor(toNum(x) * f) / f; },
  ABS: ([x]) => Math.abs(toNum(x)),
  SQRT: ([x]) => Math.sqrt(toNum(x)),
  POWER: ([x, y]) => toNum(x) ** toNum(y),
  MOD: ([x, y]) => toNum(x) % toNum(y),
  IF: ([c, a, b]) => (toBool(c) ? a ?? null : b ?? null),
  AND: (a) => a.every(toBool),
  OR: (a) => a.some(toBool),
  NOT: ([x]) => !toBool(x),
  SWITCH: (a) => {
    const [v, ...rest] = a;
    for (let i = 0; i + 1 < rest.length; i += 2) if (toStr(rest[i]) === toStr(v)) return rest[i + 1];
    return rest.length % 2 ? rest[rest.length - 1] : null;
  },
  CONCATENATE: (a) => a.map(toStr).join(""),
  LEN: ([x]) => toStr(x).length,
  UPPER: ([x]) => toStr(x).toUpperCase(),
  LOWER: ([x]) => toStr(x).toLowerCase(),
  LEFT: ([x, n]) => toStr(x).slice(0, toNum(n ?? 1)),
  RIGHT: ([x, n]) => toStr(x).slice(-toNum(n ?? 1)),
  TRIM: ([x]) => toStr(x).trim(),
  REPLACE: ([x, a, b]) => toStr(x).split(toStr(a)).join(toStr(b)),
  TEXT: ([x, d]) => (d === undefined ? toStr(x) : toNum(x).toFixed(toNum(d))),
  TODAY: (_a, now) => isoDate(now),
  NOW: (_a, now) => new Date(now).toISOString().slice(0, 16).replace("T", " "),
  DAYS: ([a, b]) => { const x = parseDate(a), y = parseDate(b); return isNaN(x) || isNaN(y) ? null : Math.round((x - y) / DAY); },
  WORKDAYS: ([a, b]) => {
    let x = parseDate(b), y = parseDate(a);
    if (isNaN(x) || isNaN(y)) return null;
    let sign = 1; if (x > y) { [x, y] = [y, x]; sign = -1; }
    let n = 0; for (let t = x; t <= y; t += DAY) { const d = new Date(t).getUTCDay(); if (d !== 0 && d !== 6) n++; }
    return n * sign;
  },
  ADD_DAYS: ([d, n]) => { const x = parseDate(d); return isNaN(x) ? null : isoDate(x + toNum(n) * DAY); },
  YEAR: ([d]) => new Date(parseDate(d)).getUTCFullYear(),
  MONTH: ([d]) => new Date(parseDate(d)).getUTCMonth() + 1,
  DAY: ([d]) => new Date(parseDate(d)).getUTCDate(),
  WEEKNUM: ([d]) => { const t = new Date(parseDate(d)); const start = Date.UTC(t.getUTCFullYear(), 0, 1); return Math.ceil(((t.getTime() - start) / DAY + new Date(start).getUTCDay() + 1) / 7); },
  DATE: ([y, m, d]) => isoDate(Date.UTC(toNum(y), toNum(m) - 1, toNum(d))),
  ISBLANK: ([x]) => x === null || x === "",
};

export const FORMULA_FUNCTIONS = Object.keys(FUNCS).sort();

function evalNode(n: Node, resolve: (name: string) => FVal, now: number): FVal {
  switch (n.t) {
    case "num": return n.v;
    case "str": return n.v;
    case "bool": return n.v;
    case "ref": return resolve(n.name);
    case "neg": return -toNum(evalNode(n.e, resolve, now));
    case "call": {
      const f = FUNCS[n.fn];
      if (!f) throw new Error(`Unknown function ${n.fn}`);
      if (n.fn === "IF") {
        // lazy evaluation
        const c = evalNode(n.args[0], resolve, now);
        return toBool(c) ? (n.args[1] ? evalNode(n.args[1], resolve, now) : null) : n.args[2] ? evalNode(n.args[2], resolve, now) : null;
      }
      return f(n.args.map((a) => evalNode(a, resolve, now)), now);
    }
    case "bin": {
      const l = evalNode(n.l, resolve, now), r = evalNode(n.r, resolve, now);
      switch (n.op) {
        case "+": return toNum(l) + toNum(r);
        case "-": return toNum(l) - toNum(r);
        case "*": return toNum(l) * toNum(r);
        case "/": return toNum(r) === 0 ? null : toNum(l) / toNum(r);
        case "%": return toNum(l) % toNum(r);
        case "^": return toNum(l) ** toNum(r);
        case "&": return toStr(l) + toStr(r);
        case "=": return toStr(l) === toStr(r);
        case "<>": return toStr(l) !== toStr(r);
        case "<": return typeof l === "string" && typeof r === "string" ? l < r : toNum(l) < toNum(r);
        case ">": return typeof l === "string" && typeof r === "string" ? l > r : toNum(l) > toNum(r);
        case "<=": return typeof l === "string" && typeof r === "string" ? l <= r : toNum(l) <= toNum(r);
        case ">=": return typeof l === "string" && typeof r === "string" ? l >= r : toNum(l) >= toNum(r);
      }
    }
  }
  return null;
}

const cache = new Map<string, Node | Error>();

/** Raw value a column contributes to a formula. */
function refValue(col: Column, item: Item, part: string | undefined, ctx: ValueContext): FVal {
  const v = item.vals[col.id];
  switch (col.type) {
    case "numbers":
    case "rating":
    case "time_tracking":
    case "vote":
      return numericValue(col, v, item, ctx);
    case "checkbox":
      return !!(v as { checked?: boolean } | null)?.checked;
    case "date":
      return (v as { date?: string } | null)?.date ?? null;
    case "timeline": {
      const t = v as { from?: string; to?: string } | null;
      return part === "end" ? t?.to ?? null : t?.from ?? null;
    }
    case "formula":
      return computeFormula(col, item, ctx.columns ?? [], ctx, 1);
    default:
      return valueToText(col, v, item, ctx);
  }
}

export function computeFormula(col: Column, item: Item, columns: Column[], ctx: ValueContext = {}, depth = 0): FVal {
  const src = col.settings.formula?.trim();
  if (!src || depth > 4) return null;
  let ast = cache.get(src);
  if (!ast) {
    try { ast = parseFormula(src); } catch (e) { ast = e as Error; }
    cache.set(src, ast);
  }
  if (ast instanceof Error) return "#ERROR";
  const now = ctx.now ?? Date.now();
  const resolve = (name: string): FVal => {
    const [title, part] = name.split("#");
    const lname = title.trim().toLowerCase();
    if (lname === "name" || lname === "item name") return item.name;
    const c = columns.find((x) => x.title.toLowerCase() === lname || x.id === title.trim());
    if (!c || c.id === col.id) return null;
    if (c.type === "formula") return computeFormula(c, item, columns, { ...ctx, columns }, depth + 1);
    return refValue(c, item, part?.toLowerCase(), { ...ctx, columns });
  };
  try {
    const r = evalNode(ast, resolve, now);
    if (typeof r === "number" && !isFinite(r)) return null;
    return r;
  } catch {
    return "#ERROR";
  }
}

export function validateFormula(src: string): string | null {
  try { parseFormula(src); return null; } catch (e) { return (e as Error).message; }
}
