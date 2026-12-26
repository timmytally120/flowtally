/* eslint-disable react-hooks/set-state-in-effect -- editor state follows route loads, undo and typeahead results */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import type { CalculationSetup, SetupProduct } from '../../../core/model';
import type { MappingMode, ProductRef, UnitInfo } from '../../../shared/dto';
import { LINKS, TEST_IDS } from '../../../shared/testids';
import { Loading, LoadError } from '../../components/EmptyState';
import { LibraryOrder } from '../../components/LibraryOrder';
import { RestoredDraftBanner, StaleDraftBanner } from '../../components/RestoredDraft';
import { useToasts } from '../../components/Toasts';
import { useAppState } from '../../lib/app-state';
import { hasStashedDraft, useDraft } from '../../lib/draft';
import { useInvoke } from '../../lib/hooks';
import { invoke } from '../../lib/ipc';
import { useShortcut } from '../../lib/shortcuts';
import './calculate.css';
import { withParameterSets } from './parameter-set-helpers';
import { ParameterSetsEditor } from './ParameterSetsEditor';
import {
  emptyLine,
  emptySetup,
  isValid,
  moveItem,
  newSetup,
  prefillKey,
  prefillOf,
  matchMethod,
  methodLabel,
  methodRefOf,
  repeatedMethodNames,
  sameMethod,
  startValue,
  validateSetup,
  withNwSet,
} from './setup-helpers';

/** The select value of a stored method the list doesn't resolve (missing, or ambiguous by name). */
const STORED_METHOD = 'stored';

/** Start values of new setups by draft key (see `startValue`). */
const NEW_STARTS = new Map<string, CalculationSetup>();

const MAPPING_HELP =
  'Only matters for data imported from open formats: it links their flows to the method’s substances.';

