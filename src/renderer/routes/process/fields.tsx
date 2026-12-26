import {
  memo,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { Amount, Distribution, Uncertainty } from '../../../core/model';
import { TEST_IDS } from '../../../shared/testids';
import type { ProductFilter, UnitInfo } from '../../../shared/dto';
import { formatAmount, parseAmount } from '../../lib/format';
import { invoke } from '../../lib/ipc';
import { inScopeFirst, OUTSIDE_SCOPE, useLinkScope } from '../../lib/link-scope';
import { productKindLabel } from '../../lib/products';

/** Props shared by the form controls of the editor. */
export interface ControlProps {
  /** `data-path` of the control, used to focus the first invalid field. */
  path: string;
  label: string;
  disabled?: boolean;
  invalid?: boolean;
  testId?: string;
}

/** A control with its validation message under it. */
export function Cell({
  error,
  hint,
  children,
  className,
}: {
  error?: string | undefined;
  /** A non-blocking note, shown when there is no error. */
  hint?: string | undefined;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className ? `pe-cell ${className}` : 'pe-cell'}>
      {children}
      {error ? (
        <div className="field-error" role="alert" data-testid={TEST_IDS.fieldError}>
          {error}
        </div>
      ) : (
        hint && (
          <div className="field-hint" data-testid={TEST_IDS.fieldHint}>
            {hint}
          </div>
        )
      )}
    </div>
  );
}

const cls = (base: string, invalid?: boolean) => (invalid ? `${base} input-invalid` : base);

/**
 * A text box that keeps what the user typed while the parsed value it produces is unchanged, so
 * `0.` or `1e` survive a round trip through a numeric model value.
 */
function SyncedInput<T>({
  value,
  format,
  parse,
  onChange,
  numeric,
  placeholder,
  ...c
}: ControlProps & {
  value: T;
  format: (v: T) => string;
  parse: (text: string) => T;
  onChange: (v: T) => void;
  numeric?: boolean;
  placeholder?: string;
}) {
  const [text, setText] = useState(() => format(value));
  // Only an outside change of the value (undo, load) rewrites the text.
  const [seen, setSeen] = useState(value);
  if (!Object.is(seen, value)) {
    setSeen(value);
    if (!Object.is(parse(text), value)) setText(format(value));
  }
  return (
    <input
      className={cls(numeric ? 'input input-number' : 'input', c.invalid)}
      type="text"
      inputMode={numeric ? 'decimal' : undefined}
      spellCheck={false}
      value={text}
      placeholder={placeholder}
      disabled={c.disabled}
      aria-label={c.label}
      aria-invalid={c.invalid || undefined}
      data-path={c.path}
      data-testid={c.testId}
      onChange={(e) => {
        setText(e.target.value);
        onChange(parse(e.target.value));
      }}
    />
  );
}

const formatNum = (n: number) => (Number.isNaN(n) ? '' : String(n));
const parseNum = (t: string) => (t.trim() === '' ? Number.NaN : Number(t));
const formatOpt = (n: number | undefined) => (n === undefined ? '' : formatNum(n));
const parseOpt = (t: string) => (t.trim() === '' ? undefined : Number(t));

/** A number or an expression over parameters. */
export function AmountInput(
  props: ControlProps & { value: Amount; onChange(v: Amount): void; placeholder?: string },
) {
  return <SyncedInput<Amount> {...props} format={formatAmount} parse={parseAmount} numeric />;
}

/** A required number (parameter values): empty or invalid text is NaN and fails validation. */
export function NumberInput(props: ControlProps & { value: number; onChange(v: number): void }) {
  return <SyncedInput<number> {...props} format={formatNum} parse={parseNum} numeric />;
}

/** An optional number: empty text is `undefined`. */
export function OptionalNumberInput(
  props: ControlProps & { value: number | undefined; onChange(v: number | undefined): void },
) {
  return <SyncedInput<number | undefined> {...props} format={formatOpt} parse={parseOpt} numeric />;
}

