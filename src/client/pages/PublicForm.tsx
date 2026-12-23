// Public WorkForm page (/f/:token) — no auth, no app chrome.
// Also exports the form renderer so the board's FormView can show a pixel-identical live preview.
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { AlertCircle, Calendar, CheckCircle2, Link2, Mail, MapPin, Phone, Star } from "lucide-react";
import type { ColumnType, StatusLabel } from "../../shared/types";
import { PALETTE } from "../../shared/columns";
import { api } from "../lib/api";
import { cn, textOn } from "../lib/util";
import { Spinner } from "../components/ui";
import { Logo, Turnstile } from "./Auth";

// ---- Shared contract -------------------------------------------------------

export interface PublicField {
  columnId: string;
  label: string;
  required?: boolean;
  help?: string;
  type: ColumnType;
  settings: { labels?: StatusLabel[]; options?: { id: string; label: string; color?: string }[]; max?: number; unit?: string };
}

export interface PublicFormDef {
  title: string;
  description: string;
  submitText: string;
  fields: PublicField[];
  turnstileSiteKey: string | null;
  boardName?: string;
}

export type FormValues = Record<string, unknown>;

/** Column types a form can collect (mirrors what POST /api/public/forms/:token accepts). */
export const FORM_FIELD_TYPES: ColumnType[] = ["text", "long_text", "numbers", "email", "phone", "link", "date", "timeline", "status", "dropdown", "tags", "checkbox", "rating", "location", "color"];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isEmptyFormValue(v: unknown) {
  if (v === undefined || v === null || v === "" || v === false) return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") {
    const t = v as { from?: string; to?: string };
    if ("from" in t || "to" in t) return !t.from || !t.to;
  }
  return false;
}

/** Convert the form's local state into values shaped like column values for the API. */
export function toSubmitValues(fields: PublicField[], values: FormValues) {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = values[f.columnId];
    if (isEmptyFormValue(v)) continue;
    switch (f.type) {
      case "numbers":
      case "rating": {
        const n = typeof v === "number" ? v : parseFloat(String(v));
        if (isFinite(n)) out[f.columnId] = n;
        break;
      }
      case "link": {
        const s = String(v).trim();
        out[f.columnId] = /^[a-z]+:\/\//i.test(s) ? s : `https://${s}`;
        break;
      }
      case "checkbox":
        out[f.columnId] = true;
        break;
      case "text":
      case "long_text":
      case "email":
      case "phone":
      case "location":
        out[f.columnId] = String(v).trim();
        break;
      default:
        out[f.columnId] = v;
    }
  }
  return out;
}

/** Client-side validation. Returns a map of columnId (or "name") → message. */
export function validateForm(fields: PublicField[], name: string, values: FormValues) {
  const errs: Record<string, string> = {};
  if (!name.trim()) errs.name = "This field is required";
  for (const f of fields) {
    const v = values[f.columnId];
    if (f.required && isEmptyFormValue(v)) {
      errs[f.columnId] = "This field is required";
      continue;
    }
    if (isEmptyFormValue(v)) continue;
    if (f.type === "email" && !EMAIL_RE.test(String(v).trim())) errs[f.columnId] = "Enter a valid email address";
    if (f.type === "numbers" && !isFinite(parseFloat(String(v)))) errs[f.columnId] = "Enter a number";
  }
  return errs;
}

// ---- Field inputs ------------------------------------------------------------

function Chip({ selected, color, children, onClick, disabled }: { selected: boolean; color?: string; children: ReactNode; onClick: () => void; disabled?: boolean }) {
  const c = color ?? "#579bfc";
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn("h-9 px-4 rounded-full text-sm font-medium border-2 transition-all", selected ? "shadow-sm scale-[1.02]" : "bg-surface hover:bg-hover text-fg")}
      style={selected ? { background: c, borderColor: c, color: textOn(c) } : { borderColor: c + "66" }}
    >
      {children}
    </button>
  );
}

const iconFor: Partial<Record<ColumnType, ReactNode>> = {
  email: <Mail size={15} />,
  phone: <Phone size={15} />,
  link: <Link2 size={15} />,
  location: <MapPin size={15} />,
  date: <Calendar size={15} />,
};

