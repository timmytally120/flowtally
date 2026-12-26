import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';
import {
  maxLengthOf,
  PROJECT_PAGES,
  type ProjectField,
  projectFieldProblem,
  type ProjectPage,
  type ProjectPageFields,
  type ProjectPageKind,
  type ProjectPageTexts,
  type ProjectTexts,
} from '../../../core/model';
import type { ProjectTextsDoc } from '../../../shared/dto';
import { TEST_IDS } from '../../../shared/testids';
import { LoadError, Loading } from '../../components/EmptyState';
import { StaleDraftBanner } from '../../components/RestoredDraft';
import { useToasts } from '../../components/Toasts';
import { useDraft } from '../../lib/draft';
import type { InvokeState } from '../../lib/hooks';
import { useShortcut } from '../../lib/shortcuts';
import './project-fields.css';

/** The project in the page's link; `undefined` when the link isn't valid. */
export function useProjectParam(): number | undefined {
  const id = Number(useParams().libraryId);
  return Number.isInteger(id) && id > 0 ? id : undefined;
}

/** The frame of a project's page of texts: its heading, and the load states around `children`. */
export function ProjectFieldsScreen<D extends { libraryId: number }>({
  heading,
  testId,
  libraryId,
  doc,
  children,
}: {
  heading: string;
  testId: string;
  libraryId: number | undefined;
  doc: InvokeState<D>;
  children: (doc: D) => ReactNode;
}) {
  let body;
  if (libraryId === undefined) body = <LoadError message="This link is not valid." />;
  else if (doc.error && !doc.data) body = <LoadError message={doc.error} onRetry={doc.reload} />;
  else if (!doc.data || doc.data.libraryId !== libraryId) body = <Loading />;
  else body = children(doc.data);
  return (
    <section className="screen gs-screen" data-testid={testId}>
      <h1 data-testid={TEST_IDS.routeTitle}>{heading}</h1>
      {body}
    </section>
  );
}

export interface FieldGroup {
  readonly group: string;
  readonly title: string;
  readonly intro?: string;
}

const same = (a: ProjectTexts, b: ProjectTexts) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A project's page of texts: its fields in groups, with Save, Revert, drafts kept while you
 * navigate, and saves elsewhere (undo, redo) followed. Mount it with the project's id as `key`.
 */
