// Public API reference, rendered from the OpenAPI document the Worker generates from its own routes.
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Copy, Download, Menu } from "lucide-react";
import { toast } from "../lib/toast";
import { cn } from "../lib/util";
import { PageLoader } from "../components/ui";

interface Schema { type?: string | string[]; description?: string; enum?: string[]; default?: unknown; properties?: Record<string, Schema>; required?: string[]; items?: Schema; anyOf?: Schema[]; oneOf?: Schema[]; format?: string; minimum?: number; maximum?: number; maxItems?: number }
interface Op {
  operationId: string;
  tags: string[];
  summary: string;
  description?: string;
  parameters: { name: string; in: "path" | "query"; required: boolean; description?: string; schema: Schema }[];
  requestBody?: { content: Record<string, { schema: Schema; example?: Record<string, unknown> }> };
  responses: Record<string, { content?: Record<string, { example?: unknown }> }>;
}
interface Spec { servers: { url: string }[]; tags: { name: string }[]; paths: Record<string, Record<string, Op>> }

const slug = (s: string) => s.toLowerCase().replace(/\W+/g, "-");
const METHOD: Record<string, string> = { get: "text-success", post: "text-primary", patch: "text-warning", delete: "text-danger" };

/** `code`, **bold** */
const Rich = ({ text }: { text: string }) => (
  <>{text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((s, i) => (s.startsWith("`") ? <code key={i} className="kbd">{s.slice(1, -1)}</code> : s.startsWith("**") ? <strong key={i} className="text-fg">{s.slice(2, -2)}</strong> : s))}</>
);

const typeOf = (s: Schema): string => {
  if (s.enum) return s.enum.join(" | ");
  if (s.oneOf) return "object";
  if (s.anyOf) return [...new Set(s.anyOf.map(typeOf))].join(" | ");
  if (s.format === "date") return "date (YYYY-MM-DD)";
  if (s.type === "array") return `list of ${!s.items || s.items.enum ? "values" : typeOf(s.items) === "object" ? "objects" : typeOf(s.items) === "string" ? "strings" : typeOf(s.items)}`;
  return Array.isArray(s.type) ? s.type.join(" | ") : (s.type ?? "any");
};

function Code({ children, label }: { children: string; label?: string }) {
  return (
    <div className="relative min-w-0">
      {label && <div className="text-xs text-fg-3 mb-1.5">{label}</div>}
      <pre className="bg-surface-2 border border-line-soft rounded-lg p-3 pr-10 text-xs leading-5 overflow-x-auto" tabIndex={0}>{children}</pre>
      <button className={cn("icon-btn absolute right-1.5 bg-surface-2", label ? "top-7" : "top-1.5")} aria-label="Copy" onClick={() => { navigator.clipboard.writeText(children); toast("Copied"); }}><Copy size={13} /></button>
    </div>
  );
}

const hasDefault = (s: Schema) => s.default !== undefined && s.default !== "" && typeof s.default !== "object";

function Fields({ title, rows }: { title: string; rows: { name: string; required: boolean; schema: Schema; description?: string }[] }) {
  if (!rows.length) return null;
  return (
    <div>
      <div className="text-xs text-fg-3 mb-1.5">{title}</div>
      <dl className="divide-y divide-line-soft border-y border-line-soft">
        {rows.map((f) => (
          <div key={f.name} className="py-2 text-sm">
            <dt className="flex flex-wrap items-baseline gap-x-2"><code className="text-fg font-medium">{f.name}</code><span className="text-xs text-fg-3 break-words min-w-0">{typeOf(f.schema)}</span>{f.required && <span className="text-xs text-warning">required</span>}</dt>
            {(f.description || hasDefault(f.schema) || (f.schema.maximum ?? 1e9) < 1e6) && (
              <dd className="text-fg-2 mt-0.5">{f.description && <><Rich text={f.description} />. </>}{hasDefault(f.schema) && <>Default <code className="kbd">{String(f.schema.default)}</code>. </>}{(f.schema.maximum ?? 1e9) < 1e6 && <>Up to {f.schema.maximum}.</>}</dd>
            )}
          </div>
        ))}
      </dl>
    </div>
  );
}

const SAMPLE: Record<string, unknown> = { workspace_id: "ws_3Lp0", name: "Draft homepage copy", title: "Launch plan", text: "First draft is ready for review.", type: "status", url: "https://example.com/hooks/projectos", items: [{ name: "Draft homepage copy" }, { name: "Review copy", group: "Next" }], values: { Status: "Done", Owner: "maya@example.com" }, description: "Q2 relaunch", content: "# Launch plan", enabled: false, add_options: ["Waiting"], options: ["Open", "Done"] };