export function FieldInput({ field, value, onChange, disabled }: { field: PublicField; value: unknown; onChange: (v: unknown) => void; disabled?: boolean }) {
  const s = field.settings ?? {};
  const str = typeof value === "string" || typeof value === "number" ? String(value) : "";
  const withIcon = (input: ReactNode) =>
    iconFor[field.type] ? (
      <div className="relative">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-3 pointer-events-none">{iconFor[field.type]}</span>
        {input}
      </div>
    ) : (
      input
    );
  const inputCls = cn("input h-11 text-[15px]", iconFor[field.type] && "pl-9");

  switch (field.type) {
    case "long_text":
      return <textarea className="input text-[15px] min-h-[110px] resize-y" disabled={disabled} value={str} onChange={(e) => onChange(e.target.value)} placeholder="Your answer" />;
    case "numbers":
      return (
        <div className="relative">
          <input className={cn(inputCls, s.unit && "pr-14")} type="number" inputMode="decimal" disabled={disabled} value={str} onChange={(e) => onChange(e.target.value)} placeholder="0" />
          {s.unit && <span className="absolute right-3 top-1/2 -translate-y-1/2 text-fg-3 text-sm">{s.unit}</span>}
        </div>
      );
    case "email":
      return withIcon(<input className={inputCls} type="email" autoComplete="email" disabled={disabled} value={str} onChange={(e) => onChange(e.target.value)} placeholder="name@example.com" />);
    case "phone":
      return withIcon(<input className={inputCls} type="tel" autoComplete="tel" disabled={disabled} value={str} onChange={(e) => onChange(e.target.value)} placeholder="+1 555 000 0000" />);
    case "link":
      return withIcon(<input className={inputCls} type="url" disabled={disabled} value={str} onChange={(e) => onChange(e.target.value)} placeholder="https://" />);
    case "location":
      return withIcon(<input className={inputCls} disabled={disabled} value={str} onChange={(e) => onChange(e.target.value)} placeholder="Address or place" />);
    case "date":
      return <input className="input h-11 text-[15px] max-w-[240px]" type="date" disabled={disabled} value={str} onChange={(e) => onChange(e.target.value)} />;
    case "timeline": {
      const t = (value as { from?: string; to?: string } | null) ?? {};
      return (
        <div className="flex flex-wrap items-center gap-2">
          <input className="input h-11 text-[15px] w-[200px]" type="date" aria-label="Start date" disabled={disabled} value={t.from ?? ""} onChange={(e) => onChange({ from: e.target.value, to: t.to && t.to >= e.target.value ? t.to : e.target.value })} />
          <span className="text-fg-3">→</span>
          <input className="input h-11 text-[15px] w-[200px]" type="date" aria-label="End date" disabled={disabled} min={t.from} value={t.to ?? ""} onChange={(e) => onChange({ from: t.from || e.target.value, to: e.target.value })} />
        </div>
      );
    }
    case "status": {
      const labels = s.labels ?? [];
      return (
        <div className="flex flex-wrap gap-2">
          {labels.map((l) => (
            <Chip key={l.id} disabled={disabled} selected={value === l.id} color={l.color} onClick={() => onChange(value === l.id ? null : l.id)}>
              {l.label || "—"}
            </Chip>
          ))}
          {!labels.length && <span className="text-fg-3 text-sm">No options</span>}
        </div>
      );
    }
    case "dropdown":
    case "tags": {
      const sel = Array.isArray(value) ? (value as string[]) : [];
      const opts = s.options ?? [];
      return (
        <div className="flex flex-wrap gap-2">
          {opts.map((o, i) => (
            <Chip key={o.id} disabled={disabled} selected={sel.includes(o.id)} color={o.color ?? PALETTE[i % PALETTE.length]} onClick={() => onChange(sel.includes(o.id) ? sel.filter((x) => x !== o.id) : [...sel, o.id])}>
              {o.label}
            </Chip>
          ))}
          {!opts.length && <span className="text-fg-3 text-sm">No options</span>}
        </div>
      );
    }
    case "checkbox":
      return (
        <label className="inline-flex items-center gap-2.5 cursor-pointer select-none text-[15px]">
          <input type="checkbox" className="w-5 h-5 accent-[var(--primary)]" disabled={disabled} checked={value === true} onChange={(e) => onChange(e.target.checked)} />
          Yes
        </label>
      );
    case "rating": {
      const max = s.max ?? 5;
      const n = typeof value === "number" ? value : 0;
      return (
        <div className="flex items-center gap-1">
          {Array.from({ length: max }, (_, i) => i + 1).map((k) => (
            <button key={k} type="button" disabled={disabled} aria-label={`${k} star${k > 1 ? "s" : ""}`} className="p-0.5 hover:scale-110 transition-transform" onClick={() => onChange(n === k ? null : k)}>
              <Star size={28} className={k <= n ? "fill-[#ffcb00] text-[#ffcb00]" : "text-line"} />
            </button>
          ))}
        </div>
      );
    }
    case "color": {
      const cur = str || "";
      return (
        <div className="flex flex-wrap items-center gap-1.5">
          {PALETTE.slice(0, 12).map((c) => (
            <button key={c} type="button" disabled={disabled} aria-label={c} className={cn("w-8 h-8 rounded-full hover:scale-110 transition-transform", cur === c && "ring-2 ring-offset-2 ring-primary ring-offset-surface")} style={{ background: c }} onClick={() => onChange(cur === c ? null : c)} />
          ))}
          <label className="w-8 h-8 rounded-full border-2 border-dashed border-line overflow-hidden cursor-pointer relative" title="Custom colour">
            <input type="color" disabled={disabled} className="absolute inset-0 opacity-0 cursor-pointer" value={cur || "#579bfc"} onChange={(e) => onChange(e.target.value)} />
            <span className="block w-full h-full" style={{ background: cur && !PALETTE.includes(cur) ? cur : "transparent" }} />
          </label>
        </div>
      );
    }
    default:
      return <input className={inputCls} disabled={disabled} value={str} onChange={(e) => onChange(e.target.value)} placeholder="Your answer" />;
  }
}

