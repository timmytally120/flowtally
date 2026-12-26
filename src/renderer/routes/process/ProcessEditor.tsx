import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type SyntheticEvent,
} from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import {
  isHundredPercent,
  providedNames,
  type Parameter,
  type Process,
  type WasteFraction,
  type WasteOutput,
} from '../../../core/model';
import { productKey } from '../../../core/engine/link';
import type { LibraryInfo, ProcessDoc } from '../../../shared/dto';
import { LINKS, TEST_IDS } from '../../../shared/testids';
import { AnalyzeButton } from '../../components/AnalyzeButton';
import { EmptyState, LoadError, Loading } from '../../components/EmptyState';
import { ReadOnlyBanner } from '../../components/ReadOnlyBanner';
import { RestoredDraftBanner, StaleDraftBanner } from '../../components/RestoredDraft';
import { useToasts } from '../../components/Toasts';
import { useAiReady } from '../../lib/ai';
import { useDraft } from '../../lib/draft';
import { useInvoke } from '../../lib/hooks';
import { invoke } from '../../lib/ipc';
import { useShortcut } from '../../lib/shortcuts';
import { LinkScopeContext, useProjectLinkScope } from '../../lib/link-scope';
import { useTakenNames } from '../../lib/use-taken-names';
import { useUnlinked } from '../../lib/use-unlinked';
import { analyzeLink } from '../calculate/setup-helpers';
import { FIRST_FIELD, focusFirstError, focusPath, makeRowCtx } from './ctx';
import { useFlags } from './disclosure';
import { isTouched, sectionIdOfPath, useGroupedErrors } from './errors';
import { makeEvaluator } from './evaluator';
import { ElementaryBlock, TechnosphereBlock } from './exchange-sections';
import { AddButton, buildUnitIndex, EMPTY_UNITS, Section, type UnitIndex } from './fields';
import { HeadRow, ParameterBlock } from './parameter-block';
import {
  DocRefRow,
  MetadataRow,
  ProductRow,
  WasteFractionRow,
  WasteOutputBlock,
  type ArrayKey,
} from './rows';
import {
  blankDocRef,
  blankElementary,
  blankProcess,
  blankProduct,
  blankTechnosphere,
  blankWasteFraction,
  blankWasteOutput,
  CATEGORY_TYPES,
  ELEMENTARY_SECTIONS,
  isWasteCategoryType,
  isWasteScenario,
  METADATA_SUGGESTIONS,
  nextMetadataKey,
  TECHNOSPHERE_SECTIONS,
  withCategoryType,
} from './sections';
import { PE_IDS } from './testids';
import { nameSet, sumOf, validateProcess } from './validate';
import { unknownRowHint, wasteTypesOf } from './waste-types';
import './process-editor.css';

const NO_PARAMS: readonly Parameter[] = [];

export function ProcessEditor() {
  const { id: idParam } = useParams();
  const [search] = useSearchParams();
  const id = idParam === undefined ? undefined : Number(idParam);
  const libs = useInvoke('library:list', [], []);
  const units = useInvoke('units:list', [], []);
  const doc = useInvoke('process:get', [{ id: id ?? 0 }], [id], {
    skip: id === undefined || Number.isNaN(id),
    refreshOn: ['process'],
  });
  const unitIndex = useMemo(
    () => (units.data ? buildUnitIndex(units.data) : EMPTY_UNITS),
    [units.data],
  );

  const title = (
    <h1 data-testid={TEST_IDS.routeTitle}>{id === undefined ? 'New process' : 'Process'}</h1>
  );
  let body;
  if (id !== undefined && Number.isNaN(id)) {
    body = <LoadError message="This process link is not valid." />;
  } else if (libs.error ?? (id !== undefined ? doc.error : undefined)) {
    body = <LoadError message={(libs.error ?? doc.error)!} onRetry={doc.reload} />;
  } else if (!libs.data || (id !== undefined && doc.data?.id !== id)) {
    body = <Loading />;
  } else {
    const libraryParam = Number(search.get('library'));
    body = (
      <ProcessEditorBody
        key={id ?? 'new'}
        id={id}
        doc={id !== undefined ? doc.data : undefined}
        libraries={libs.data}
        units={unitIndex}
        initialLibraryId={
          Number.isInteger(libraryParam) && libraryParam > 0 ? libraryParam : undefined
        }
      />
    );
  }
  return (
    <section className="screen pe-screen">
      {title}
      {body}
    </section>
  );
}