function curl(base: string, method: string, path: string, op: Op) {
  const need = op.parameters.filter((p) => p.in === "query" && p.required).map((p) => `${p.name}=homepage`);
  const lines = [`curl ${method === "get" ? "" : `-X ${method.toUpperCase()} `}"${base}${path}${need.length ? `?${need.join("&")}` : ""}"`, `-H "Authorization: Bearer $PROJECTOS_TOKEN"`];
  const { schema: json, example } = op.requestBody?.content["application/json"] ?? {};
  if (json) {
    const props = Object.keys(json.properties ?? {});
    const pick = json.required?.length ? [...json.required, ...(props.includes("values") ? ["values"] : [])] : props.filter((k) => k in SAMPLE && k !== "url").slice(0, 2);
    const body = example ?? Object.fromEntries(pick.map((k) => [k, SAMPLE[k] ?? "…"]));
    lines.push(`-H "Content-Type: application/json"`, `-d '${JSON.stringify(body)}'`);
  } else if (op.requestBody) lines.push(`-F "file=@brief.pdf"`);
  if (path.startsWith("/files/") && method === "get") lines.push("-o brief.pdf");
  return lines.join(" \\\n  ");
}

function Endpoint({ base, method, path, op }: { base: string; method: string; path: string; op: Op }) {
  const json = op.requestBody?.content["application/json"]?.schema;
  const status = Object.keys(op.responses).find((s) => s !== "default")!;
  const example = op.responses[status].content?.["application/json"]?.example;
  return (
    <section id={op.operationId} className="scroll-mt-4 py-8 border-t border-line-soft first-of-type:border-0 first-of-type:pt-0">
      <h3 className="text-lg font-semibold">{op.summary}</h3>
      <div className="font-mono text-[13px] mt-1 break-all"><span className={cn("font-semibold uppercase mr-2", METHOD[method])}>{method}</span><span className="text-fg-2">{path}</span></div>
      {op.description && <p className="text-sm text-fg-2 mt-3 max-w-[68ch]"><Rich text={op.description} /></p>}
      <div className="grid xl:grid-cols-2 gap-6 mt-4">
        <div className="space-y-5 min-w-0">
          <Fields title="Query parameters" rows={op.parameters.filter((p) => p.in === "query")} />
          {json && <Fields title="Body (JSON)" rows={Object.entries(json.properties ?? {}).map(([name, s]) => ({ name, schema: s, description: s.description, required: !!json.required?.includes(name) }))} />}
          {!json && !op.parameters.some((p) => p.in === "query") && <p className="text-sm text-fg-3">{op.requestBody ? "One form field: file." : "No parameters."}</p>}
        </div>
        <div className="space-y-4 min-w-0">
          <Code label="Request">{curl(base, method, path, op)}</Code>
          {example ? <Code label={`Response ${status}`}>{JSON.stringify(example, null, 2)}</Code> : <p className="text-xs text-fg-3">{status === "204" ? "Returns 204 with no body." : "Returns the file itself."}</p>}
        </div>
      </div>
    </section>
  );
}

const VALUES: [string, string, string][] = [
  ["Status", '"Done"', "Label text, any capitals"],
  ["Dropdown, tags", '["Web", "SEO"]', "Unknown tags are created. Unknown dropdown options are refused"],
  ["People", '["maya@example.com"]', "Email, name, id or `me`. Read back as `{ id, name }`"],
  ["Date", '"2026-03-09" or "2026-03-09 14:30"', ""],
  ["Timeline", '{ "from": "2026-03-01", "to": "2026-03-14" }', ""],
  ["Numbers, rating", "6.5", ""],
  ["Checkbox", "true", ""],
  ["Link", '{ "url": "https://…", "text": "Brief" }', "A plain URL works too"],
  ["Linked items, dependencies", '["i_4kX9"]', "Item ids. Read back as `{ id, name }`"],
  ["Text, email, phone, location", '"Any text"', ""],
];