/** The form card itself — used by the public page and by the builder's live preview. */
export function FormBody({
  def,
  name,
  setName,
  values,
  setValues,
  errors = {},
  onSubmit,
  busy,
  disabled,
  footer,
  nameLabel = "Name",
}: {
  def: Pick<PublicFormDef, "title" | "description" | "submitText" | "fields">;
  name: string;
  setName: (v: string) => void;
  values: FormValues;
  setValues: (fn: (v: FormValues) => FormValues) => void;
  errors?: Record<string, string>;
  onSubmit?: (e: FormEvent) => void;
  busy?: boolean;
  disabled?: boolean;
  footer?: ReactNode;
  nameLabel?: string;
}) {
  return (
    <form onSubmit={(e) => (onSubmit ? onSubmit(e) : e.preventDefault())} noValidate className="card overflow-hidden">
      <div className="h-2 bg-gradient-to-r from-primary via-brand to-[#ff158a]" />
      <div className="px-6 sm:px-10 pt-8 pb-6 border-b border-line-soft">
        <h1 className="text-[28px] font-bold leading-tight break-words">{def.title || "Untitled form"}</h1>
        {def.description && <p className="text-fg-2 mt-2 whitespace-pre-wrap text-[15px] leading-relaxed">{def.description}</p>}
      </div>
      <div className="px-6 sm:px-10 py-6 grid gap-6">
        <FieldShell label={nameLabel} required error={errors.name}>
          <input className="input h-11 text-[15px]" disabled={disabled} value={name} onChange={(e) => setName(e.target.value)} placeholder="Your answer" maxLength={500} />
        </FieldShell>
        {def.fields.map((f) => (
          <FieldShell key={f.columnId} label={f.label} required={f.required} help={f.help} error={errors[f.columnId]}>
            <FieldInput field={f} disabled={disabled} value={values[f.columnId]} onChange={(v) => setValues((cur) => ({ ...cur, [f.columnId]: v }))} />
          </FieldShell>
        ))}
        {footer}
        <div>
          <button type="submit" className="btn-primary h-11 px-8 text-[15px]" disabled={busy}>
            {busy ? <Spinner size={16} className="text-white" /> : def.submitText || "Submit"}
          </button>
        </div>
      </div>
    </form>
  );
}

function FieldShell({ label, required, help, error, children }: { label: string; required?: boolean; help?: string; error?: string; children: ReactNode }) {
  return (
    <div>
      <div className="text-[15px] font-semibold mb-1">
        {label}
        {required && <span className="text-danger ml-0.5">*</span>}
      </div>
      {help && <div className="text-sm text-fg-2 mb-2 whitespace-pre-wrap">{help}</div>}
      <div className={cn(!help && "mt-1.5")}>{children}</div>
      {error && (
        <div className="text-danger text-sm mt-1.5 flex items-center gap-1">
          <AlertCircle size={14} /> {error}
        </div>
      )}
    </div>
  );
}

// ---- Page ---------------------------------------------------------------------