interface BodyProps {
  id: number | undefined;
  doc: ProcessDoc | undefined;
  libraries: LibraryInfo[];
  units: UnitIndex;
  initialLibraryId: number | undefined;
}

function ProcessEditorBody({ id, doc, libraries, units, initialLibraryId }: BodyProps) {
  const toasts = useToasts();
  const navigate = useNavigate();
  const aiReady = useAiReady();
  const [initial] = useState(() => doc?.process ?? blankProcess());
  const saved = useRef<Process>(initial);
  // A new process keeps its unsaved draft per target library from the route, like a stored one.
  const draft = useDraft<Process>(
    initial,
    id !== undefined ? `process:${id}` : `process:new:${initialLibraryId ?? ''}`,
    { libraryId: doc ? doc.libraryId : initialLibraryId, loaded: doc !== undefined },
  );
  const { value: proc, set } = draft;
  const procRef = useRef(proc);
  useEffect(() => {
    procRef.current = proc;
  });

  const editableLibs = useMemo(() => libraries.filter((l) => l.editable), [libraries]);
  const [targetLib, setTargetLib] = useState<number | undefined>(
    editableLibs.find((l) => l.id === initialLibraryId)?.id ?? editableLibs[0]?.id,
  );
  const libraryId = doc ? doc.libraryId : targetLib;
  const ro = doc ? !doc.editable : false;

  // Reload from outside (undo of a save, another edit): take the new saved value.
  const seenDoc = useRef(doc);
  useEffect(() => {
    if (!doc || doc === seenDoc.current) return;
    seenDoc.current = doc;
    if (JSON.stringify(doc.process) === JSON.stringify(saved.current)) return;
    saved.current = doc.process;
    // Unsaved edits are never replaced by an outside change; it becomes the new saved state.
    if (draft.dirty) draft.markSaved(doc.process);
    else draft.reset(doc.process);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);

  const filePars = useInvoke('parameters:get', [{ libraryId: libraryId ?? 0 }], [libraryId], {
    skip: libraryId === undefined,
    refreshOn: ['parameters', 'database-parameters'],
  });
  const fileParams = useMemo(
    () =>
      filePars.data?.libraryId === libraryId && filePars.data
        ? [...filePars.data.database, ...filePars.data.parameters]
        : NO_PARAMS,
    [filePars.data, libraryId],
  );
  const outerNames = useMemo(() => nameSet(fileParams), [fileParams]);
  const paramsReady =
    libraryId === undefined || filePars.data?.libraryId === libraryId || !!filePars.error;

  // Units are checked once the table has loaded.
  const knownUnit = useMemo(() => {
    if (units.all.length === 0) return undefined;
    const names = new Set(units.all);
    return (u: string) => names.has(u);
  }, [units]);

  const deferred = useDeferredValue(proc);
  // A project uses each product name once.
  const { errors: takenErrors, check: checkNames } = useTakenNames(providedNames(deferred), {
    libraryId: ro ? undefined : libraryId,
    ...(id !== undefined && { item: { kind: 'process', id } }),
  });
  const errors = useMemo(
    () =>
      ro || !paramsReady
        ? []
        : [
            ...validateProcess(deferred, outerNames, {
              evaluate: makeEvaluator(fileParams, deferred.parameters),
              ...(knownUnit && { knownUnit }),
            }),
            ...takenErrors,
          ],
    [ro, paramsReady, deferred, outerNames, fileParams, knownUnit, takenErrors],
  );
  // Names that link to nothing get a non-blocking hint.
  const linkNames = useMemo(
    () => [
      ...deferred.technosphere.map((t) => t.name),
      ...(isWasteScenario(deferred.categoryType)
        ? deferred.wasteFractions.map((f) => f.destination)
        : []),
    ],
    [deferred],
  );
  // In a project, names only libraries outside its libraries provide get a hint too.
  const unlinked = useUnlinked(linkNames, { libraryId: ro ? undefined : libraryId });
  const linkScope = useProjectLinkScope(ro ? undefined : libraryId);
  // Waste types to suggest, and names that are none, nor a material.
  const typeNames = useInvoke('waste-types:list', [], [], { refreshOn: ['process'] });
  const wasteTypes = useMemo(() => wasteTypesOf(typeNames.data), [typeNames.data]);
  const unknownTypes = useMemo(() => {
    const { wasteOutput, wasteFractions, categoryType } = deferred;
    if (!isWasteScenario(categoryType)) return [];
    // The scenario's own waste can be named too, by its name or type.
    const own = [wasteOutput?.name ?? '', wasteOutput?.wasteType ?? ''].map(productKey);
    return wasteFractions
      .filter((f) => f.section === 'separatedWaste')
      .map((f) => f.wasteType ?? '')
      .filter((n) => !wasteTypes.knows(n) && !own.includes(productKey(n)));
  }, [deferred, wasteTypes]);
  const noMaterial = useUnlinked(unknownTypes, {
    libraryId: ro ? undefined : libraryId,
    materials: true,
    hint: unknownRowHint,
  });
  // A new process shows the errors of fields edited or left, and all of them after a save attempt.
  const [attempted, setAttempted] = useState(false);
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const touch = useCallback((e: SyntheticEvent) => {
    const path =
      e.target instanceof Element
        ? e.target.closest('[data-path]')?.getAttribute('data-path')
        : undefined;
    if (path) setTouched((prev) => (prev.has(path) ? prev : new Set(prev).add(path)));
  }, []);
  const shown = useMemo(
    () =>
      id === undefined && !attempted ? errors.filter((e) => isTouched(touched, e.path)) : errors,
    [id, attempted, errors, touched],
  );
  const grouped = useGroupedErrors(shown);

  const evaluate = useMemo(
    () => makeEvaluator(fileParams, proc.parameters),
    [fileParams, proc.parameters],
  );

  const open = useFlags();
  const unc = useFlags();
  const errorSections = useMemo(() => {
    const s = new Set<string>();
    for (const e of errors) {
      const sec = sectionIdOfPath(deferred, e.path);
      if (sec) s.add(sec);
    }
    return s;
  }, [errors, deferred]);

  const isOpen = (sec: string, dflt: boolean) =>
    open.get(sec, dflt) || (attempted && errorSections.has(sec));
  const toggle = (sec: string, dflt: boolean) => open.toggle(sec, isOpen(sec, dflt));
  const uncOn = (sec: string, rows: readonly { uncertainty?: { distribution: string } }[]) =>
    unc.get(
      sec,
      rows.some((r) => r.uncertainty && r.uncertainty.distribution !== 'undefined'),
    );

  const ctx = useMemo(
    () => makeRowCtx((key, fn, coalesce) => set((p) => ({ ...p, [key]: fn(p[key]) }), coalesce)),
    [set],
  );

  const addRow = useCallback(
    (key: ArrayKey, row: object, sectionId: string) => {
      const index = procRef.current[key].length;
      set((p) => ({ ...p, [key]: [...p[key], row] }));
      open.set(sectionId, true);
      focusPath(`${key}.${index}.${FIRST_FIELD[key]}`);
    },
    [set, open],
  );

  const setField = useCallback(
    (patch: Partial<Process>, key: string) => set((p) => ({ ...p, ...patch }), `field:${key}`),
    [set],
  );
  const setWasteOutput = useCallback(
    (patch: Partial<WasteOutput>, field: string) =>
      set((p) => {
        if (!p.wasteOutput) return p;
        const next: Record<string, unknown> = { ...p.wasteOutput, ...patch };
        for (const k of Object.keys(patch)) if (next[k] === undefined) delete next[k];
        return { ...p, wasteOutput: next as unknown as WasteOutput };
      }, `wasteOutput.${field}`),
    [set],
  );

  const setMeta = useCallback(
    (name: string, value: string) =>
      set((p) => ({ ...p, metadata: { ...p.metadata, [name]: value } }), `meta:${name}`),
    [set],
  );
  const removeMeta = useCallback(
    (name: string) =>
      set((p) => {
        const rest = { ...p.metadata };
        delete rest[name];
        return { ...p, metadata: rest };
      }),
    [set],
  );
  const renameMeta = useCallback(
    (from: string, to: string) => {
      if (to === '') return toasts.error('Enter a label for the entry.');
      const clash = Object.keys(procRef.current.metadata).some(
        (k) => k !== from && k.toLowerCase() === to.toLowerCase(),
      );
      if (clash) return toasts.error(`There is already an entry named "${to}".`);
      set((p) => ({
        ...p,
        metadata: Object.fromEntries(
          Object.entries(p.metadata).map(([k, v]) => [k === from ? to : k, v]),
        ),
      }));
    },
    [set, toasts],
  );

  const [saving, setSaving] = useState(false);
  const save = useCallback(async () => {
    if (ro || saving) return;
    const current = procRef.current;
    const refused = (found: readonly { path: string }[]) => {
      if (found.length === 0) return false;
      toasts.error(`Fix ${found.length} error${found.length === 1 ? '' : 's'} before saving`);
      setAttempted(true);
      focusFirstError(found.map((e) => e.path));
      return true;
    };
    const found = validateProcess(current, outerNames, {
      evaluate: makeEvaluator(fileParams, current.parameters),
      ...(knownUnit && { knownUnit }),
    });
    if (refused(found)) return;
    if (id === undefined && libraryId === undefined) {
      toasts.error('Choose a project library first.');
      return;
    }
    setSaving(true);
    try {
      if (refused(await checkNames(providedNames(current)))) return;
      const result =
        id !== undefined
          ? await invoke('process:save', { id, process: current })
          : await invoke('process:create', { libraryId: libraryId!, process: current });
      saved.current = result.process;
      if (id === undefined) {
        // The editor moves to the stored process; nothing stays behind as a "new" draft.
        draft.forget();
        toasts.info('Saved');
        void navigate(LINKS.process(result.id), { replace: true });
        return;
      }
      // Keep anything typed while the save was in flight.
      if (procRef.current === current) draft.reset(result.process);
      else draft.markSaved(result.process);
      setAttempted(false);
      toasts.info('Saved');
    } catch (e) {
      toasts.error(e, 'Save failed');
    } finally {
      setSaving(false);
    }
  }, [
    ro,
    saving,
    id,
    libraryId,
    outerNames,
    fileParams,
    knownUnit,
    checkNames,
    toasts,
    navigate,
    draft,
  ]);
  useShortcut('Ctrl+S', () => void save(), !ro);

  const revert = () => {
    setAttempted(false);
    setTouched(new Set());
    set(saved.current);
  };
  const discard = () => {
    setAttempted(false);
    setTouched(new Set());
    draft.discard();
  };

  if (editableLibs.length === 0 && id === undefined) {
    return (
      <EmptyState title="No project to save into">
        Create a project library first, then add the process to it.
      </EmptyState>
    );
  }
  if (!paramsReady) return <Loading />;

  const waste = isWasteCategoryType(proc.categoryType);
  const scenario = isWasteScenario(proc.categoryType);
  const allocSum = sumOf(
    proc.products.map((p) => p.allocation),
    evaluate,
  );
  const remaining = proc.wasteFractions.filter((f) => f.section === 'remainingWaste');
  const remainingSum = sumOf(
    remaining.map((f) => f.percentage),
    evaluate,
  );
  const categoryTypes = (CATEGORY_TYPES as readonly string[]).includes(proc.categoryType)
    ? CATEGORY_TYPES
    : [...CATEGORY_TYPES, proc.categoryType];
  const library = doc ? doc.library : libraries.find((l) => l.id === libraryId)?.name;

  const fractionRows = (section: WasteFraction['section'], title: string) => {
    const mine: number[] = [];
    proc.wasteFractions.forEach((f, i) => {
      if (f.section === section) mine.push(i);
    });
    const sep = section === 'separatedWaste';
    return (
      <Section
        id={section}
        title={title}
        count={mine.length}
        open={isOpen(section, mine.length > 0)}
        onToggle={() => toggle(section, mine.length > 0)}
        headerExtra={
          !sep && (
            <SectionSum
              path="wasteFractions.sum"
              testId={PE_IDS.remainingSum}
              label="Total"
              sum={remainingSum}
              off={remaining.length > 0 && !isHundredPercent(remainingSum)}
              error={grouped.get('wasteFractions')?.sum}
            />
          )
        }
        actions={
          <AddButton
            label="Add row"
            disabled={ro}
            onClick={() => addRow('wasteFractions', blankWasteFraction(section), section)}
          />
        }
      >
        {mine.length === 0 ? (
          <p className="muted">No rows.</p>
        ) : (
          <>
            <HeadRow
              className={sep ? 'pe-row-frac-sep' : 'pe-row-frac'}
              labels={
                sep
                  ? ['Destination', 'Waste type or material', 'Percentage', 'Comment', '']
                  : ['Destination', 'Percentage', 'Comment', '']
              }
            />
            {mine.map((i) => (
              <WasteFractionRow
                key={i}
                row={proc.wasteFractions[i]!}
                index={i}
                ctx={ctx}
                errors={grouped.get(`wasteFractions.${i}`)}
                ro={ro}
                linkHint={unlinked.get(proc.wasteFractions[i]!.destination)}
                wasteTypes={wasteTypes}
                wasteTypeHint={noMaterial.get(proc.wasteFractions[i]!.wasteType ?? '')}
              />
            ))}
          </>
        )}
      </Section>
    );
  };

  const metaEntries = Object.entries(proc.metadata);
  const docSection = (
    key: 'externalDocuments' | 'literatureReferences',
    title: string,
    addLabel: string,
  ) => {
    const rows = proc[key];
    return (
      <Section
        id={key}
        title={title}
        count={rows.length}
        open={isOpen(key, rows.length > 0)}
        onToggle={() => toggle(key, rows.length > 0)}
        actions={
          <AddButton
            label={addLabel}
            disabled={ro}
            onClick={() => addRow(key, blankDocRef(), key)}
          />
        }
      >
        {rows.length === 0 ? (
          <p className="muted">None.</p>
        ) : (
          <>
            <HeadRow className="pe-row-doc" labels={['Name', 'Comment', '']} />
            {rows.map((r, i) => (
              <DocRefRow
                key={i}
                keyName={key}
                row={r}
                index={i}
                ctx={ctx}
                errors={grouped.get(`${key}.${i}`)}
                ro={ro}
              />
            ))}
          </>
        )}
      </Section>
    );
  };

  return (
    <LinkScopeContext.Provider value={linkScope}>
      <div data-testid={TEST_IDS.processEditor} onInput={touch} onChange={touch} onBlur={touch}>
        <div className="toolbar pe-header">
          <input
            className={`input pe-name${grouped.get('name') ? ' input-invalid' : ''}${id === undefined ? ' pe-name-new' : ''}`}
            type="text"
            value={proc.name}
            placeholder="Process name"
            aria-label="Process name"
            disabled={ro}
            data-path="name"
            data-testid={TEST_IDS.processName}
            onChange={(e) => setField({ name: e.target.value }, 'name')}
          />
          {id === undefined && editableLibs.length > 1 ? (
            <label className="pe-inline">
              <span className="field-label">Library</span>
              <select
                className="select pe-library"
                value={targetLib}
                data-testid={PE_IDS.libraryTarget}
                onChange={(e) => setTargetLib(Number(e.target.value))}
              >
                {editableLibs.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="muted">{library}</span>
          )}
          <span className="badge">
            {proc.kind === 'system' ? 'System process' : 'Unit process'}
          </span>
          {/* Always laid out, so the header doesn't move on the first edit. */}
          <span className={draft.dirty ? 'badge pe-dirty' : 'badge pe-dirty pe-dirty-off'}>
            Unsaved changes
          </span>
          <span className="toolbar-spacer" />
          {aiReady && id !== undefined && (
            <button
              type="button"
              className="btn"
              data-testid={TEST_IDS.findEquivalents}
              onClick={() =>
                void navigate(LINKS.assistant({ tab: 'equivalents', equivalentOf: id }))
              }
            >
              Find equivalents
            </button>
          )}
          {/* A new process has nothing to analyse yet; its name needs the room. */}
          {doc && (
            <AnalyzeButton
              link={analyzeLink(
                {
                  product: doc.process.products[0],
                  libraryId: doc.libraryId,
                  library: doc.library,
                },
                libraries,
              )}
              saved={!draft.dirty}
              noProduct="Only a process with a product output can be analysed"
            />
          )}
          <button
            type="button"
            className="btn"
            data-testid={TEST_IDS.revert}
            disabled={ro || !draft.dirty}
            onClick={revert}
          >
            Revert
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid={TEST_IDS.saveProcess}
            disabled={ro || saving}
            onClick={() => void save()}
          >
            Save
          </button>
        </div>
        {grouped.get('name')?.[''] && (
          <div className="field-error" role="alert" data-testid={TEST_IDS.fieldError}>
            {grouped.get('name')?.['']}
          </div>
        )}

        {id === undefined && draft.restored && draft.dirty && (
          <RestoredDraftBanner what="process" onDiscard={discard} />
        )}
        {id !== undefined && draft.restoredStale && draft.dirty && (
          <StaleDraftBanner what="this process" onDiscard={discard} />
        )}
        {ro && doc && (
          <ReadOnlyBanner
            item={{ kind: 'process', id: doc.id }}
            library={doc.library}
            projects={editableLibs}
          />
        )}
        {filePars.error && (
          <div className="banner banner-error" role="alert">
            Could not load the library parameters ({filePars.error}). Parameter names are not
            checked.
          </div>
        )}

        <Section
          id="documentation"
          title="Documentation"
          open={isOpen('documentation', true)}
          onToggle={() => toggle('documentation', true)}
        >
          <div className="form-grid pe-doc-grid">
            <label className="field">
              <span className="field-label">Category type</span>
              <select
                className="select"
                value={proc.categoryType}
                disabled={ro}
                data-testid={PE_IDS.categoryType}
                onChange={(e) => set((p) => withCategoryType(p, e.target.value))}
              >
                {categoryTypes.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">Identifier</span>
              <input
                className="input mono"
                type="text"
                value={proc.identifier ?? ''}
                readOnly
                aria-label="Identifier"
              />
            </label>
            <label className="checkbox pe-check">
              <input
                type="checkbox"
                checked={proc.infrastructure}
                disabled={ro}
                data-testid={PE_IDS.infrastructure}
                onChange={(e) => setField({ infrastructure: e.target.checked }, 'infrastructure')}
              />
              Infrastructure process
            </label>
          </div>
          <datalist id="pe-metadata-labels">
            {METADATA_SUGGESTIONS.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <Section
            id="metadata"
            title="Entries"
            count={metaEntries.length}
            open={isOpen('metadata', true)}
            onToggle={() => toggle('metadata', true)}
            actions={
              <AddButton
                label="Add entry"
                disabled={ro}
                onClick={() => {
                  const key = nextMetadataKey(procRef.current.metadata);
                  set((p) => ({ ...p, metadata: { ...p.metadata, [key]: '' } }));
                  open.set('metadata', true);
                  focusPath(`metadata.${key}.value`);
                }}
              />
            }
          >
            {metaEntries.length === 0 ? (
              <p className="muted">No entries.</p>
            ) : (
              metaEntries.map(([name, value]) => (
                <MetadataRow
                  key={name}
                  name={name}
                  value={value}
                  ro={ro}
                  onValue={setMeta}
                  onRename={renameMeta}
                  onRemove={removeMeta}
                />
              ))
            )}
          </Section>
          {docSection('externalDocuments', 'External documents', 'Add document')}
          {docSection('literatureReferences', 'Literature references', 'Add reference')}
        </Section>

        {waste ? (
          <Section
            id="wasteOutput"
            title={scenario ? 'Waste scenario output' : 'Waste treatment output'}
            open={isOpen('wasteOutput', true)}
            onToggle={() => toggle('wasteOutput', true)}
            actions={
              !proc.wasteOutput && (
                <AddButton
                  label="Add row"
                  disabled={ro}
                  onClick={() =>
                    set((p) => ({ ...p, wasteOutput: blankWasteOutput(p.categoryType) }))
                  }
                />
              )
            }
          >
            {proc.wasteOutput ? (
              <>
                <HeadRow
                  className="pe-row-wasteout"
                  labels={['Name', 'Amount', 'Unit', 'Waste type', 'Category', 'Comment']}
                />
                <WasteOutputBlock
                  row={proc.wasteOutput}
                  errors={grouped.get('wasteOutput')}
                  ro={ro}
                  units={units}
                  wasteTypes={wasteTypes}
                  onChange={setWasteOutput}
                />
              </>
            ) : (
              <p className="muted">No waste output.</p>
            )}
          </Section>
        ) : (
          <Section
            id="products"
            title="Products"
            count={proc.products.length}
            open={isOpen('products', true)}
            onToggle={() => toggle('products', true)}
            headerExtra={
              <SectionSum
                path="products.sum"
                testId={TEST_IDS.allocationSum}
                label="Allocation total"
                sum={allocSum}
                off={proc.products.length > 0 && !isHundredPercent(allocSum)}
                error={grouped.get('products')?.sum}
              />
            }
            actions={
              <AddButton
                label="Add row"
                disabled={ro}
                onClick={() => addRow('products', { ...blankProduct(), allocation: 0 }, 'products')}
              />
            }
          >
            {proc.products.length === 0 ? (
              <p className="muted">No products.</p>
            ) : (
              <>
                <HeadRow
                  className="pe-row-product"
                  labels={[
                    'Name',
                    'Amount',
                    'Unit',
                    'Allocation %',
                    'Waste type',
                    'Category',
                    'Comment',
                    '',
                  ]}
                />
                {proc.products.map((p, i) => (
                  <ProductRow
                    key={i}
                    row={p}
                    index={i}
                    ctx={ctx}
                    errors={grouped.get(`products.${i}`)}
                    ro={ro}
                    units={units}
                    canRemove={proc.products.length > 1}
                    wasteTypes={wasteTypes}
                  />
                ))}
              </>
            )}
          </Section>
        )}

        {TECHNOSPHERE_SECTIONS.map((s) => (
          <TechnosphereBlock
            key={s.key}
            sectionKey={s.key}
            title={s.title}
            rows={proc.technosphere}
            errors={grouped}
            unlinked={unlinked}
            ro={ro}
            ctx={ctx}
            units={units}
            open={isOpen(s.key, hasRows(proc.technosphere, s.key))}
            onToggle={() => toggle(s.key, hasRows(proc.technosphere, s.key))}
            showUnc={uncOn(
              s.key,
              proc.technosphere.filter((r) => r.section === s.key),
            )}
            onToggleUnc={() =>
              unc.toggle(
                s.key,
                uncOn(
                  s.key,
                  proc.technosphere.filter((r) => r.section === s.key),
                ),
              )
            }
            onAdd={() => addRow('technosphere', blankTechnosphere(s.key), s.key)}
          />
        ))}

        {ELEMENTARY_SECTIONS.map((s) => (
          <ElementaryBlock
            key={s.key}
            sectionKey={s.key}
            title={s.title}
            rows={proc.elementary}
            errors={grouped}
            ro={ro}
            ctx={ctx}
            units={units}
            open={isOpen(s.key, hasRows(proc.elementary, s.key))}
            onToggle={() => toggle(s.key, hasRows(proc.elementary, s.key))}
            showUnc={uncOn(
              s.key,
              proc.elementary.filter((r) => r.section === s.key),
            )}
            onToggleUnc={() =>
              unc.toggle(
                s.key,
                uncOn(
                  s.key,
                  proc.elementary.filter((r) => r.section === s.key),
                ),
              )
            }
            onAdd={() => addRow('elementary', blankElementary(s.key), s.key)}
          />
        ))}

        {scenario && (
          <>
            {fractionRows('separatedWaste', 'Separated waste')}
            {fractionRows('remainingWaste', 'Remaining waste')}
          </>
        )}

        <ParameterBlock
          id="parameters"
          title="Process parameters"
          params={proc.parameters}
          scope="process"
          errors={grouped}
          ro={ro}
          ctx={ctx}
          open={isOpen('parameters', proc.parameters.length > 0)}
          onToggle={() => toggle('parameters', proc.parameters.length > 0)}
          showUnc={unc.get(
            'parameters',
            proc.parameters.some(
              (p) =>
                p.kind === 'input' && p.uncertainty && p.uncertainty.distribution !== 'undefined',
            ),
          )}
          onToggleUnc={() =>
            unc.toggle(
              'parameters',
              unc.get(
                'parameters',
                proc.parameters.some(
                  (p) =>
                    p.kind === 'input' &&
                    p.uncertainty &&
                    p.uncertainty.distribution !== 'undefined',
                ),
              ),
            )
          }
          onAdd={(row) => addRow('parameters', row, 'parameters')}
        />
      </div>
    </LinkScopeContext.Provider>
  );
}

/** The total in a section's header, or what is wrong with it. */
function SectionSum(props: {
  path: string;
  testId: string;
  label: string;
  sum: number | undefined;
  off: boolean;
  error: string | undefined;
}) {
  const { path, testId, label, sum, off, error } = props;
  return (
    // Focused when a save is refused, as the first invalid field would be.
    <span
      className={off ? 'pe-sum pe-bad' : 'pe-sum'}
      data-path={path}
      data-testid={testId}
      tabIndex={-1}
    >
      {error ? (
        <span role="alert" data-testid={TEST_IDS.fieldError}>
          {error}
        </span>
      ) : (
        `${label} ${sum === undefined ? '—' : `${round(sum)} %`}`
      )}
    </span>
  );
}

function hasRows(rows: readonly { section: string }[], section: string): boolean {
  return rows.some((r) => r.section === section);
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;
