// Workers AI helpers (optionally routed through AI Gateway for caching, logging and rate limits).
import type { Env } from "../env";
import type { Column, Item } from "../../shared/types";
import { valueToText } from "../../shared/columns";
import { withComputed } from "../../shared/derived";

type Msg = { role: "system" | "user" | "assistant"; content: string };

function gatewayOpts(env: Env) {
  return env.AI_GATEWAY_ID ? { gateway: { id: env.AI_GATEWAY_ID, skipCache: false } } : undefined;
}

export async function chat(env: Env, messages: Msg[], opts: { maxTokens?: number; temperature?: number; json?: boolean } = {}): Promise<string> {
  if (!env.AI) throw new Error("Workers AI binding not configured");
  const input: Record<string, unknown> = { messages, max_tokens: opts.maxTokens ?? 1024, temperature: opts.temperature ?? 0.3 };
  if (opts.json) input.response_format = { type: "json_object" };
  const res = (await (env.AI as unknown as { run(m: string, i: unknown, o?: unknown): Promise<unknown> }).run(env.AI_TEXT_MODEL, input, gatewayOpts(env))) as
    | { response?: string | object; choices?: { message?: { content?: string } }[] }
    | string;
  if (typeof res === "string") return res;
  if (res.response !== undefined) return typeof res.response === "string" ? res.response : JSON.stringify(res.response);
  return res.choices?.[0]?.message?.content ?? "";
}

/** Ask for JSON and parse it defensively (models sometimes wrap it in prose or code fences). */
export async function chatJSON<T>(env: Env, messages: Msg[], opts: { maxTokens?: number } = {}): Promise<T> {
  let text = await chat(env, messages, { ...opts, json: true, temperature: 0.2 }).catch(() => chat(env, messages, { ...opts, temperature: 0.2 }));
  text = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const start = text.search(/[[{]/);
  const end = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  if (start < 0 || end < start) throw new Error("AI did not return JSON");
  return JSON.parse(text.slice(start, end + 1)) as T;
}

export async function embed(env: Env, text: string): Promise<number[]> {
  const out = await embedMany(env, [text]);
  return out[0];
}

export async function embedMany(env: Env, texts: string[]): Promise<number[][]> {
  const res = (await (env.AI as unknown as { run(m: string, i: unknown, o?: unknown): Promise<unknown> }).run(
    env.AI_EMBED_MODEL,
    { text: texts.map((t) => t.slice(0, 2000)) },
    gatewayOpts(env),
  )) as { data: number[][] };
  return res.data;
}

/** Compact, model-friendly text for one item. */
export function itemToText(item: Item, columns: Column[], ctx: Parameters<typeof valueToText>[3] = {}, groupName?: string) {
  const full = withComputed(item, columns, { ...ctx, columns });
  const fields = columns
    .map((c) => {
      const v = valueToText(c, full.vals[c.id], full, ctx);
      return v ? `${c.title}: ${v}` : "";
    })
    .filter(Boolean);
  return `${item.name}${groupName ? ` [group: ${groupName}]` : ""}${fields.length ? " — " + fields.join("; ") : ""}`;
}

export function fillTemplate(tpl: string, item: Item, columns: Column[], ctx: Parameters<typeof valueToText>[3] = {}, extra: Record<string, string> = {}) {
  const full = withComputed(item, columns, { ...ctx, columns });
  return tpl.replace(/\{([^}]+)\}/g, (m, key: string) => {
    const k = key.trim();
    if (k === "item.name" || k.toLowerCase() === "name") return item.name;
    if (k === "item.id") return item.id;
    if (extra[k] !== undefined) return extra[k];
    const colKey = k.startsWith("column:") ? k.slice(7) : k;
    const col = columns.find((c) => c.id === colKey || c.title.toLowerCase() === colKey.toLowerCase());
    return col ? valueToText(col, full.vals[col.id], full, ctx) : m;
  });
}
