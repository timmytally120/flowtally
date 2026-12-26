import type { ReactNode } from 'react';
import type { LibraryKind } from '../../shared/dto';
import { TEST_IDS } from '../../shared/testids';
import { moveItem } from '../routes/calculate/setup-helpers';

/** A library in a link-preference list. */
export interface OrderedLibrary {
  name: string;
  /** Shown as a badge when known. */
  kind?: LibraryKind;
}

/**
 * An ordered library list (earlier wins when several supply the same product): move up/down,
 * remove, add, and reset to the default. Used by a project's Libraries page and the
 * calculation setup's one-off override.
 */
export function LibraryOrder(props: {
  libs: readonly OrderedLibrary[];
  /** Libraries that can be added (those already listed are left out here). */
  available: readonly OrderedLibrary[];
  /** True when the list differs from the default, so Reset to default is enabled. */
  isCustom: boolean;
  /** A fixed first row (e.g. the project itself), not movable or removable. */
  first?: ReactNode;
  disabled?: boolean;
  onChange(libs: OrderedLibrary[]): void;
  onReset(): void;
}) {
  const { libs, disabled = false } = props;
  const listed = new Set(libs.map((l) => l.name));
  const addable = props.available.filter((l) => !listed.has(l.name));
  return (
    <div className="lib-order" data-testid={TEST_IDS.libraryOrder}>
      <ol className="lib-order-list">
        {props.first !== undefined && <li className="lib-order-item">{props.first}</li>}
        {libs.map((l, i) => (
          <li key={l.name} className="lib-order-item">
            <span className="lib-order-name">
              {l.name}
              {l.kind && <span className="badge lib-order-kind">{l.kind}</span>}
            </span>
            <button
              type="button"
              className="btn btn-small btn-icon"
              aria-label={`Move ${l.name} up`}
              disabled={disabled || i === 0}
              onClick={() => props.onChange(moveItem(libs, i, i - 1))}
            >
              ↑
            </button>
            <button
              type="button"
              className="btn btn-small btn-icon"
              aria-label={`Move ${l.name} down`}
              disabled={disabled || i === libs.length - 1}
              onClick={() => props.onChange(moveItem(libs, i, i + 1))}
            >
              ↓
            </button>
            <button
              type="button"
              className="btn btn-small"
              aria-label={`Remove ${l.name}`}
              disabled={disabled}
              onClick={() => props.onChange(libs.filter((_, j) => j !== i))}
            >
              Remove
            </button>
          </li>
        ))}
        {libs.length === 0 && props.first === undefined && <li className="muted">No libraries.</li>}
      </ol>
      <div className="toolbar">
        <select
          className="select"
          aria-label="Add library"
          value=""
          disabled={disabled || addable.length === 0}
          onChange={(e) => {
            const pick = addable.find((l) => l.name === e.target.value);
            if (pick) props.onChange([...libs, pick]);
          }}
        >
          <option value="">Add library…</option>
          {addable.map((l) => (
            <option key={l.name} value={l.name}>
              {l.kind ? `${l.name} (${l.kind})` : l.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-small"
          disabled={disabled || !props.isCustom}
          onClick={() => props.onReset()}
        >
          Reset to default
        </button>
      </div>
    </div>
  );
}