function PoweredBy() {
  return (
    <Link to="/" className="inline-flex items-center gap-2 text-sm text-fg-2 hover:text-fg">
      Powered by <Logo size={18} /> <span className="font-semibold">ProjectOS</span>
    </Link>
  );
}

export default function PublicFormPage() {
  const { token } = useParams();
  const [def, setDef] = useState<PublicFormDef | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [values, setValuesState] = useState<FormValues>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileKey, setTurnstileKey] = useState(0);

  useEffect(() => {
    if (!token) return;
    setDef(null);
    setLoadError(null);
    api
      .get<PublicFormDef>(`/public/forms/${token}`)
      .then((d) => {
        setDef(d);
        document.title = `${d.title} · ProjectOS`;
      })
      .catch((e: Error) => setLoadError(e.message || "This form is not available"));
  }, [token]);

  const setValues = useCallback((fn: (v: FormValues) => FormValues) => setValuesState(fn), []);
  const onToken = useCallback((t: string) => setTurnstileToken(t), []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!def || !token) return;
    const errs = validateForm(def.fields, name, values);
    setErrors(errs);
    setSubmitError("");
    if (Object.keys(errs).length) {
      requestAnimationFrame(() => document.querySelector("form .text-danger")?.scrollIntoView({ behavior: "smooth", block: "center" }));
      return;
    }
    if (def.turnstileSiteKey && !turnstileToken) {
      setSubmitError("Please complete the verification above.");
      return;
    }
    setBusy(true);
    try {
      const r = await api.post<{ ok: boolean; message?: string }>(`/public/forms/${token}`, {
        name: name.trim(),
        values: toSubmitValues(def.fields, values),
        turnstileToken: turnstileToken || undefined,
      });
      setDone(r.message || "Thanks! Your response has been recorded.");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      setSubmitError((err as Error).message);
      // tokens are single-use: get a fresh challenge
      setTurnstileToken("");
      setTurnstileKey((k) => k + 1);
    } finally {
      setBusy(false);
    }
  };

  const reset = () => {
    setName("");
    setValuesState({});
    setErrors({});
    setSubmitError("");
    setDone(null);
    setTurnstileToken("");
    setTurnstileKey((k) => k + 1);
  };

  return (
    <div className="min-h-full bg-bg overflow-y-auto">
      <div className="h-48 bg-gradient-to-br from-primary to-brand" />
      <div className="max-w-[680px] mx-auto px-4 -mt-36 pb-12">
        <div className="flex items-center gap-2 text-white mb-5">
          <Logo size={26} />
          <span className="font-semibold text-lg">{def?.boardName ?? "ProjectOS"}</span>
        </div>

        {!def && !loadError && (
          <div className="card p-16 flex justify-center">
            <Spinner size={28} />
          </div>
        )}

        {loadError && (
          <div className="card p-10 text-center">
            <div className="text-5xl mb-3">📭</div>
            <h1 className="text-xl font-semibold">This form isn't available</h1>
            <p className="text-fg-2 mt-2">{/closed/i.test(loadError) ? "The owner has stopped accepting responses." : "The link may be incorrect or the form was removed."}</p>
          </div>
        )}

        {def && done !== null && (
          <div className="card overflow-hidden text-center">
            <div className="h-2 bg-gradient-to-r from-primary via-brand to-[#ff158a]" />
            <div className="p-10">
              <CheckCircle2 size={56} className="mx-auto text-success mb-4 animate-celebrate" />
              <h1 className="text-2xl font-bold">{def.title}</h1>
              <p className="text-fg-2 mt-3 text-[15px] whitespace-pre-wrap">{done}</p>
              <button className="btn-outline mt-6" onClick={reset}>
                Submit another response
              </button>
            </div>
          </div>
        )}

        {def && done === null && (
          <FormBody
            def={def}
            name={name}
            setName={setName}
            values={values}
            setValues={setValues}
            errors={errors}
            onSubmit={submit}
            busy={busy}
            footer={
              <>
                {def.turnstileSiteKey && <Turnstile key={turnstileKey} siteKey={def.turnstileSiteKey} onToken={onToken} action="form" />}
                {submitError && (
                  <div className="rounded-md bg-danger/10 text-danger text-sm px-3 py-2 flex items-center gap-2">
                    <AlertCircle size={15} /> {submitError}
                  </div>
                )}
              </>
            }
          />
        )}

        <div className="text-center mt-8">
          <PoweredBy />
        </div>
      </div>
    </div>
  );
}