export function ProjectFieldsEditor<K extends ProjectPageKind>({
  kind,
  title,
  doc,
  groups,
  notes,
  saveTestId,
  onSave,
}: {
  kind: K;
  /** The page in a sentence: `the Goal and scope`. */
  title: string;
  doc: ProjectTextsDoc<K>;
  groups: readonly FieldGroup[];
  /** Shown between a field's label and its input, by field id. */
  notes?: Readonly<Record<string, ReactNode>>;
  saveTestId: string;
  onSave: (texts: ProjectPageTexts<K>) => Promise<ProjectTextsDoc<K>>;
}) {
  type Texts = ProjectPageTexts<K>;
  const page: ProjectPage<ProjectPageFields[K]> = PROJECT_PAGES[kind];
  const toasts = useToasts();
  const saved = useRef<Texts>(doc.fields);
  const draft = useDraft<Texts>(doc.fields, `${kind}:${doc.libraryId}`, {
    libraryId: doc.libraryId,
    loaded: true,
  });
  const { value: fields, set } = draft;
  const fieldsRef = useRef(fields);
  useEffect(() => {
    fieldsRef.current = fields;
  });
  const ro = !doc.editable;

  // Saved elsewhere (undo, redo): follow it, keeping unsaved edits.
  const seen = useRef(doc);
  useEffect(() => {
    if (doc === seen.current) return;
    seen.current = doc;
    if (same(doc.fields, saved.current)) return;
    saved.current = doc.fields;
    if (draft.dirty) draft.markSaved(doc.fields);
    else draft.reset(doc.fields);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);

  const change = useCallback(
    (id: ProjectPageFields[K], value: string) =>
      set((prev) => {
        const next = { ...prev };
        if (value === '') delete next[id];
        else next[id] = value;
        return next;
      }, id),
    [set],
  );

  const [saving, setSaving] = useState(false);
  const save = useCallback(async () => {
    if (ro || saving) return;
    const current = fieldsRef.current;
    const problems = page.problems(current, saved.current);
    if (problems.length > 0) {
      toasts.error(`Fix ${problems.length} field${problems.length === 1 ? '' : 's'} before saving`);
      document.getElementById(`gs-${problems[0]!.field}`)?.focus();
      return;
    }
    setSaving(true);
    try {
      const result = await onSave(current);
      saved.current = result.fields;
      // Text typed while the save was on its way stays, as unsaved changes.
      if (fieldsRef.current === current) draft.reset(result.fields);
      else draft.markSaved(result.fields);
      toasts.info('Saved');
    } catch (e) {
      toasts.error(e, 'Save failed');
    } finally {
      setSaving(false);
    }
  }, [ro, saving, page, onSave, toasts, draft]);
  useShortcut('Ctrl+S', () => void save(), !ro);

  return (
    <div className="gs-body">
      <div className="toolbar pe-header">
        <span className="muted">{doc.library}</span>
        {draft.dirty && <span className="badge pe-dirty">Unsaved changes</span>}
        <span className="toolbar-spacer" />
        <button
          type="button"
          className="btn"
          data-testid={TEST_IDS.revert}
          disabled={ro || !draft.dirty}
          onClick={() => set(saved.current)}
        >
          Revert
        </button>
        <button
          type="button"
          className="btn btn-primary"
          data-testid={saveTestId}
          disabled={ro || saving}
          onClick={() => void save()}
        >
          Save
        </button>
      </div>
      {ro && (
        <div className="banner" role="status" data-testid={TEST_IDS.readOnlyBanner}>
          Only a project has {page.article} {page.name} that can be edited. "{doc.library}" is a
          read-only library.
        </div>
      )}
      {draft.restoredStale && draft.dirty && (
        <StaleDraftBanner what={title} onDiscard={() => draft.discard()} />
      )}
      {draft.restored && !draft.restoredStale && (
        <div className="banner" role="status" data-testid={TEST_IDS.restoredDraft}>
          <span>Restored your unsaved changes.</span>
          <span className="toolbar-spacer" />
          <button
            type="button"
            className="btn"
            data-testid={TEST_IDS.discardDraft}
            onClick={() => draft.discard()}
          >
            Discard
          </button>
        </div>
      )}
      {groups.map((g) => (
        <section key={g.group} className="gs-group">
          <h2>{g.title}</h2>
          {g.intro && <p className="muted gs-intro">{g.intro}</p>}
          <div className="gs-grid">
            {page.fields
              .filter((f) => f.group === g.group)
              .map((f) => (
                <FieldInput
                  key={f.id}
                  field={f}
                  value={fields[f.id] ?? ''}
                  saved={doc.fields[f.id]}
                  ro={ro}
                  onChange={(v) => change(f.id, v)}
                  note={notes?.[f.id]}
                />
              ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function FieldInput({
  field,
  value,
  saved,
  ro,
  onChange,
  note,
}: {
  field: ProjectField;
  value: string;
  /** The stored value, which passes the checks unchanged. */
  saved: string | undefined;
  ro: boolean;
  onChange: (v: string) => void;
  note?: ReactNode;
}) {
  const id = `gs-${field.id}`;
  const problem = ro ? undefined : projectFieldProblem(field, value, saved);
  const errorId = problem ? `${id}-error` : undefined;
  const common = {
    id,
    disabled: ro,
    'aria-invalid': problem ? true : undefined,
    'aria-describedby': errorId,
  };
  const cls = (base: string) => (problem ? `${base} input-invalid` : base);
  let input;
  switch (field.input) {
    case 'text':
      input = (
        <textarea
          {...common}
          className={cls('textarea')}
          rows={3}
          maxLength={maxLengthOf(field)}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      );
      break;
    case 'date':
      input = (
        <input
          {...common}
          type="date"
          className={cls('input')}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      );
      break;
    case 'choice':
      input = (
        <select
          {...common}
          className={cls('select')}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        >
          {field.choices?.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
          {/* Free text saved before the field became a list stays. */}
          {saved && !field.choices?.some((c) => c.value === saved) && (
            <option value={saved}>{saved} (earlier free text)</option>
          )}
        </select>
      );
      break;
    default:
      input = (
        <input
          {...common}
          className={cls('input')}
          maxLength={maxLengthOf(field)}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      );
  }
  return (
    <div className={field.input === 'text' ? 'field gs-wide' : 'field'}>
      <label className="field-label" htmlFor={id}>
        {field.label}
      </label>
      {note}
      {input}
      {problem && (
        <span id={errorId} className="field-error" data-testid={TEST_IDS.fieldError}>
          {problem}
        </span>
      )}
    </div>
  );
}
