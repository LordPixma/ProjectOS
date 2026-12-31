// WorkForms builder: edit questions on the left, live preview on the right.
// Persists to view.settings.form; submissions arrive as new items via /f/:token.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Copy, ExternalLink, Eye, GripVertical, Lock, Plus, Settings2, Trash2, Type } from "lucide-react";
import type { Column, ColumnType, FormSettings, ViewSettings } from "../../shared/types";
import { COLUMN_TYPE_MAP } from "../../shared/columns";
import { useBoardCtx } from "../lib/board";
import { cn } from "../lib/util";
import { toast } from "../lib/toast";
import { Dropdown, Icon, MenuDivider, MenuItem, MenuLabel, Switch } from "../components/ui";
import { FORM_FIELD_TYPES, FormBody, type FormValues, type PublicField } from "../pages/PublicForm";
import type { ViewProps } from "./types";

type Field = FormSettings["fields"][number];

const NEW_COLUMN_TYPES: ColumnType[] = ["text", "long_text", "email", "phone", "status", "dropdown", "date", "numbers", "link", "checkbox", "rating"];

export default function FormView({ view, updateSettings }: ViewProps) {
  const b = useBoardCtx();
  const readOnly = !b.canManage;
  const columns = useMemo(() => b.derived.columns.filter((c) => !c.is_subitem), [b.derived.columns]);
  const eligible = useMemo(() => columns.filter((c) => FORM_FIELD_TYPES.includes(c.type)), [columns]);
  const groups = b.derived.groups;

  const defaults = useCallback(
    (): FormSettings => ({
      title: b.bundle.board.name,
      description: "",
      fields: eligible.slice(0, 5).map((c) => ({ columnId: c.id })),
      groupId: groups[0]?.id,
      submitText: "Submit",
      successMessage: "Thanks! Your response has been recorded.",
      isPublic: true,
    }),
    [b.bundle.board.name, eligible, groups],
  );

  const [form, setForm] = useState<FormSettings>(() => view.settings.form ?? defaults());
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef(form);
  latest.current = form;

  // Persist defaults the first time so the public link works immediately.
  useEffect(() => {
    if (!view.settings.form && !readOnly) updateSettings({ form: latest.current } as Partial<ViewSettings>);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.id]);

  // Take remote changes (another editor) when we have nothing pending.
  useEffect(() => {
    if (view.settings.form && !dirty.current) setForm(view.settings.form);
  }, [view.settings.form]);

  // Flush on unmount / view switch.
  useEffect(
    () => () => {
      if (dirty.current) {
        clearTimeout(timer.current);
        dirty.current = false;
        updateSettings({ form: latest.current });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view.id],
  );

  const change = (p: Partial<FormSettings>) => {
    if (readOnly) return;
    setForm((f) => ({ ...f, ...p }));
    dirty.current = true;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      dirty.current = false;
      updateSettings({ form: latest.current });
    }, 600);
  };

  const fields = form.fields.filter((f) => columns.some((c) => c.id === f.columnId));
  const used = new Set(fields.map((f) => f.columnId));
  const unused = eligible.filter((c) => !used.has(c.id));
  const colOf = (id: string) => columns.find((c) => c.id === id);
  const setField = (columnId: string, p: Partial<Field>) => change({ fields: fields.map((f) => (f.columnId === columnId ? { ...f, ...p } : f)) });
  const removeField = (columnId: string) => change({ fields: fields.filter((f) => f.columnId !== columnId) });
  const moveField = (columnId: string, dir: -1 | 1) => {
    const i = fields.findIndex((f) => f.columnId === columnId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= fields.length) return;
    change({ fields: arrayMove(fields, i, j) });
  };
  const addColumnField = (c: Column) => change({ fields: [...fields, { columnId: c.id }] });
  const createColumn = async (type: ColumnType) => {
    const def = COLUMN_TYPE_MAP[type];
    const col = await b.actions.addColumn({ title: def?.label ?? "Question", type, settings: def?.defaultSettings?.() }).catch(() => null);
    if (col) change({ fields: [...latest.current.fields, { columnId: col.id }] });
  };

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = fields.findIndex((f) => f.columnId === e.active.id);
    const to = fields.findIndex((f) => f.columnId === e.over!.id);
    if (from >= 0 && to >= 0) change({ fields: arrayMove(fields, from, to) });
  };

  const link = view.public_token ? `${location.origin}/f/${view.public_token}` : null;
  const isPublic = form.isPublic !== false;
  const copy = async () => {
    if (!link) return;
    await navigator.clipboard.writeText(link).catch(() => undefined);
    toast("Form link copied", { icon: "🔗", kind: "success" });
  };

  // ---- preview state ----
  const [pvName, setPvName] = useState("");
  const [pvValues, setPvValues] = useState<FormValues>({});
  const setPv = useCallback((fn: (v: FormValues) => FormValues) => setPvValues(fn), []);
  const previewFields: PublicField[] = fields
    .map((f): PublicField | null => {
      const c = colOf(f.columnId);
      if (!c) return null;
      return { columnId: c.id, label: f.label || c.title, required: f.required, help: f.help, type: c.type, settings: { labels: c.settings.labels, options: c.settings.options, max: c.settings.max, unit: c.settings.unit } };
    })
    .filter((x): x is PublicField => !!x);

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden border-t border-line-soft">
      {/* ---- Builder ---- */}
      <aside className="w-[420px] shrink-0 border-r border-line-soft bg-surface flex flex-col min-h-0">
        <div className="px-4 py-3 border-b border-line-soft flex items-center gap-2">
          <Switch checked={isPublic} onChange={(v) => change({ isPublic: v })} label={isPublic ? "Accepting responses" : "Form closed"} />
          <div className="flex-1" />
          <button className="btn-outline btn-sm" disabled={!link || !isPublic} onClick={copy} title={link ?? ""}>
            <Copy size={13} /> Copy link
          </button>
          <a className={cn("btn-ghost btn-sm", (!link || !isPublic) && "pointer-events-none opacity-50")} href={link ?? undefined} target="_blank" rel="noreferrer" title="Open form">
            <ExternalLink size={13} />
          </a>
        </div>
        {link && (
          <div className="px-4 py-2 border-b border-line-soft bg-surface-2 flex items-center gap-2 text-xs">
            {isPublic ? <Eye size={13} className="text-success shrink-0" /> : <Lock size={13} className="text-fg-3 shrink-0" />}
            <input readOnly className="flex-1 bg-transparent text-fg-2 outline-none truncate" value={link} onFocus={(e) => e.target.select()} />
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-4 grid gap-5 content-start">
          {readOnly && <div className="text-xs text-fg-2 bg-surface-2 rounded-md px-3 py-2">You have view-only access to this board, so the form can't be edited.</div>}
          <section className="grid gap-2">
            <label className="label">Form title</label>
            <input className="input font-semibold" disabled={readOnly} value={form.title} onChange={(e) => change({ title: e.target.value })} placeholder="Form title" />
            <label className="label mt-1">Description</label>
            <textarea className="input min-h-[70px] resize-y" disabled={readOnly} value={form.description ?? ""} onChange={(e) => change({ description: e.target.value })} placeholder="Tell people what this form is for" />
          </section>

          <section>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-semibold">Questions</h3>
              <span className="text-xs text-fg-3">{fields.length + 1} total</span>
            </div>
            <div className="rounded-lg border border-line-soft bg-surface-2 px-3 py-2.5 mb-2 flex items-center gap-2 text-sm">
              <Type size={15} className="text-fg-3" />
              <span className="flex-1 font-medium">Name</span>
              <span className="text-[11px] text-fg-3">{b.bundle.board.item_noun || "Item"} name · required</span>
            </div>
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
              <SortableContext items={fields.map((f) => f.columnId)} strategy={verticalListSortingStrategy}>
                <div className="grid gap-2">
                  {fields.map((f, i) => (
                    <FieldRow
                      key={f.columnId}
                      field={f}
                      column={colOf(f.columnId)!}
                      readOnly={readOnly}
                      first={i === 0}
                      last={i === fields.length - 1}
                      onChange={(p) => setField(f.columnId, p)}
                      onRemove={() => removeField(f.columnId)}
                      onMove={(d) => moveField(f.columnId, d)}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
            {!readOnly && (
              <Dropdown
                width={260}
                trigger={({ toggle, ref }) => (
                  <button ref={ref} onClick={toggle} className="mt-2 w-full h-9 rounded-lg border border-dashed border-line text-sm text-fg-2 hover:bg-hover hover:text-fg inline-flex items-center justify-center gap-1.5">
                    <Plus size={15} /> Add question
                  </button>
                )}
              >
                {(close) => (
                  <div className="menu max-h-[360px] overflow-y-auto">
                    {unused.length > 0 && <MenuLabel>Board columns</MenuLabel>}
                    {unused.map((c) => (
                      <MenuItem key={c.id} icon={<Icon name={COLUMN_TYPE_MAP[c.type]?.icon ?? "Square"} size={14} />} onClick={() => { addColumnField(c); close(); }}>
                        {c.title}
                      </MenuItem>
                    ))}
                    {unused.length > 0 && <MenuDivider />}
                    <MenuLabel>New column</MenuLabel>
                    {NEW_COLUMN_TYPES.map((t) => (
                      <MenuItem key={t} icon={<Icon name={COLUMN_TYPE_MAP[t]?.icon ?? "Square"} size={14} />} onClick={() => { close(); void createColumn(t); }}>
                        {COLUMN_TYPE_MAP[t]?.label ?? t}
                      </MenuItem>
                    ))}
                  </div>
                )}
              </Dropdown>
            )}
          </section>

          <section className="grid gap-2">
            <h3 className="text-sm font-semibold flex items-center gap-1.5">
              <Settings2 size={14} /> Settings
            </h3>
            <label className="label">Add new responses to group</label>
            <select className="input" disabled={readOnly} value={form.groupId ?? ""} onChange={(e) => change({ groupId: e.target.value || undefined })}>
              <option value="">Top group ({groups[0]?.name ?? "first"})</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
            <label className="label mt-1">Submit button text</label>
            <input className="input" disabled={readOnly} value={form.submitText ?? ""} onChange={(e) => change({ submitText: e.target.value })} placeholder="Submit" maxLength={60} />
            <label className="label mt-1">Message after submission</label>
            <textarea className="input min-h-[60px] resize-y" disabled={readOnly} value={form.successMessage ?? ""} onChange={(e) => change({ successMessage: e.target.value })} placeholder="Thanks! Your response has been recorded." />
          </section>
        </div>
      </aside>

      {/* ---- Live preview ---- */}
      <div className="flex-1 min-w-0 overflow-y-auto bg-bg">
        <div className="h-36 bg-gradient-to-br from-primary to-brand" />
        <div className="max-w-[640px] mx-auto px-4 -mt-28 pb-10">
          <div className="flex items-center justify-between text-white mb-3 text-xs">
            <span className="uppercase tracking-wide font-semibold opacity-90">Live preview</span>
            {!isPublic && <span className="chip bg-black/30 text-white"><Lock size={11} /> Closed</span>}
          </div>
          <FormBody
            def={{ title: form.title, description: form.description ?? "", submitText: form.submitText || "Submit", fields: previewFields }}
            name={pvName}
            setName={setPvName}
            values={pvValues}
            setValues={setPv}
            onSubmit={(e) => {
              e.preventDefault();
              toast("This is a preview — open the public link to submit", { icon: "👀" });
            }}
          />
          <p className="text-center text-xs text-fg-3 mt-4">Responses become new {b.bundle.board.item_noun || "item"}s on this board.</p>
        </div>
      </div>
    </div>
  );
}

function FieldRow({
  field,
  column,
  readOnly,
  first,
  last,
  onChange,
  onRemove,
  onMove,
}: {
  field: Field;
  column: Column;
  readOnly: boolean;
  first: boolean;
  last: boolean;
  onChange: (p: Partial<Field>) => void;
  onRemove: () => void;
  onMove: (dir: -1 | 1) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: field.columnId, disabled: readOnly });
  const [open, setOpen] = useState(false);
  const def = COLUMN_TYPE_MAP[column.type];
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn("rounded-lg border border-line-soft bg-surface group", isDragging && "shadow-pop relative z-10 opacity-90")}
    >
      <div className="flex items-center gap-1 pl-1 pr-2 py-1.5">
        <button className={cn("icon-btn w-6 h-7 cursor-grab active:cursor-grabbing text-fg-3", readOnly && "invisible")} aria-label="Drag to reorder" {...attributes} {...listeners}>
          <GripVertical size={14} />
        </button>
        <button className="icon-btn w-6 h-7" onClick={() => setOpen((o) => !o)} aria-label="Field settings">
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        <span className="text-fg-3 shrink-0" title={def?.label}>
          <Icon name={def?.icon ?? "Square"} size={14} />
        </span>
        <input
          className="flex-1 min-w-0 bg-transparent outline-none text-sm font-medium px-1.5 py-1 rounded hover:bg-hover focus:bg-surface-2"
          disabled={readOnly}
          value={field.label ?? ""}
          placeholder={column.title}
          onChange={(e) => onChange({ label: e.target.value || undefined })}
        />
        {field.required && <span className="text-danger text-sm" title="Required">*</span>}
        {!readOnly && (
          <div className="flex items-center opacity-0 group-hover:opacity-100 focus-within:opacity-100">
            <button className="icon-btn w-6 h-7" disabled={first} onClick={() => onMove(-1)} aria-label="Move up">
              <ArrowUp size={13} />
            </button>
            <button className="icon-btn w-6 h-7" disabled={last} onClick={() => onMove(1)} aria-label="Move down">
              <ArrowDown size={13} />
            </button>
            <button className="icon-btn w-6 h-7 hover:text-danger" onClick={onRemove} aria-label="Remove question">
              <Trash2 size={13} />
            </button>
          </div>
        )}
      </div>
      {open && (
        <div className="px-3 pb-3 pt-1 grid gap-2 border-t border-line-soft">
          <div className="text-[11px] text-fg-3 pt-1">
            Column: <span className="text-fg-2 font-medium">{column.title}</span> · {def?.label}
          </div>
          <Switch checked={!!field.required} onChange={(v) => !readOnly && onChange({ required: v || undefined })} label="Required" />
          <label className="label mb-0">Help text</label>
          <textarea className="input min-h-[52px] resize-y text-sm" disabled={readOnly} value={field.help ?? ""} placeholder="Add a short hint under the question" onChange={(e) => onChange({ help: e.target.value || undefined })} />
        </div>
      )}
    </div>
  );
}
