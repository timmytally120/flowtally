import { useEffect, useState } from 'react';
import type { FieldError } from './validate';

export type RowErrors = Readonly<Record<string, string>>;

/**
 * Groups errors by row (`technosphere.3`, `wasteOutput`, `name`) with the field path inside it as
 * key (`amount`, `uncertainty.sd2`; empty for the row itself). Row objects whose content did not
 * change are reused from `prev`, so memoised rows don't re-render.
 */
export function groupErrors(
  errors: readonly FieldError[],
  prev?: ReadonlyMap<string, RowErrors>,
): Map<string, RowErrors> {
  const draft = new Map<string, Record<string, string>>();
  for (const e of errors) {
    const parts = e.path.split('.');
    const n = parts.length > 1 && /^\d+$/.test(parts[1]!) ? 2 : 1;
    const row = parts.slice(0, n).join('.');
    const field = parts.slice(n).join('.');
    let bucket = draft.get(row);
    if (!bucket) draft.set(row, (bucket = {}));
    bucket[field] ??= e.message;
  }
  const out = new Map<string, RowErrors>();
  let unchanged = prev !== undefined && prev.size === draft.size;
  for (const [row, bucket] of draft) {
    const old = prev?.get(row);
    const same =
      old !== undefined &&
      Object.keys(bucket).length === Object.keys(old).length &&
      Object.entries(bucket).every(([k, v]) => old[k] === v);
    out.set(row, same ? old : bucket);
    if (!same) unchanged = false;
  }
  return unchanged && prev ? (prev as Map<string, RowErrors>) : out;
}

/** Grouped errors whose identity only changes when some row's errors do. */
export function useGroupedErrors(errors: readonly FieldError[]): Map<string, RowErrors> {
  const [grouped, setGrouped] = useState(() => groupErrors(errors));
  useEffect(() => {
    setGrouped((prev) => groupErrors(errors, prev));
  }, [errors]);
  return grouped;
}

/** The section block that holds the control at a validation path (to open it when collapsed). */
export function sectionIdOfPath(
  process: {
    technosphere: readonly { section: string }[];
    elementary: readonly { section: string }[];
    wasteFractions: readonly { section: string }[];
  },
  path: string,
): string | undefined {
  const [head, index] = path.split('.');
  const i = Number(index);
  switch (head) {
    case 'technosphere':
      return process.technosphere[i]?.section;
    case 'elementary':
      return process.elementary[i]?.section;
    case 'wasteFractions':
      if (index === 'sum') return 'remainingWaste';
      return process.wasteFractions[i]?.section;
    case 'products':
    case 'wasteOutput':
    case 'parameters':
    case 'externalDocuments':
    case 'literatureReferences':
      return head;
    default:
      return undefined;
  }
}

const SUM_PARTS: Readonly<Record<string, RegExp>> = {
  'products.sum': /^products\.\d+\.allocation$/,
  'wasteFractions.sum': /^wasteFractions\.\d+\.percentage$/,
};

/**
 * Whether the error at `path` belongs to a control the user has edited or left (`touched` holds
 * `data-path`s): the same path, a field inside the row (`technosphere.3` ← `technosphere.3.amount`)
 * or the control holding a deeper path. A section's total counts as touched once one of the amounts
 * it adds up is.
 */
export function isTouched(touched: ReadonlySet<string>, path: string): boolean {
  if (touched.has(path)) return true;
  const part = SUM_PARTS[path];
  if (part) return [...touched].some((t) => part.test(t));
  for (const t of touched) {
    if (t.startsWith(`${path}.`) || path.startsWith(`${t}.`)) return true;
  }
  return false;
}