const TRIGGERS: [string, string, string][] = [
  ["status_changed", "column, from, to", "`from` and `to` are labels. Leave them out to match any"],
  ["column_changed", "column", "Leave `column` out to match every column"],
  ["person_assigned", "column, person", "Both optional"],
  ["item_created", "group", "Optional"],
  ["item_moved_to_group", "group", "Optional"],
  ["subitem_created, update_created, form_submitted", "", "`update_created` means someone commented"],
  ["date_arrives", "column, days, hour", "`days` moves it: -2 is two days before the date"],
  ["recurring", "every, weekday, day_of_month, hour", "`every` is day, weekday, week or month. Only actions marked * can follow"],
];
const ACTIONS: [string, string, string][] = [
  ["set_status", "column, value", ""],
  ["set_column", "column, value", "Same values as items. See Column values"],
  ["clear_column, set_date_today", "column", ""],
  ["assign_person", "column, people", "Added to whoever is there already"],
  ["ai_fill", "column, prompt", ""],
  ["move_to_group", "group", ""],
  ["create_item *", "name, group", ""],
  ["create_subitem", "name", ""],
  ["duplicate_item, archive_item, delete_item", "", ""],
  ["notify *, send_email *", "people, people_column, text", "Send `people`, `people_column` or both"],
  ["create_update", "text", "Posts a comment on the item"],
  ["webhook *", "url", "POSTs the item to your URL"],
  ["wait *", "minutes", "Pauses before the next action"],
];
const WIDGETS: [string, string, string][] = [
  ["number", "column, calc", "`{ value, items }`"],
  ["chart", "column, calc, group_by, chart", "`{ points: [{ label, value, items }] }`"],
  ["battery", "column (status)", "`{ total, done, percent_done, labels }`"],
  ["workload", "column (people)", "`{ people: [{ id, name, items, by_status }] }`"],
  ["list", "column (date), show, days, limit", "`{ total, overdue, items }`"],
  ["goal", "goal_id", "`{ goal_id, title, status, progress }`"],
  ["countdown", "date", "`{ days_left }`"],
  ["text", "text", "`{ text }`"],
];

const Table = ({ head, rows }: { head: string[]; rows: [string, string, string][] }) => (
  <div className="overflow-x-auto"><table className="w-full text-sm min-w-[560px]"><thead><tr className="text-left text-xs text-fg-3 border-b border-line">{head.map((h) => <th key={h} className="font-normal py-2 pr-4">{h}</th>)}</tr></thead>
    <tbody>{rows.map(([a, b, c]) => <tr key={a} className="border-b border-line-soft align-top"><td className="py-2 pr-4">{a}</td><td className="py-2 pr-4 font-mono text-xs leading-5">{b}</td><td className="py-2 text-fg-2"><Rich text={c} /></td></tr>)}</tbody></table></div>
);

const VERIFY = `import { createHmac, timingSafeEqual } from "node:crypto";

// rawBody: the request body exactly as received, before parsing
function isFromProjectOS(rawBody, signatureHeader, secret) {
  const expected = "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
  return signatureHeader?.length === expected.length &&
    timingSafeEqual(Buffer.from(signatureHeader), Buffer.from(expected));
}`;

const GUIDES = [["authentication", "Authentication"], ["values", "Column values"], ["automation-guide", "Automations"], ["widget-guide", "Dashboard widgets"], ["paging", "Paging and limits"], ["errors", "Errors"], ["webhook-guide", "Receiving webhooks"]] as const;