export function SetupEditor() {
  const params = useParams();
  const [search] = useSearchParams();
  const id = params.id !== undefined && params.id !== 'new' ? Number(params.id) : undefined;
  const queryLib = search.get('library');
  const prefill = useMemo(() => prefillOf(search), [search]);
  const navigate = useNavigate();
  const toasts = useToasts();
  const app = useAppState();

  const doc = useInvoke('setup:get', [{ id: id ?? 0 }], [id], {
    skip: id === undefined,
    refreshOn: ['setup'],
  });
  const methods = useInvoke('method:list', [], []);
  const units = useInvoke('units:list', [], []);
  const allLibraries = useInvoke('library:list', [], []);

  // A new setup keeps its unsaved draft per library, like a stored one; one from Analyze or
  // Compare per library and product list, so it never replaces a blank new setup's draft.
  const draftKey =
    id !== undefined ? `setup:${id}` : `setup:new:${queryLib ?? ''}${prefillKey(prefill)}`;
  const [placeholder] = useState(emptySetup);
  const draft = useDraft<CalculationSetup>(placeholder, draftKey);
  const calcButton = useRef<HTMLButtonElement>(null);
  const [loadedKey, setLoadedKey] = useState<string>();
  const [libraryId, setLibraryId] = useState<number>();
  const [editable, setEditable] = useState(true);
  const [mapping, setMapping] = useState<MappingMode>('accepted');
  const [customLibs, setCustomLibs] = useState<string[]>();
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);

  // Libraries and flow mapping count for one setup's calculation; another setup starts afresh.
  const startOver = () => {
    setCustomLibs(undefined);
    setMapping('accepted');
    setAttempted(false);
  };

  // Load the draft once per route target (and again after the stored setup changed elsewhere).
  useEffect(() => {
    if (id === undefined) {
      // A new setup starts with its project's default method, so it waits for both lists.
      if (!allLibraries.data || !methods.data) return;
      const key = draftKey;
      if (loadedKey === key) return;
      // The editor's first load keeps a draft it restored when it mounted (on the placeholder).
      const keepRestored = loadedKey === undefined && draft.restored;
      setLoadedKey(key);
      if (keepRestored) NEW_STARTS.set(key, placeholder);
      else {
        const lib = allLibraries.data.find((l) => String(l.id) === queryLib && l.editable);
        const def = lib?.defaultMethod;
        const known = def !== undefined && matchMethod(def, methods.data).item !== undefined;
        const fresh = newSetup({
          ...(prefill && { prefill }),
          ...(known && { defaultMethod: def }),
        });
        draft.reset(startValue(NEW_STARTS, key, fresh, hasStashedDraft(key)));
      }
      setLibraryId(queryLib ? Number(queryLib) : undefined);
      setEditable(true);
      startOver();
    } else if (doc.data && doc.data.id === id) {
      const key = `id:${id}`;
      // Not after a save (it sets the key) or a reload of the same setup, such as an Undo.
      if (loadedKey !== key) startOver();
      if (loadedKey === key && draft.dirty) return;
      if (loadedKey === key && doc.data.setup === draft.value) return;
      setLoadedKey(key);
      draft.reset(doc.data.setup);
      setLibraryId(doc.data.libraryId);
      setEditable(doc.data.editable);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, draftKey, doc.data, allLibraries.data, methods.data]);

  // From Analyze or Compare, the next step is Calculate.
  useEffect(() => {
    if (id === undefined && prefill && loadedKey === draftKey) calcButton.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedKey]);

  // Until the opened setup is loaded, the draft is still the one before: neither shown nor run.
  const loaded = loadedKey === (id === undefined ? draftKey : `id:${id}`);
  const setup = draft.value;
  const errors = useMemo(() => validateSetup(setup), [setup]);
  const patch = (p: Partial<CalculationSetup>, key?: string) =>
    draft.set((s) => ({ ...s, ...p }), key);
  const setLine = (i: number, p: Partial<SetupProduct>, key?: string) =>
    draft.set(
      (s) => ({ ...s, products: s.products.map((l, j) => (j === i ? { ...l, ...p } : l)) }),
      key,
    );

  // Method / NW set
  // The method is the listed one the calculation will use: by library, else by a name
  // only one library has. A stored name that several libraries have is ambiguous until chosen.
  const methodName = setup.method?.method ?? '';
  const repeated = useMemo(() => repeatedMethodNames(methods.data ?? []), [methods.data]);
  const match = matchMethod(setup.method, methods.data ?? []);
  const methodItem = match.item;
  const ambiguous =
    setup.method !== undefined && setup.method.library === undefined && match.candidates.length > 1;
  const methodInfo = useInvoke('method:get', [{ id: methodItem?.id ?? 0 }], [methodItem?.id], {
    skip: methodItem === undefined,
  });
  const nwSets = methodInfo.data?.nwSets ?? [];
  const setMethod = (value: string) => {
    if (value === STORED_METHOD) return;
    if (value === '') {
      draft.set((s) => omitMethod(s), 'method');
      return;
    }
    const item = methods.data?.find((m) => String(m.id) === value);
    if (!item) return;
    draft.set((s) => ({ ...s, method: methodRefOf(item) }), 'method');
    // A method with exactly one NW set gets it (in the same undo step as the method).
    invoke('method:get', { id: item.id })
      .then((info) => {
        const only = info.nwSets.length === 1 ? info.nwSets[0]!.name : undefined;
        if (only === undefined) return;
        draft.set(
          (s) =>
            s.method?.method === item.name &&
            s.method.library === item.library &&
            s.method.nwSet === undefined
              ? { ...s, method: methodRefOf(item, only) }
              : s,
          'method',
        );
      })
      .catch(() => undefined);
  };

  // Link-preference libraries
  const projectsKey = [...new Set(setup.products.map((p) => p.project))].join('|');
  const defaults = useInvoke('calc:libraries', [{ setup }], [projectsKey], {
    skip: setup.products.length === 0,
    refreshOn: ['project-libraries'],
  });
  const libs = customLibs ?? defaults.data ?? [];
  const kindOf = new Map((allLibraries.data ?? []).map((l) => [l.name, l.kind]));

  const effectiveLibraryId =
    libraryId ?? (allLibraries.data ?? []).find((l) => l.kind === 'project')?.id;
  const project = (allLibraries.data ?? []).find((l) => l.id === effectiveLibraryId && l.editable);
  // Compared as the calculation resolves them, so a name-only reference (from a file imported
  // before its method) is the default when it means the same method.
  const defaultItem = matchMethod(project?.defaultMethod, methods.data ?? []).item;
  const isDefault =
    project !== undefined &&
    (sameMethod(setup.method, project.defaultMethod) ||
      (methodItem !== undefined &&
        methodItem.id === defaultItem?.id &&
        setup.method?.nwSet === project.defaultMethod?.nwSet));

  const makeDefault = async () => {
    if (!project) return;
    setBusy(true);
    try {
      await invoke('library:set-default-method', {
        id: project.id,
        ...(setup.method && { method: setup.method }),
      });
      toasts.info(
        setup.method
          ? `New setups in "${project.name}" start with this method`
          : `"${project.name}" has no default method now`,
      );
    } catch (e) {
      toasts.error(e, 'Default method');
    } finally {
      setBusy(false);
    }
  };

  const save = async (): Promise<boolean> => {
    if (!loaded) return false;
    setAttempted(true);
    if (!isValid(errors)) return false;
    if (effectiveLibraryId === undefined) {
      toasts.error('Choose a project library for this setup first.', 'Save');
      return false;
    }
    if (!editable) {
      toasts.error('This setup belongs to a read-only library.', 'Save');
      return false;
    }
    setBusy(true);
    try {
      const saved = await invoke('setup:save', {
        ...(id !== undefined && { id }),
        libraryId: effectiveLibraryId,
        setup,
      });
      setLoadedKey(`id:${saved.id}`);
      // A new setup moves to its stored id; nothing stays behind as a "new" draft.
      if (id === undefined) draft.forget();
      draft.reset(saved.setup);
      toasts.info('Setup saved');
      if (id === undefined) void navigate(LINKS.setup(saved.id), { replace: true });
      return true;
    } catch (e) {
      toasts.error(e, 'Save');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const calculate = async () => {
    if (!loaded) return;
    setAttempted(true);
    if (!isValid(errors)) return;
    setBusy(true);
    try {
      const calcId = await app.runCalc({
        setup,
        // Without a choice of its own the calculation takes the setup's default libraries itself.
        ...(customLibs && { libraries: customLibs }),
        mapping,
      });
      void navigate(LINKS.result(calcId));
    } catch (e) {
      toasts.error(e, 'Calculate');
    } finally {
      setBusy(false);
    }
  };

  useShortcut('Ctrl+S', () => void save());
  useShortcut('Ctrl+Enter', () => void calculate());

  if (id !== undefined && doc.error) return <LoadError message={doc.error} onRetry={doc.reload} />;
  if (id !== undefined && !loaded) return <Loading />;
  if (id === undefined && (!allLibraries.data || !methods.data)) {
    const error = allLibraries.error ?? methods.error;
    if (error) {
      return (
        <LoadError
          message={error}
          onRetry={() => {
            allLibraries.reload();
            methods.reload();
          }}
        />
      );
    }
    return <Loading />;
  }
  if (!loaded) return <Loading />;

  const showName = attempted && errors.name;
  return (
    <section className="screen calc-editor" data-testid={TEST_IDS.setupEditor}>
      <div className="toolbar">
        <h1 data-testid={TEST_IDS.routeTitle}>
          {id === undefined ? 'New calculation setup' : 'Calculation setup'}
        </h1>
        <span className="toolbar-spacer" />
        {draft.dirty && <span className="badge">Unsaved</span>}
        <button
          type="button"
          className="btn"
          data-testid={TEST_IDS.saveSetup}
          // A new setup can be saved as it is (Analyze fills it in).
          disabled={busy || (id !== undefined && !draft.dirty)}
          onClick={() => void save()}
          title="Ctrl+S"
        >
          Save
        </button>
        <button
          type="button"
          className="btn btn-primary"
          data-testid={TEST_IDS.calculate}
          ref={calcButton}
          disabled={busy}
          onClick={() => void calculate()}
          title="Ctrl+Enter"
        >
          Calculate
        </button>
      </div>
      {id === undefined && draft.restored && draft.dirty && (
        <RestoredDraftBanner
          what="calculation setup"
          onDiscard={() => {
            draft.discard();
            setCustomLibs(undefined);
            setAttempted(false);
          }}
        />
      )}
      {id !== undefined && draft.restoredStale && draft.dirty && (
        <StaleDraftBanner
          what="this setup"
          onDiscard={() => {
            draft.discard();
            setCustomLibs(undefined);
            setAttempted(false);
          }}
        />
      )}
      {!editable && (
        <div className="banner">This setup is in a read-only library; you can still calculate.</div>
      )}

      <div className="form-grid">
        <label className="field">
          <span className="field-label">Name</span>
          <input
            className={showName ? 'input input-invalid' : 'input'}
            data-testid={TEST_IDS.setupName}
            value={setup.name}
            onChange={(e) => patch({ name: e.target.value }, 'name')}
          />
          {showName && <span className="field-error">{errors.name}</span>}
        </label>
        <label className="field">
          <span className="field-label">Comment</span>
          <input
            className="input"
            value={setup.comment ?? ''}
            onChange={(e) => {
              const c = e.target.value;
              draft.set((s) => withComment(s, c), 'comment');
            }}
          />
        </label>
      </div>

      <fieldset className="calc-fieldset">
        <legend>Calculation type</legend>
        {(['analyze', 'compare'] as const).map((c) => (
          <label key={c} className="calc-inline">
            <input
              type="radio"
              name="calculation"
              checked={setup.calculation === c}
              onChange={() => patch({ calculation: c })}
            />
            {c === 'analyze' ? 'Analyze' : 'Compare'}
          </label>
        ))}
      </fieldset>

      <h2>Products</h2>
      <p className="muted calc-hint">
        {setup.calculation === 'analyze'
          ? 'Analyze calculates one system; extra lines are added together.'
          : 'Compare calculates each line as its own result column.'}
      </p>
      {attempted && errors.products && <p className="field-error">{errors.products}</p>}
      <div className="calc-lines">
        {setup.products.map((line, i) => (
          <ProductLine
            key={i}
            line={line}
            index={i}
            count={setup.products.length}
            units={units.data ?? []}
            error={attempted ? errors.lines[i] : undefined}
            onChange={(p, key) => setLine(i, p, key)}
            onRemove={() =>
              draft.set((s) => ({ ...s, products: s.products.filter((_, j) => j !== i) }))
            }
            onMove={(to) => draft.set((s) => ({ ...s, products: moveItem(s.products, i, to) }))}
          />
        ))}
      </div>
      <button
        type="button"
        className="btn btn-small"
        onClick={() => draft.set((s) => ({ ...s, products: [...s.products, emptyLine()] }))}
      >
        Add product
      </button>

      <ParameterSetsEditor
        // Another setup starts with its picker closed.
        key={loadedKey}
        setup={setup}
        libraries={customLibs}
        problems={attempted ? errors.parameterSets : undefined}
        onChange={(sets, key) => draft.set((s) => withParameterSets(s, sets), key)}
      />

      <h2>Method</h2>
      <div className="form-grid">
        <label className="field">
          <span className="field-label">Impact assessment method</span>
          {/* Options are methods by id: two libraries' methods of one name are two choices. */}
          <select
            className="select"
            data-testid={TEST_IDS.setupMethod}
            value={methodItem ? String(methodItem.id) : setup.method ? STORED_METHOD : ''}
            onChange={(e) => setMethod(e.target.value)}
          >
            <option value="">No method</option>
            {setup.method && !methodItem && (
              <option value={STORED_METHOD}>
                {ambiguous
                  ? `${methodName} (choose a library)`
                  : setup.method.library !== undefined
                    ? `${methodName} (${setup.method.library})`
                    : methodName}
              </option>
            )}
            {(methods.data ?? []).map((m) => (
              <option key={m.id} value={String(m.id)}>
                {methodLabel({ method: m.name, library: m.library }, repeated)}
              </option>
            ))}
          </select>
          {ambiguous && (
            <span className="field-error" data-testid={TEST_IDS.setupMethodAmbiguous}>
              Several libraries have a method named “{methodName}” (
              {match.candidates.map((m) => m.library).join(', ')}). Choose one.
            </span>
          )}
        </label>
        <label className="field">
          <span className="field-label">Normalisation and weighting set</span>
          <select
            className="select"
            data-testid={TEST_IDS.setupNwSet}
            disabled={methodName === ''}
            value={setup.method?.nwSet ?? ''}
            onChange={(e) =>
              draft.set((s) =>
                s.method ? { ...s, method: withNwSet(s.method, e.target.value) } : s,
              )
            }
          >
            <option value="">No set</option>
            {setup.method?.nwSet && !nwSets.some((n) => n.name === setup.method?.nwSet) && (
              <option value={setup.method.nwSet}>{setup.method.nwSet}</option>
            )}
            {nwSets.map((n) => (
              <option key={n.name} value={n.name}>
                {n.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {project &&
        (isDefault ? (
          setup.method && (
            <p className="muted calc-hint" data-testid={TEST_IDS.defaultMethodNote}>
              The default method of “{project.name}”.
            </p>
          )
        ) : (
          <button
            type="button"
            className="btn btn-small"
            data-testid={TEST_IDS.makeDefaultMethod}
            disabled={busy}
            title="New setups in this project start with this method and NW set"
            onClick={() => void makeDefault()}
          >
            {setup.method
              ? `Make default for “${project.name}”`
              : `Clear the default of “${project.name}”`}
          </button>
        ))}

      <h2>Options</h2>
      <div className="calc-checks">
        <label className="calc-inline">
          <input
            type="checkbox"
            className="checkbox"
            checked={setup.perSubCompartment}
            onChange={(e) => patch({ perSubCompartment: e.target.checked })}
          />
          Inventory per sub-compartment
        </label>
        <label className="calc-inline">
          <input
            type="checkbox"
            className="checkbox"
            checked={setup.excludeInfrastructure}
            onChange={(e) => patch({ excludeInfrastructure: e.target.checked })}
          />
          Exclude infrastructure processes
        </label>
        <label className="calc-inline">
          <input
            type="checkbox"
            className="checkbox"
            checked={setup.excludeLongTerm}
            onChange={(e) => patch({ excludeLongTerm: e.target.checked })}
          />
          Exclude long-term emissions
        </label>
      </div>

      <h2>Flow mapping</h2>
      <label className="field calc-narrow">
        <span className="field-label">Map flows when calculating</span>
        <select
          className="select"
          data-testid={TEST_IDS.flowMapping}
          value={mapping}
          onChange={(e) => setMapping(e.target.value as MappingMode)}
        >
          <option value="off">Off</option>
          <option value="accepted">Accepted rules</option>
          <option value="proposed">Accepted rules and proposals</option>
        </select>
      </label>
      <p className="muted calc-hint">{MAPPING_HELP}</p>

      <h2>Libraries used for linking</h2>
      <p className="muted calc-hint">
        Earlier libraries win when several supply the same product. The list starts from each
        project&apos;s Libraries (Explorer &gt; project &gt; Libraries); changes here apply to this
        calculation only.
      </p>
      <LibraryOrder
        libs={libs.map((name) => ({
          name,
          ...(kindOf.get(name) !== undefined && { kind: kindOf.get(name) }),
        }))}
        available={(allLibraries.data ?? []).map((l) => ({ name: l.name, kind: l.kind }))}
        isCustom={customLibs !== undefined}
        onChange={(l) => setCustomLibs(l.map((x) => x.name))}
        onReset={() => setCustomLibs(undefined)}
      />
    </section>
  );
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

function omitMethod(s: CalculationSetup): CalculationSetup {
  const copy: Mutable<CalculationSetup> = { ...s };
  delete copy.method;
  return copy;
}

function withComment(s: CalculationSetup, comment: string): CalculationSetup {
  const copy: Mutable<CalculationSetup> = { ...s };
  delete copy.comment;
  return comment === '' ? copy : { ...copy, comment };
}

// ---- product line -------------------------------------------------------------------------------

function ProductLine(props: {
  line: SetupProduct;
  index: number;
  count: number;
  units: UnitInfo[];
  error: string | undefined;
  onChange(p: Partial<SetupProduct>, key?: string): void;
  onRemove(): void;
  onMove(to: number): void;
}) {
  const { line, index, count, units, error } = props;
  const quantity = units.find((u) => u.name === line.unit)?.quantity;
  const options = quantity ? units.filter((u) => u.quantity === quantity) : [];
  const names = options.map((u) => u.name);
  if (line.unit !== '' && !names.includes(line.unit)) names.unshift(line.unit);
  return (
    <div className="calc-line" role="group" aria-label={`Product ${index + 1}`}>
      <AmountInput
        value={line.amount}
        invalid={error !== undefined && !(line.amount > 0)}
        onChange={(v) => props.onChange({ amount: v }, `amount${index}`)}
      />
      <select
        className="select calc-unit"
        aria-label="Unit"
        value={line.unit}
        onChange={(e) => props.onChange({ unit: e.target.value })}
      >
        {line.unit === '' && <option value="">Unit</option>}
        {names.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
      <ProductPicker
        value={line.product}
        project={line.project}
        invalid={error !== undefined && (line.product === '' || line.project === '')}
        onType={(text) => props.onChange({ product: text, project: '' }, `product${index}`)}
        onPick={(r) => props.onChange({ product: r.product, project: r.library, unit: r.unit })}
      />
      <span className="calc-line-actions">
        <button
          type="button"
          className="btn btn-small btn-icon"
          aria-label="Move up"
          disabled={index === 0}
          onClick={() => props.onMove(index - 1)}
        >
          ↑
        </button>
        <button
          type="button"
          className="btn btn-small btn-icon"
          aria-label="Move down"
          disabled={index === count - 1}
          onClick={() => props.onMove(index + 1)}
        >
          ↓
        </button>
        <button
          type="button"
          className="btn btn-small btn-danger"
          aria-label="Remove product"
          onClick={() => props.onRemove()}
        >
          Remove
        </button>
      </span>
      {error && <span className="field-error calc-line-error">{error}</span>}
    </div>
  );
}

function AmountInput({
  value,
  invalid,
  onChange,
}: {
  value: number;
  invalid: boolean;
  onChange: (v: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    if (Number(text) !== value && !(Number.isNaN(value) && text.trim() === '')) {
      setText(String(value));
    }
    // Only follow outside changes (undo, load).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <input
      className={
        invalid ? 'input input-number input-invalid calc-amount' : 'input input-number calc-amount'
      }
      aria-label="Amount"
      inputMode="decimal"
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const t = e.target.value.trim();
        onChange(t === '' ? Number.NaN : Number(t));
      }}
    />
  );
}

function ProductPicker(props: {
  value: string;
  project: string;
  invalid: boolean;
  onType(text: string): void;
  onPick(r: ProductRef): void;
}) {
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<ProductRef[]>([]);
  const [active, setActive] = useState(0);
  const seq = useRef(0);
  const text = props.value;

  useEffect(() => {
    if (!open || text.trim().length < 2) {
      setResults([]);
      return;
    }
    const n = ++seq.current;
    const t = setTimeout(() => {
      invoke('search:products', { text, limit: 20, kinds: ['product', 'stage'] })
        .then((r) => {
          if (n === seq.current) {
            setResults(r);
            setActive(0);
          }
        })
        .catch(() => undefined);
    }, 150);
    return () => clearTimeout(t);
  }, [text, open]);

  const pick = (r: ProductRef) => {
    props.onPick(r);
    setOpen(false);
  };

  return (
    <div className="calc-picker">
      <input
        className={props.invalid ? 'input input-invalid' : 'input'}
        aria-label="Product"
        role="combobox"
        aria-expanded={open && results.length > 0}
        aria-autocomplete="list"
        placeholder="Search products"
        value={text}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => {
          setOpen(true);
          props.onType(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, results.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter' && open && results[active]) {
            e.preventDefault();
            e.stopPropagation();
            pick(results[active]);
          } else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {props.project !== '' && <span className="calc-project muted">{props.project}</span>}
      {open && results.length > 0 && (
        <ul className="calc-suggest" role="listbox">
          {results.map((r, i) => (
            <li
              key={`${r.source}${r.id}${r.product}`}
              role="option"
              aria-selected={i === active}
              className={
                i === active ? 'calc-suggest-item calc-suggest-active' : 'calc-suggest-item'
              }
              onMouseDown={(e) => {
                e.preventDefault();
                pick(r);
              }}
            >
              <span>{r.product}</span>
              <span className="muted">
                {r.unit} · {r.library}
                {r.source === 'stage' ? ' · stage' : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
