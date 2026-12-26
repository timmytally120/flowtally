import { useEffect, useId, useRef, useState } from 'react';
import type { Amount } from '../../../core/model';
import type { ProductFilter, ProductRef, UnitInfo } from '../../../shared/dto';
import { invoke } from '../../lib/ipc';
import { inScopeFirst, OUTSIDE_SCOPE, useLinkScope } from '../../lib/link-scope';
import { productKindLabel } from '../../lib/products';
import { formatAmount, parseAmount } from '../../lib/format';

/** A number-or-expression field that keeps what was typed (e.g. "1." or "2 *") while editing. */
export function AmountInput({
  value,
  onChange,
  invalid,
  field,
  testId,
  label,
  disabled,
}: {
  value: Amount;
  onChange: (next: Amount) => void;
  invalid?: boolean;
  field: string;
  testId?: string;
  label: string;
  disabled?: boolean;
}) {
  const [text, setText] = useState(formatAmount(value));
  const [seen, setSeen] = useState(value);
  if (!Object.is(seen, value)) {
    // Take outside changes (undo, revert, reload) but keep the user's own partial text.
    setSeen(value);
    if (!Object.is(parseAmount(text), value)) setText(formatAmount(value));
  }
  return (
    <input
      className={`input input-number${invalid ? ' input-invalid' : ''}`}
      value={text}
      aria-label={label}
      aria-invalid={invalid || undefined}
      data-field={field}
      data-testid={testId}
      disabled={disabled}
      inputMode="decimal"
      spellCheck={false}
      onChange={(e) => {
        setText(e.target.value);
        onChange(parseAmount(e.target.value));
      }}
    />
  );
}

/** Units of the same quantity as `value` (or, with `all`, every unit grouped by quantity). */
export function UnitSelect({
  value,
  units,
  onChange,
  invalid,
  field,
  testId,
  label,
  disabled,
  percent,
  all,
}: {
  value: string;
  units: readonly UnitInfo[];
  onChange: (next: string) => void;
  invalid?: boolean;
  field: string;
  testId?: string;
  label: string;
  disabled?: boolean;
  percent?: boolean;
  all?: boolean;
}) {
  const common = {
    className: `select${invalid ? ' input-invalid' : ''}`,
    'aria-label': label,
    'data-field': field,
    'data-testid': testId,
    disabled,
  };
  if (percent) {
    return (
      <select {...common} value="%" onChange={() => undefined} disabled>
        <option value="%">%</option>
      </select>
    );
  }
  const quantity = units.find((u) => u.name === value)?.quantity;
  const list = all || quantity === undefined ? units : units.filter((u) => u.quantity === quantity);
  const known = list.some((u) => u.name === value);
  const body = (items: readonly UnitInfo[]) =>
    items.map((u) => (
      <option key={u.name} value={u.name}>
        {u.name}
      </option>
    ));
  const quantities = all ? [...new Set(units.map((u) => u.quantity))] : [];
  return (
    <select {...common} value={value} onChange={(e) => onChange(e.target.value)}>
      {!known && <option value={value}>{value === '' ? 'Choose…' : value}</option>}
      {all
        ? quantities.map((q) => (
            <optgroup key={q} label={q}>
              {body(units.filter((u) => u.quantity === q))}
            </optgroup>
          ))
        : body(list)}
    </select>
  );
}

/**
 * A name field that suggests processes, waste scenarios and product stages while typing (any text
 * is allowed); `filter` narrows the suggestions to what the line can name.
 */
export function ProductPicker({
  value,
  onChange,
  onPick,
  filter,
  invalid,
  field,
  testId,
  label,
  placeholder,
  disabled,
}: {
  value: string;
  onChange: (next: string) => void;
  onPick: (ref: ProductRef) => void;
  filter?: ProductFilter;
  invalid?: boolean;
  field: string;
  testId?: string;
  label: string;
  placeholder?: string;
  disabled?: boolean;
}) {
  const listId = useId();
  const [hits, setHits] = useState<ProductRef[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const scope = useLinkScope();

  useEffect(() => () => clearTimeout(timer.current), []);

  const search = (text: string) => {
    clearTimeout(timer.current);
    const mine = ++seq.current;
    if (text.trim().length < 2) {
      setHits([]);
      return;
    }
    timer.current = setTimeout(() => {
      invoke('search:products', { text: text.trim(), limit: 12, ...filter })
        .then((r) => {
          if (mine !== seq.current) return;
          // The project's own libraries first.
          setHits(inScopeFirst(r, scope));
          setActive(0);
        })
        .catch(() => {
          if (mine === seq.current) setHits([]);
        });
    }, 150);
  };
  const pick = (ref: ProductRef) => {
    seq.current++;
    onPick(ref);
    setOpen(false);
    setHits([]);
  };

  return (
    <div className="st-picker">
      <input
        className={`input${invalid ? ' input-invalid' : ''}`}
        value={value}
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-autocomplete="list"
        aria-expanded={open && hits.length > 0}
        aria-controls={listId}
        role="combobox"
        data-field={field}
        data-testid={testId}
        placeholder={placeholder}
        disabled={disabled}
        spellCheck={false}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          search(e.target.value);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (!open || hits.length === 0) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, hits.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            const h = hits[active];
            if (h) pick(h);
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {open && hits.length > 0 && (
        <ul className="st-suggest" id={listId} role="listbox">
          {hits.map((h, i) => (
            <li
              key={`${h.source}-${h.id}-${h.product}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'st-suggest-active' : undefined}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(h);
              }}
            >
              <span>{h.product}</span>
              <span className="muted">
                {h.unit} · {productKindLabel(h)} · {h.library}
                {scope !== undefined && !scope.has(h.libraryId) && ` · ${OUTSIDE_SCOPE}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