export default function Developers() {
  const [spec, setSpec] = useState<Spec | null>(null);
  const [failed, setFailed] = useState(false);
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    document.title = "ProjectOS API";
    fetch("/api/v1/openapi.json").then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then(setSpec).catch(() => setFailed(true));
  }, []);
  useEffect(() => {
    if (spec && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, [spec]);
  if (failed) return <div className="h-full grid place-items-center text-fg-2 text-sm p-6">The API reference didn't load. Refresh to try again.</div>;
  if (!spec) return <div className="h-full flex"><PageLoader /></div>;

  const base = spec.servers[0].url;
  const ops = Object.entries(spec.paths).flatMap(([path, ms]) => Object.entries(ms).map(([method, op]) => ({ path, method, op })));
  const nav = (
    <nav aria-label="API reference" className="text-sm space-y-5 p-5" onClick={(e) => (e.target as HTMLElement).closest("a") && setMenu(false)}>
      <div className="space-y-1">
        <div className="panel-title mb-1.5">Guide</div>
        {GUIDES.map(([id, label]) => <a key={id} href={`#${id}`} className="block py-0.5 text-fg-2 hover:text-fg">{label}</a>)}
      </div>
      {spec.tags.map((t) => (
        <div key={t.name} className="space-y-1">
          <div className="panel-title mb-1.5">{t.name}</div>
          {ops.filter((o) => o.op.tags[0] === t.name).map((o) => <a key={o.op.operationId} href={`#${o.op.operationId}`} className="block py-0.5 text-fg-2 hover:text-fg">{o.op.summary}</a>)}
        </div>
      ))}
    </nav>
  );
  return (
    <div className="h-full flex flex-col">
      <header className="h-14 shrink-0 border-b border-line-soft flex items-center gap-3 px-4 sm:px-6">
        <button className="icon-btn lg:hidden" aria-label="Contents" aria-expanded={menu} onClick={() => setMenu(!menu)}><Menu size={18} /></button>
        <Link to="/" className="flex items-center gap-2 font-semibold"><img src="/favicon.svg" width={24} height={24} alt="" /> ProjectOS <span className="text-fg-3 font-normal">API</span></Link>
        <div className="flex-1" />
        <a className="btn-ghost btn-sm" href="/api/v1/openapi.json" download="projectos-openapi.json" aria-label="Download the OpenAPI file"><Download size={14} /> <span className="hidden sm:inline">OpenAPI</span></a>
        <Link className="btn-primary btn-sm" to="/account?tab=api">Get a token</Link>
      </header>
      <div className="flex-1 min-h-0 flex relative">
        <aside className={cn("w-64 shrink-0 border-r border-line-soft overflow-y-auto lg:block", menu ? "absolute inset-y-0 left-0 z-20 bg-surface shadow-pop" : "hidden")}>{nav}</aside>
        <main className="flex-1 min-w-0 overflow-y-auto">
          <div className="max-w-[1100px] px-4 sm:px-8 py-8">
            <h1 className="text-2xl font-semibold">ProjectOS API</h1>
            <p className="text-fg-2 mt-2 max-w-[68ch]">Read and change everything on your boards from your own code. Requests and responses are JSON, and use the names you see in ProjectOS: column titles, label text, people's emails.</p>

            <section id="authentication" className="scroll-mt-4 mt-10">
              <h2 className="text-xl font-semibold mb-2">Authentication</h2>
              <p className="text-sm text-fg-2 mb-4 max-w-[68ch]">Create a token under <Link className="text-primary underline" to="/account?tab=api">My account → API tokens</Link> and send it with every request. It acts as you: it sees what you can see and changes what you can change. Read-only tokens can only use GET.</p>
              <Code>{`curl "${base}/me" \\\n  -H "Authorization: Bearer dw_…"`}</Code>
            </section>

            <section id="values" className="scroll-mt-4 mt-10">
              <h2 className="text-xl font-semibold mb-2">Column values</h2>
              <p className="text-sm text-fg-2 mb-4 max-w-[68ch]">Items carry their column values in <code className="kbd">values</code>, keyed by column title. You can write with the title or the column id. Send <code className="kbd">null</code> to clear a value. Formulas, progress, files and other automatic columns are returned but can't be set.</p>
              <Table head={["Column type", "Value", "Notes"]} rows={VALUES} />
            </section>

            <section id="automation-guide" className="scroll-mt-4 mt-10">
              <h2 className="text-xl font-semibold mb-2">Automations</h2>
              <p className="text-sm text-fg-2 mb-4 max-w-[68ch]">An automation is one <code className="kbd">trigger</code>, optional <code className="kbd">conditions</code> and up to ten <code className="kbd">actions</code>, all with the names on your board. People are names, emails or ids, and <code className="kbd">creator</code> means whoever made the item. Text can include <code className="kbd">{"{item.name}"}</code>, <code className="kbd">{"{board.name}"}</code> or any <code className="kbd">{"{Column title}"}</code>. Hours are 0 to 23 in UTC.</p>
              <Table head={["Trigger", "Fields", "Notes"]} rows={TRIGGERS} />
              <div className="h-6" />
              <Table head={["Action", "Fields", "Notes"]} rows={ACTIONS} />
              <p className="text-sm text-fg-2 mt-4 max-w-[68ch]">A condition is <code className="kbd">{'{ "column": "Priority", "op": "is", "value": "High" }'}</code>. The column can also be <code className="kbd">name</code> or <code className="kbd">group</code>. Labels and people use is and is_not, numbers gt and lt, dates before and after (a date, <code className="kbd">today</code>, <code className="kbd">tomorrow</code>, <code className="kbd">yesterday</code> or <code className="kbd">next_week</code>), and text contains and not_contains. Every type except checkboxes takes empty and not_empty.</p>
            </section>

            <section id="widget-guide" className="scroll-mt-4 mt-10">
              <h2 className="text-xl font-semibold mb-2">Dashboard widgets</h2>
              <p className="text-sm text-fg-2 mb-4 max-w-[68ch]">Each type has its own <code className="kbd">settings</code>. The first five also take <code className="kbd">board_ids</code>, to use only some of the dashboard's boards, and <code className="kbd">filters</code>, written like automation conditions. Filters on people can use <code className="kbd">me</code> as the op, and checkboxes use not_empty and empty.</p>
              <Table head={["Type", "Settings", "Result from /dashboards/{id}/data"]} rows={WIDGETS} />
              <p className="text-sm text-fg-2 mt-4 max-w-[68ch]"><code className="kbd">calc</code> is count, sum, avg, min or max. <code className="kbd">group_by</code> is a column title or <code className="kbd">group</code>. <code className="kbd">chart</code> is bar, pie, donut or line. <code className="kbd">show</code> is both, overdue or upcoming. Columns with the same title and type count as one across boards.</p>
            </section>

            <section id="paging" className="scroll-mt-4 mt-10">
              <h2 className="text-xl font-semibold mb-2">Paging and limits</h2>
              <p className="text-sm text-fg-2 max-w-[68ch]">Paged lists return <code className="kbd">data</code>, <code className="kbd">total</code> and <code className="kbd">next_offset</code>. Pass <code className="kbd">next_offset</code> back as <code className="kbd">offset</code> until it's <code className="kbd">null</code>. Each user gets about 600 operations a minute. Most requests use one to three, and every item in a batch counts. Over the limit you get a 429: wait for the seconds in <code className="kbd">Retry-After</code>.</p>
            </section>

            <section id="errors" className="scroll-mt-4 mt-10">
              <h2 className="text-xl font-semibold mb-2">Errors</h2>
              <p className="text-sm text-fg-2 mb-4 max-w-[68ch]">Failed requests return a 4xx or 5xx status and a message that says what to change. Things you don't have access to answer 404, the same as things that don't exist.</p>
              <Code>{JSON.stringify({ error: { code: "invalid_request", message: '"Nope" isn\'t a label of Status. Labels: Working on it, Done, Stuck.' } }, null, 2)}</Code>
              <p className="text-sm text-fg-2 mt-3 max-w-[68ch]">Codes: <code>invalid_request</code> (400), <code>unauthorized</code> (401), <code>forbidden</code> (403), <code>not_found</code> (404), <code>conflict</code> (409), <code>rate_limited</code> (429), <code>internal_error</code> (500).</p>
            </section>

            <section id="webhook-guide" className="scroll-mt-4 mt-10 mb-10">
              <h2 className="text-xl font-semibold mb-2">Receiving webhooks</h2>
              <p className="text-sm text-fg-2 mb-4 max-w-[68ch]">A webhook sends a POST to your URL when something changes on a board. Answer with a 2xx within 10 seconds. Anything else is retried after 1 minute, 5 minutes, 30 minutes, 2 hours and 6 hours. <code className="kbd">X-ProjectOS-Event</code> names the event, and <code className="kbd">X-ProjectOS-Delivery</code> stays the same across retries, so you can skip ones you've already handled.</p>
              <div className="grid xl:grid-cols-2 gap-6">
                <Code label="Check the signature (Node.js)">{VERIFY}</Code>
                <Code label="Example delivery">{JSON.stringify({ event: { type: "column.changed", workspaceId: "ws_3Lp0", boardId: "b_7Qm2", itemId: "i_4kX9", userId: "u_81", columnId: "status_x81Kd2", oldValue: { label: "l_1" }, newValue: { label: "l_2" }, at: 1772443800000 }, item: { id: "i_4kX9", name: "Draft homepage copy", group_id: "g_1aZ8", vals: { status_x81Kd2: { label: "l_2" } }, updated_at: 1772443800000 } }, null, 2)}</Code>
              </div>
              <p className="text-sm text-fg-2 mt-3 max-w-[68ch]">Deliveries use internal ids. Get <code className="kbd">/items/{"{id}"}</code> for readable values.</p>
            </section>

            {spec.tags.map((t) => (
              <div key={t.name} id={slug(t.name)} className="mt-10">
                <h2 className="text-xl font-semibold mb-4">{t.name}</h2>
                {ops.filter((o) => o.op.tags[0] === t.name).map((o) => <Endpoint key={o.op.operationId} base={base} {...o} />)}
              </div>
            ))}
          </div>
        </main>
      </div>
    </div>
  );
}
