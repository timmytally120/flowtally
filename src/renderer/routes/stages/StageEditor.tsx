import { useCallback, useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import {
  providedStageNames,
  type Distribution,
  type Parameter,
  type ProductStage,
  type StageLine,
  type Uncertainty,
} from '../../../core/model';
import { LINKS, TEST_IDS } from '../../../shared/testids';
import type { ProductRef, UnitInfo } from '../../../shared/dto';
import { AnalyzeButton } from '../../components/AnalyzeButton';
import { EmptyState, Loading, LoadError } from '../../components/EmptyState';
import { ReadOnlyBanner } from '../../components/ReadOnlyBanner';
import { RestoredDraftBanner, StaleDraftBanner } from '../../components/RestoredDraft';
import { useToasts } from '../../components/Toasts';
import { useDraft } from '../../lib/draft';
import { useInvoke } from '../../lib/hooks';
import { invoke } from '../../lib/ipc';
import { useShortcut } from '../../lib/shortcuts';
import { analyzeLink } from '../calculate/setup-helpers';
import { LinkScopeContext, useProjectLinkScope } from '../../lib/link-scope';
import { useTakenNames } from '../../lib/use-taken-names';
import { useUnlinked } from '../../lib/use-unlinked';
import { FIRST_FIELD, focusPath, makeRowCtx } from '../process/ctx';
import { useFlags } from '../process/disclosure';
import { isTouched, useGroupedErrors } from '../process/errors';
import { ParameterBlock } from '../process/parameter-block';
import { nameSet } from '../process/validate';
import { AmountInput, ProductPicker, UnitSelect } from './fields';
import {
  STAGE_SCHEMAS,
  suggestFilter,
  blankLine,
  blankStage,
  fieldPath,
  hasBlockingErrors,
  isStageType,
  percentSums,
  remapLines,
  validateStage,
  type FieldError,
  type SectionSchema,
} from './schema';
import '../process/process-editor.css';
import './stages.css';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
const NO_UNITS: UnitInfo[] = [];
const NO_PARAMS: readonly Parameter[] = [];
const PARAMETERS = 'parameters';
const PLACEHOLDER: Record<SectionSchema['target'], string> = {
  product: 'Material, process or assembly',
  assembly: 'Assembly',
  scenario: 'Waste or disposal scenario',
  disposal: 'Disposal scenario',
  disassembly: 'Disassembly',
  reuse: 'Reuse',
  lifecycle: 'Life cycle',
};
const DISTRIBUTIONS: { value: Distribution; label: string }[] = [
  { value: 'undefined', label: 'None' },
  { value: 'lognormal', label: 'Lognormal' },
  { value: 'normal', label: 'Normal' },
  { value: 'triangle', label: 'Triangular' },
  { value: 'uniform', label: 'Uniform' },
];

const num = (text: string): number | undefined => {
  const t = text.trim();
  if (t === '') return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
};

/** An error at the stage's product name, the one name it provides. */
const nameError = (message: string): FieldError => ({
  path: fieldPath.product(0, 'name'),
  message,
  severity: 'error',
});

export function StageEditor() {
  const { id } = useParams();
  const [search] = useSearchParams();
  // A fresh editor per route, so a new stage always starts from a blank draft.
  return <StageEditorBody key={`${id ?? 'new'}|${search.get('library')}|${search.get('type')}`} />;
}

function StageEditorBody() {
  const { id } = useParams();
  const [search] = useSearchParams();
  const isNew = id === undefined;
  const stageId = id === undefined ? undefined : Number(id);
  const libraryId = Number(search.get('library'));
  const typeParam = search.get('type');
  const newType = isStageType(typeParam) ? typeParam : 'assembly';

  const navigate = useNavigate();
  const toasts = useToasts();
  // A new stage keeps its unsaved draft per library and stage type, like a stored one.
  const [blank] = useState(() => blankStage(newType));
  // The stored stage's library, known once it has loaded (its drafts go if the library is deleted).
  const [storedLibraryId, setStoredLibraryId] = useState<number>();
  const draft = useDraft<ProductStage>(
    blank,
    stageId !== undefined ? `stage:${stageId}` : `stage:new:${libraryId}:${newType}`,
    { libraryId: stageId !== undefined ? storedLibraryId : libraryId },
  );
  const [meta, setMeta] = useState<{ editable: boolean; library: string } | undefined>(
    isNew ? { editable: true, library: '' } : undefined,
  );
  const [saved, setSaved] = useState<ProductStage>(blank);
  // Errors show for the fields edited or left, and for all of them after a save attempt.
  const [attempted, setAttempted] = useState(false);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const forgetErrors = () => {
    setAttempted(false);
    setTouched(new Set());
  };
  const touch = useCallback((e: SyntheticEvent) => {
    const el =
      e.target instanceof Element ? e.target.closest('[data-field], [data-path]') : undefined;
    const path = el?.getAttribute('data-field') ?? el?.getAttribute('data-path');
    if (path) setTouched((prev) => (prev.has(path) ? prev : new Set(prev).add(path)));
  }, []);
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const [saving, setSaving] = useState(false);
  const root = useRef<HTMLElement>(null);

  const doc = useInvoke('stage:get', [{ id: stageId ?? 0 }], [stageId], {
    skip: isNew || !Number.isInteger(stageId),
    refreshOn: ['stage'],
  });
  const unitsState = useInvoke('units:list', [], []);
  const libraries = useInvoke('library:list', [], []);
  const units = unitsState.data ?? NO_UNITS;

  // Load a stored stage (not over unsaved edits of the same one), or start a blank one.
  const loadedId = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!doc.data) return;
    if (loadedId.current === doc.data.id && draft.dirty) return;
    loadedId.current = doc.data.id;
    draft.reset(doc.data.stage);
    setSaved(doc.data.stage);
    setMeta({ editable: doc.data.editable, library: doc.data.library });
    setStoredLibraryId(doc.data.libraryId);
    setExpanded(new Set());
    forgetErrors();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reacts to a new document only
  }, [doc.data]);

  const stage = draft.value;
  const schema = STAGE_SCHEMAS[stage.stageType];
  const readOnly = meta?.editable === false;
  // Line names that link to nothing get a non-blocking hint.
  const lineNames = useMemo(() => stage.lines.map((l) => l.name), [stage.lines]);
  // In a project, names only libraries outside its libraries provide get a hint too.
  const ownLibraryId = doc.data?.libraryId ?? (libraryId > 0 ? libraryId : undefined);
  const unlinked = useUnlinked(lineNames, { libraryId: readOnly ? undefined : ownLibraryId });
  const linkScope = useProjectLinkScope(readOnly ? undefined : ownLibraryId);
  // Amounts may use the project's and the database's parameters beside the stage's own.
  const filePars = useInvoke('parameters:get', [{ libraryId: ownLibraryId ?? 0 }], [ownLibraryId], {
    skip: ownLibraryId === undefined,
    refreshOn: ['parameters', 'database-parameters'],
  });
  const fileParams = useMemo(
    () =>
      filePars.data?.libraryId === ownLibraryId && filePars.data
        ? [...filePars.data.database, ...filePars.data.parameters]
        : NO_PARAMS,
    [filePars.data, ownLibraryId],
  );
  const paramsReady =
    ownLibraryId === undefined || filePars.data?.libraryId === ownLibraryId || !!filePars.error;
  const outerNames = useMemo(() => nameSet(fileParams), [fileParams]);
  // A project uses each product name once.
  const { errors: takenErrors, check: checkNames } = useTakenNames(providedStageNames(stage), {
    libraryId: readOnly ? undefined : ownLibraryId,
    ...(stageId !== undefined && { item: { kind: 'stage', id: stageId } }),
  });
  const errors = useMemo(
    (): FieldError[] =>
      readOnly || !paramsReady
        ? []
        : [...validateStage(stage, outerNames), ...takenErrors.map((e) => nameError(e.message))],
    [readOnly, paramsReady, stage, outerNames, takenErrors],
  );
  const shown = useMemo(
    () => (attempted ? errors : errors.filter((e) => isTouched(touched, e.path))),
    [attempted, errors, touched],
  );
  const errorAt = useCallback((path: string) => shown.find((e) => e.path === path), [shown]);

  const { set } = draft;
  const rowCtx = useMemo(
    () =>
      makeRowCtx((_key, fn, coalesce) =>
        set((s) => ({ ...s, parameters: fn(s.parameters) as Parameter[] }), coalesce),
      ),
    [set],
  );
  const parameterErrors = useGroupedErrors(shown);
  const flags = useFlags();
  const parametersOpen = flags.get(PARAMETERS, stage.parameters.length > 0);
  const showUncertainty = flags.get(
    'uncertainty',
    stage.parameters.some(
      (p) => p.kind === 'input' && p.uncertainty && p.uncertainty.distribution !== 'undefined',
    ),
  );
  const addParameter = (row: Parameter) => {
    const index = stage.parameters.length;
    set((s) => ({ ...s, parameters: [...s.parameters, row] }));
    flags.set(PARAMETERS, true);
    focusPath(`${PARAMETERS}.${index}.${FIRST_FIELD.parameters}`);
  };
  const sums = useMemo(() => percentSums(stage), [stage]);

  const patchLine = (i: number, patch: Partial<StageLine>, coalesce?: string) =>
    draft.set(
      (s) => ({ ...s, lines: s.lines.map((l, k) => (k === i ? { ...l, ...patch } : l)) }),
      coalesce ? `line${i}.${coalesce}` : undefined,
    );
  const patchProduct = (patch: Partial<ProductStage['products'][number]>, coalesce?: string) =>
    draft.set(
      (s) => ({ ...s, products: s.products.map((p, k) => (k === 0 ? { ...p, ...patch } : p)) }),
      coalesce ? `product.${coalesce}` : undefined,
    );
  const addLine = (s: SectionSchema) => {
    // Insert after the last line of this section so the flat order matches the display.
    const last = stage.lines.map((l) => l.section).lastIndexOf(s.section);
    const at = last < 0 ? stage.lines.length : last + 1;
    draft.set((st) => {
      const lines = [...st.lines];
      lines.splice(at, 0, blankLine(s));
      return { ...st, lines };
    });
    setTouched((prev) => remapLines(prev, (k) => (k < at ? k : k + 1)));
    setExpanded(new Set());
  };
  const removeLine = (i: number) => {
    draft.set((s) => ({ ...s, lines: s.lines.filter((_, k) => k !== i) }));
    setTouched((prev) => remapLines(prev, (k) => (k === i ? undefined : k > i ? k - 1 : k)));
    setExpanded(new Set());
  };
  const moveLine = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (stage.lines[i]?.section !== stage.lines[j]?.section) return;
    draft.set((s) => {
      const a = s.lines[i];
      const b = s.lines[j];
      if (!a || !b) return s;
      const lines = [...s.lines];
      lines[i] = b;
      lines[j] = a;
      return { ...s, lines };
    });
    setTouched((prev) => remapLines(prev, (k) => (k === i ? j : k === j ? i : k)));
    setExpanded(new Set());
  };
  const pickLine = (i: number, ref: ProductRef, s: SectionSchema) =>
    patchLine(i, { name: ref.product, ...(s.amountKind === 'quantity' && { unit: ref.unit }) });

  const setUncertainty = (i: number, u: Uncertainty | undefined) =>
    draft.set((s) => ({
      ...s,
      lines: s.lines.map((l, k) => {
        if (k !== i) return l;
        const rest: Mutable<StageLine> = { ...l };
        delete rest.uncertainty;
        return u ? { ...rest, uncertainty: u } : rest;
      }),
    }));

  const focusFirst = (list: readonly FieldError[]) => {
    const first = list.find((e) => e.severity === 'error') ?? list[0];
    if (!first) return;
    // Open what hides a parameter's field, then focus it after the next render.
    if (first.path.startsWith(`${PARAMETERS}.`)) flags.set(PARAMETERS, true);
    if (first.path.includes('.uncertainty.')) flags.set('uncertainty', true);
    setTimeout(() => {
      root.current
        ?.querySelector<HTMLElement>(`[data-field="${first.path}"], [data-path="${first.path}"]`)
        ?.focus();
    }, 0);
  };

  const save = async () => {
    if (readOnly || saving || !paramsReady) return;
    setAttempted(true);
    if (hasBlockingErrors(errors)) {
      toasts.error(
        errors.find((e) => e.severity === 'error')?.message ?? 'Fix the highlighted fields',
        'Cannot save yet',
      );
      focusFirst(errors);
      return;
    }
    setSaving(true);
    try {
      const [taken] = await checkNames(providedStageNames(stage));
      if (taken) {
        toasts.error(taken.message, 'Cannot save yet');
        focusFirst([nameError(taken.message)]);
        return;
      }
      if (isNew) {
        if (!Number.isInteger(libraryId) || libraryId <= 0)
          throw new Error('Open this editor from a project library to create a stage');
        const created = await invoke('stage:create', { libraryId, stage });
        // The editor moves to the stored stage; nothing stays behind as a "new" draft.
        draft.forget();
        toasts.info('Stage created');
        void navigate(LINKS.stage(created.id), { replace: true });
      } else {
        const next = await invoke('stage:save', { id: stageId ?? 0, stage });
        draft.reset(next.stage);
        setSaved(next.stage);
        forgetErrors();
        toasts.info('Stage saved');
      }
    } catch (e) {
      toasts.error(e, 'Could not save the stage');
    } finally {
      setSaving(false);
    }
  };
  useShortcut('Ctrl+S', () => void save(), !readOnly);

  if (!isNew && doc.error && !doc.data) {
    return (
      <section className="screen">
        <h1 data-testid={TEST_IDS.routeTitle}>Product stage</h1>
        <LoadError message={doc.error} onRetry={doc.reload} />
      </section>
    );
  }
  if ((!isNew && (!doc.data || !meta)) || !paramsReady) {
    return (
      <section className="screen">
        <h1 data-testid={TEST_IDS.routeTitle}>Product stage</h1>
        <Loading label="Loading stage…" />
      </section>
    );
  }

  const title = stage.products[0]?.name.trim() || `New ${schema.label.toLowerCase()}`;
  const product = stage.products[0];

  return (
    <LinkScopeContext.Provider value={linkScope}>
      <section
        className="screen st-editor"
        data-testid={TEST_IDS.stageEditor}
        ref={root}
        onInput={touch}
        onChange={touch}
        onBlur={touch}
      >
        <div className="toolbar">
          <h1 data-testid={TEST_IDS.routeTitle}>{title}</h1>
          <span className="badge">{schema.label}</span>
          {meta?.library && <span className="muted">{meta.library}</span>}
          {draft.dirty && <span className="badge st-unsaved">Unsaved changes</span>}
          <span className="toolbar-spacer" />
          <AnalyzeButton
            link={
              doc.data &&
              analyzeLink(
                {
                  product: doc.data.stage.products[0],
                  libraryId: doc.data.libraryId,
                  library: doc.data.library,
                },
                libraries.data ?? [],
              )
            }
            saved={!isNew && !draft.dirty}
            noProduct="Name the stage's product and save it first"
          />
          <button
            type="button"
            className="btn"
            disabled={!draft.dirty || readOnly}
            onClick={() => {
              draft.reset(saved);
              forgetErrors();
              setExpanded(new Set());
            }}
            data-testid={TEST_IDS.revert}
          >
            Revert
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={readOnly || saving}
            onClick={() => void save()}
            data-testid={TEST_IDS.saveStage}
          >
            Save
          </button>
        </div>

        {isNew && draft.restored && draft.dirty && (
          <RestoredDraftBanner
            what="product stage"
            onDiscard={() => {
              draft.discard();
              forgetErrors();
              setExpanded(new Set());
            }}
          />
        )}
        {!isNew && draft.restoredStale && draft.dirty && (
          <StaleDraftBanner
            what="this product stage"
            onDiscard={() => {
              draft.discard();
              forgetErrors();
            }}
          />
        )}
        {readOnly && (
          <ReadOnlyBanner
            item={{ kind: 'stage', id: stageId! }}
            library={meta.library}
            projects={(libraries.data ?? []).filter((l) => l.editable)}
          />
        )}
        {filePars.error && !readOnly && (
          <div className="banner banner-error" role="alert">
            Could not load the project&apos;s parameters ({filePars.error}). Amounts that use them
            show as unknown until they load.{' '}
            <button type="button" className="btn btn-small" onClick={filePars.reload}>
              Try again
            </button>
          </div>
        )}
        <p className="muted st-note">{schema.summary}</p>

        <fieldset className="st-block" disabled={readOnly}>
          <legend>Product</legend>
          {product && (
            <div className="st-product">
              <label className="field">
                <span className="field-label">Name</span>
                <input
                  className={`input${errorAt(fieldPath.product(0, 'name')) ? ' input-invalid' : ''}`}
                  value={product.name}
                  data-field={fieldPath.product(0, 'name')}
                  aria-invalid={errorAt(fieldPath.product(0, 'name')) ? true : undefined}
                  onChange={(e) => patchProduct({ name: e.target.value }, 'name')}
                />
              </label>
              <label className="field">
                <span className="field-label">Amount</span>
                <AmountInput
                  label="Product amount"
                  value={product.amount}
                  field={fieldPath.product(0, 'amount')}
                  invalid={!!errorAt(fieldPath.product(0, 'amount'))}
                  onChange={(a) => patchProduct({ amount: a }, 'amount')}
                  disabled={readOnly}
                />
              </label>
              <label className="field">
                <span className="field-label">Unit</span>
                <UnitSelect
                  label="Product unit"
                  all
                  value={product.unit}
                  units={units}
                  field={fieldPath.product(0, 'unit')}
                  invalid={!!errorAt(fieldPath.product(0, 'unit'))}
                  onChange={(u) => patchProduct({ unit: u })}
                  disabled={readOnly}
                />
              </label>
              <label className="field">
                <span className="field-label">Category</span>
                <input
                  className="input"
                  value={product.category}
                  onChange={(e) => patchProduct({ category: e.target.value }, 'category')}
                />
              </label>
              <label className="field st-wide">
                <span className="field-label">Comment</span>
                <input
                  className="input"
                  value={product.comment ?? ''}
                  onChange={(e) => patchProduct({ comment: e.target.value }, 'comment')}
                />
              </label>
            </div>
          )}
          {(['name', 'amount', 'unit'] as const).map((f) => {
            const e = errorAt(fieldPath.product(0, f));
            return e ? (
              <p key={f} className="field-error" data-testid={TEST_IDS.fieldError}>
                {e.message}
              </p>
            ) : null;
          })}
        </fieldset>

        {schema.sections.map((s) => {
          const rows = stage.lines
            .map((line, index) => ({ line, index }))
            .filter((r) => r.line.section === s.section);
          const sum = s.percentGroup ? sums.find((p) => p.group === s.percentGroup) : undefined;
          const firstOfGroup =
            sum &&
            schema.sections.find((x) => x.percentGroup === s.percentGroup)?.section === s.section;
          const sectionError = errorAt(fieldPath.section(s.section));
          const canAdd = rows.length < s.max;
          return (
            <fieldset
              key={s.section}
              className="st-block"
              disabled={readOnly}
              data-testid={TEST_IDS.section(s.section)}
            >
              <legend>{s.label}</legend>
              <p className="muted st-hint">
                {s.hint}
                {s.min > 0 && ' Required.'}
              </p>
              {rows.length === 0 && <p className="muted st-empty">No lines yet.</p>}
              {rows.map(({ line, index }, pos) => {
                const nameErr = errorAt(fieldPath.line(index, 'name'));
                const amountErr = errorAt(fieldPath.line(index, 'amount'));
                const unitErr = errorAt(fieldPath.line(index, 'unit'));
                // A life cycle's end of life is a name only, without an amount (B10).
                const nameOnly = s.amountKind === 'none';
                const open = !nameOnly && expanded.has(index);
                const u = line.uncertainty;
                return (
                  <div className="st-row" key={index} data-testid={TEST_IDS.exchangeRow}>
                    <div className={nameOnly ? 'st-row-main st-row-name-only' : 'st-row-main'}>
                      <ProductPicker
                        label={`${s.label}, name`}
                        value={line.name}
                        field={fieldPath.line(index, 'name')}
                        testId={TEST_IDS.exchangeName}
                        placeholder={PLACEHOLDER[s.target]}
                        filter={suggestFilter(s)}
                        invalid={!!nameErr}
                        disabled={readOnly}
                        onChange={(name) => patchLine(index, { name }, 'name')}
                        onPick={(ref) => pickLine(index, ref, s)}
                      />
                      {!nameOnly && (
                        <>
                          <AmountInput
                            label={s.amountKind === 'percent' ? 'Percentage' : 'Amount'}
                            value={line.amount}
                            field={fieldPath.line(index, 'amount')}
                            testId={TEST_IDS.exchangeAmount}
                            invalid={!!amountErr}
                            disabled={readOnly}
                            onChange={(amount) => patchLine(index, { amount }, 'amount')}
                          />
                          <UnitSelect
                            label="Unit"
                            value={s.amountKind === 'percent' ? '%' : line.unit}
                            units={units}
                            percent={s.amountKind === 'percent'}
                            field={fieldPath.line(index, 'unit')}
                            testId={TEST_IDS.exchangeUnit}
                            invalid={!!unitErr}
                            disabled={readOnly}
                            onChange={(unit) => patchLine(index, { unit })}
                          />
                          <button
                            type="button"
                            className="btn btn-small"
                            aria-pressed={open}
                            title="Uncertainty"
                            onClick={() =>
                              setExpanded((cur) => {
                                const next = new Set(cur);
                                if (!next.delete(index)) next.add(index);
                                return next;
                              })
                            }
                          >
                            {u && u.distribution !== 'undefined' ? 'Uncertainty •' : 'Uncertainty'}
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="btn btn-icon"
                        aria-label="Move up"
                        title="Move up"
                        disabled={pos === 0}
                        onClick={() => moveLine(index, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn btn-icon"
                        aria-label="Move down"
                        title="Move down"
                        disabled={pos === rows.length - 1}
                        onClick={() => moveLine(index, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="btn btn-icon btn-danger"
                        aria-label="Remove line"
                        title="Remove line"
                        data-testid={TEST_IDS.removeRow}
                        onClick={() => removeLine(index)}
                      >
                        ×
                      </button>
                    </div>
                    {(nameErr || amountErr || unitErr) && (
                      <p className="field-error" data-testid={TEST_IDS.fieldError}>
                        {[nameErr, amountErr, unitErr]
                          .filter((x): x is FieldError => !!x)
                          .map((x) => x.message)
                          .join('. ')}
                      </p>
                    )}
                    {!nameErr && unlinked.has(line.name) && (
                      <p className="field-hint" data-testid={TEST_IDS.fieldHint}>
                        {unlinked.get(line.name)}
                      </p>
                    )}
                    {open && (
                      <div className="st-uncertainty">
                        <label className="field">
                          <span className="field-label">Distribution</span>
                          <select
                            className="select"
                            value={u?.distribution ?? 'undefined'}
                            onChange={(e) => {
                              const distribution = e.target.value as Distribution;
                              setUncertainty(
                                index,
                                distribution === 'undefined' ? undefined : { ...u, distribution },
                              );
                            }}
                          >
                            {DISTRIBUTIONS.map((d) => (
                              <option key={d.value} value={d.value}>
                                {d.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        {u && (u.distribution === 'lognormal' || u.distribution === 'normal') && (
                          <label className="field">
                            <span className="field-label">
                              {u.distribution === 'lognormal' ? 'SD² (geometric)' : 'SD'}
                            </span>
                            <input
                              className="input input-number"
                              value={u.sd2 ?? ''}
                              onChange={(e) => {
                                const rest: Mutable<Uncertainty> = { ...u };
                                delete rest.sd2;
                                const v = num(e.target.value);
                                setUncertainty(index, v === undefined ? rest : { ...rest, sd2: v });
                              }}
                            />
                          </label>
                        )}
                        {u && (u.distribution === 'triangle' || u.distribution === 'uniform') && (
                          <>
                            {(['min', 'max'] as const).map((k) => (
                              <label className="field" key={k}>
                                <span className="field-label">
                                  {k === 'min' ? 'Minimum' : 'Maximum'}
                                </span>
                                <input
                                  className="input input-number"
                                  value={u[k] ?? ''}
                                  onChange={(e) => {
                                    const rest: Mutable<Uncertainty> = { ...u };
                                    delete rest[k];
                                    const v = num(e.target.value);
                                    setUncertainty(
                                      index,
                                      v === undefined ? rest : { ...rest, [k]: v },
                                    );
                                  }}
                                />
                              </label>
                            ))}
                          </>
                        )}
                      </div>
                    )}
                    <input
                      className="input st-comment"
                      aria-label="Line comment"
                      placeholder="Comment"
                      value={line.comment ?? ''}
                      disabled={readOnly}
                      onChange={(e) => patchLine(index, { comment: e.target.value }, 'comment')}
                    />
                  </div>
                );
              })}
              <div className="st-section-foot">
                <button
                  type="button"
                  className="btn btn-small"
                  disabled={!canAdd || readOnly}
                  data-field={fieldPath.section(s.section)}
                  data-testid={TEST_IDS.addRow}
                  onClick={() => addLine(s)}
                >
                  Add line
                </button>
                {sectionError && (
                  <span className="field-error" data-testid={TEST_IDS.fieldError}>
                    {sectionError.message}
                  </span>
                )}
                {firstOfGroup && sum && (
                  <span
                    className={`st-sum${sum.ok ? '' : ' st-sum-off'}`}
                    data-testid={TEST_IDS.percentSum}
                    data-field={fieldPath.group(sum.group)}
                    tabIndex={-1}
                    role="status"
                  >
                    {sum.sum === undefined
                      ? 'Sum: set by expressions'
                      : `Sum of ${sum.label.toLowerCase()}: ${Math.round(sum.sum * 1000) / 1000} % of 100 %`}
                    {!sum.ok && ' — should be 100 %'}
                  </span>
                )}
              </div>
            </fieldset>
          );
        })}

        <ParameterBlock
          id={PARAMETERS}
          title="Parameters"
          params={stage.parameters}
          scope="process"
          errors={parameterErrors}
          ro={readOnly}
          ctx={rowCtx}
          open={parametersOpen}
          onToggle={() => flags.toggle(PARAMETERS, parametersOpen)}
          showUnc={showUncertainty}
          onToggleUnc={() => flags.toggle('uncertainty', showUncertainty)}
          onAdd={addParameter}
        />

        {!isNew && !stage.products.length && <EmptyState title="This stage has no product" />}
      </section>
    </LinkScopeContext.Provider>
  );
}