export function TextInput({
  value,
  onChange,
  list,
  placeholder,
  ...c
}: ControlProps & {
  value: string;
  onChange: (v: string) => void;
  list?: string;
  placeholder?: string;
}) {
  return (
    <input
      className={cls('input', c.invalid)}
      type="text"
      value={value}
      list={list}
      placeholder={placeholder}
      disabled={c.disabled}
      aria-label={c.label}
      aria-invalid={c.invalid || undefined}
      data-path={c.path}
      data-testid={c.testId}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

// ---- Units ---------------------------------------------------------------------------------

export interface UnitIndex {
  all: string[];
  byQuantity: Map<string, string[]>;
  quantityOf: Map<string, string>;
}

export function buildUnitIndex(units: readonly UnitInfo[]): UnitIndex {
  const byQuantity = new Map<string, string[]>();
  const quantityOf = new Map<string, string>();
  for (const u of units) {
    quantityOf.set(u.name, u.quantity);
    const list = byQuantity.get(u.quantity);
    if (list) list.push(u.name);
    else byQuantity.set(u.quantity, [u.name]);
  }
  for (const list of byQuantity.values()) list.sort((a, b) => a.localeCompare(b));
  return {
    all: units.map((u) => u.name).sort((a, b) => a.localeCompare(b)),
    byQuantity,
    quantityOf,
  };
}

export const EMPTY_UNITS: UnitIndex = buildUnitIndex([]);

/** Units of the same quantity as `current`; every unit when `current` is unknown. */
export function unitChoices(index: UnitIndex, current: string): string[] {
  const q = index.quantityOf.get(current);
  const list = (q !== undefined ? index.byQuantity.get(q) : undefined) ?? index.all;
  return current === '' || list.includes(current) ? list : [current, ...list];
}

export const UnitSelect = memo(function UnitSelect({
  value,
  units,
  onChange,
  ...c
}: ControlProps & { value: string; units: UnitIndex; onChange: (v: string) => void }) {
  const options = useMemo(() => unitChoices(units, value), [units, value]);
  return (
    <select
      className={cls('select', c.invalid)}
      value={value}
      disabled={c.disabled}
      aria-label={c.label}
      aria-invalid={c.invalid || undefined}
      data-path={c.path}
      data-testid={c.testId}
      onChange={(e) => onChange(e.target.value)}
    >
      {value === '' && <option value="" />}
      {options.map((u) => (
        <option key={u} value={u}>
          {u}
        </option>
      ))}
    </select>
  );
});

// ---- Typeahead -----------------------------------------------------------------------------

export interface Suggestion {
  label: string;
  detail?: string;
  unit?: string;
  /** A substance's CAS number, when the substance list has one. */
  cas?: string;
}

async function searchSuggestions(
  kind: 'products' | 'substances',
  text: string,
  compartment: string | undefined,
  filter: ProductFilter | undefined,
  scope: ReadonlySet<number> | undefined,
): Promise<Suggestion[]> {
  const seen = new Set<string>();
  const out: Suggestion[] = [];
  if (kind === 'products') {
    // The project's own libraries first, so a name both offer is suggested from those.
    const refs = inScopeFirst(
      await invoke('search:products', { text, limit: 30, ...filter }),
      scope,
    );
    for (const p of refs) {
      const key = `${p.product}|${p.unit}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const outside = scope !== undefined && !scope.has(p.libraryId);
      out.push({
        label: p.product,
        unit: p.unit,
        detail: `${p.unit} · ${productKindLabel(p)} · ${p.library}${outside ? ` · ${OUTSIDE_SCOPE}` : ''}`,
      });
    }
    return out;
  }
  const rows = await invoke('search:substances', {
    text,
    ...(compartment !== undefined && { compartment }),
    limit: 30,
  });
  for (const s of rows) {
    const key = `${s.name}|${s.unit}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label: s.name, unit: s.unit, detail: s.unit, ...(s.cas && { cas: s.cas }) });
  }
  return out;
}

/** A text field that suggests products/stages or substances from the database as you type. */
export function Typeahead({
  value,
  kind,
  compartment,
  productFilter,
  extra,
  onText,
  onPick,
  ...c
}: ControlProps & {
  value: string;
  /** What to search the database for; `none` suggests only `extra`. */
  kind: 'products' | 'substances' | 'none';
  compartment?: string;
  /** For `kind: 'products'`: which kinds of names to suggest (all when left out). */
  productFilter?: ProductFilter;
  /** Names to suggest before the found ones: all of them on a click, then those with the text typed. */
  extra?: readonly Suggestion[];
  onText: (v: string) => void;
  onPick: (s: Suggestion) => void;
}) {
  const filterKey = productFilter ? JSON.stringify(productFilter) : '';
  const scope = useLinkScope();
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(-1);
  const typed = value.trim().toLowerCase();
  /** Opened by a click, with nothing typed since. */
  const [fresh, setFresh] = useState(false);
  const first = (extra ?? []).filter((s) => fresh || s.label.toLowerCase().includes(typed));
  const items = [...first, ...(typed === '' || fresh ? [] : found)];
  /** How many `extra` names are shown: new search results leave a choice among them as it is. */
  const firstCount = useRef(0);
  useEffect(() => {
    firstCount.current = first.length;
  });
  const seq = useRef(0);
  const listId = useId();

  useEffect(() => {
    if (!open || fresh || kind === 'none') return;
    const text = value.trim();
    const n = ++seq.current;
    if (text === '') return;
    const timer = setTimeout(() => {
      searchSuggestions(kind, text, compartment, productFilter, scope)
        .then((r) => {
          if (seq.current !== n) return;
          setFound(r);
          setActive((a) => (a < firstCount.current ? a : -1));
        })
        .catch(() => {
          if (seq.current === n) setFound([]);
        });
    }, 150);
    return () => clearTimeout(timer);
    // `filterKey` stands for `productFilter`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, fresh, value, kind, compartment, filterKey, scope]);

  const pick = (s: Suggestion) => {
    setOpen(false);
    onPick(s);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(items.length - 1, a + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === 'Enter' && open && active >= 0 && items[active]) {
      e.preventDefault();
      pick(items[active]);
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };
  const shown = open && items.length > 0;
  return (
    <div className="pe-typeahead">
      <input
        className={cls('input', c.invalid)}
        type="text"
        role="combobox"
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={shown && active >= 0 ? `${listId}-${active}` : undefined}
        aria-label={c.label}
        aria-invalid={c.invalid || undefined}
        autoComplete="off"
        spellCheck={false}
        value={value}
        disabled={c.disabled}
        data-path={c.path}
        data-testid={c.testId}
        onChange={(e) => {
          onText(e.target.value);
          setFresh(false);
          setActive(-1);
          setOpen(true);
        }}
        onKeyDown={onKey}
        onClick={() => {
          if (!extra || open) return;
          setFresh(true);
          setActive(-1);
          setOpen(true);
        }}
        onBlur={() => setOpen(false)}
      />
      {shown && (
        <ul
          className="pe-suggestions"
          id={listId}
          role="listbox"
          aria-label={`${c.label} suggestions`}
        >
          {items.map((s, i) => (
            <li
              key={`${s.label}|${s.unit ?? ''}`}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'pe-suggestion pe-suggestion-active' : 'pe-suggestion'}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(s);
              }}
            >
              <span>{s.label}</span>
              {s.detail && <span className="muted">{s.detail}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---- Uncertainty ---------------------------------------------------------------------------

const DISTRIBUTIONS: readonly { value: Distribution; label: string }[] = [
  { value: 'undefined', label: 'Undefined' },
  { value: 'lognormal', label: 'Lognormal' },
  { value: 'normal', label: 'Normal' },
  { value: 'triangle', label: 'Triangle' },
  { value: 'uniform', label: 'Uniform' },
];

/** The distribution and only the fields that distribution uses. */
export function UncertaintyEditor({
  value,
  path,
  errors,
  disabled,
  onChange,
}: {
  value: Uncertainty | undefined;
  path: string;
  errors: Readonly<Record<string, string>> | undefined;
  disabled?: boolean;
  onChange: (u: Uncertainty | undefined) => void;
}) {
  const dist = value?.distribution ?? 'undefined';
  const set = (patch: Partial<Uncertainty>) =>
    onChange({ ...(value ?? { distribution: 'undefined' }), ...patch });
  const changeDistribution = (d: Distribution) => {
    if (d === 'undefined') return onChange(undefined);
    if (d === 'lognormal') return onChange({ distribution: d, sd2: value?.sd2 ?? 1.5 });
    if (d === 'normal') return onChange({ distribution: d, sd2: value?.sd2 ?? 0 });
    onChange({
      distribution: d,
      ...(value?.min !== undefined && { min: value.min }),
      ...(value?.max !== undefined && { max: value.max }),
    });
  };
  const err = (f: string) => errors?.[`uncertainty.${f}`];
  const at = `${path}.uncertainty`;
  return (
    <div className="pe-unc-fields">
      <Cell>
        <select
          className="select"
          value={dist}
          disabled={disabled}
          aria-label="Distribution"
          data-path={`${at}.distribution`}
          onChange={(e) => changeDistribution(e.target.value as Distribution)}
        >
          {DISTRIBUTIONS.map((d) => (
            <option key={d.value} value={d.value}>
              {d.label}
            </option>
          ))}
        </select>
      </Cell>
      {(dist === 'lognormal' || dist === 'normal') && (
        <Cell error={err('sd2')}>
          <OptionalNumberInput
            value={value?.sd2}
            path={`${at}.sd2`}
            label={dist === 'lognormal' ? 'SD²' : '2·SD'}
            disabled={disabled}
            invalid={!!err('sd2')}
            onChange={(v) => set({ sd2: v })}
          />
          <span className="field-label">{dist === 'lognormal' ? 'SD²' : '2·SD'}</span>
        </Cell>
      )}
      {(dist === 'triangle' || dist === 'uniform') && (
        <>
          <Cell error={err('min')}>
            <OptionalNumberInput
              value={value?.min}
              path={`${at}.min`}
              label="Minimum"
              disabled={disabled}
              invalid={!!err('min')}
              onChange={(v) => set({ min: v })}
            />
            <span className="field-label">Min</span>
          </Cell>
          <Cell error={err('max')}>
            <OptionalNumberInput
              value={value?.max}
              path={`${at}.max`}
              label="Maximum"
              disabled={disabled}
              invalid={!!err('max')}
              onChange={(v) => set({ max: v })}
            />
            <span className="field-label">Max</span>
          </Cell>
        </>
      )}
    </div>
  );
}

// ---- Row actions ---------------------------------------------------------------------------

export function RowActions({
  disabled,
  label,
  onRemove,
  onUp,
  onDown,
}: {
  disabled?: boolean;
  label: string;
  onRemove: () => void;
  onUp?: () => void;
  onDown?: () => void;
}) {
  return (
    <div className="pe-actions">
      {onUp && (
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          disabled={disabled}
          aria-label={`Move ${label} up`}
          title="Move up"
          onClick={onUp}
        >
          ↑
        </button>
      )}
      {onDown && (
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          disabled={disabled}
          aria-label={`Move ${label} down`}
          title="Move down"
          onClick={onDown}
        >
          ↓
        </button>
      )}
      <button
        type="button"
        className="btn btn-ghost btn-icon"
        disabled={disabled}
        aria-label={`Remove ${label}`}
        title="Remove"
        data-testid={TEST_IDS.removeRow}
        onClick={onRemove}
      >
        ×
      </button>
    </div>
  );
}

/** A collapsible block with a header, a count and its add button(s). */
export function Section({
  id,
  title,
  count,
  open,
  onToggle,
  actions,
  headerExtra,
  children,
}: {
  id: string;
  title: string;
  count?: number;
  open: boolean;
  onToggle: () => void;
  actions?: ReactNode;
  headerExtra?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="pe-section" data-testid={TEST_IDS.section(id)} aria-label={title}>
      <header className="pe-section-head">
        <button type="button" className="pe-collapse" aria-expanded={open} onClick={onToggle}>
          <span aria-hidden="true">{open ? '▾' : '▸'}</span> {title}
        </button>
        {count !== undefined && <span className="badge">{count}</span>}
        {headerExtra}
        <span className="toolbar-spacer" />
        {actions}
      </header>
      {open && <div className="pe-section-body">{children}</div>}
    </section>
  );
}

export function AddButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="btn btn-small"
      data-testid={TEST_IDS.addRow}
      disabled={disabled}
      onClick={onClick}
    >
      + {label}
    </button>
  );
}
