import { groupOf, moveWithin, patchRow, removeAt } from './sections';
import type { ArrayKey, RowCtx } from './rows';

type Update = (key: ArrayKey, fn: (list: readonly object[]) => object[], coalesce?: string) => void;

/** Row callbacks built on one `update` primitive; the result is stable if `update` is. */
export function makeRowCtx(update: Update): RowCtx {
  return {
    change: (key, index, patch, field) =>
      update(
        key,
        (list) => list.map((r, i) => (i === index ? patchRow(r, patch) : r)),
        `${key}.${index}.${field}`,
      ),
    remove: (key, index) => update(key, (list) => removeAt(list, index)),
    move: (key, index, dir) =>
      update(key, (list) => {
        const row = list[index];
        if (!row) return list.slice();
        const group = groupOf(row);
        return moveWithin(list, index, dir, (r) => groupOf(r) === group);
      }),
  };
}

/** The field a freshly added row gets focus in. */
export const FIRST_FIELD: Readonly<Record<ArrayKey, string>> = {
  products: 'name',
  technosphere: 'name',
  elementary: 'substance',
  wasteFractions: 'destination',
  parameters: 'name',
  externalDocuments: 'name',
  literatureReferences: 'name',
};

/** Focuses the control with this `data-path` once the next render has put it in the page. */
export function focusPath(path: string): void {
  setTimeout(() => {
    document.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.focus();
  }, 0);
}

/** Focuses the first control (in page order) whose path has an error. */
export function focusFirstError(paths: readonly string[]): void {
  const wanted = new Set(paths);
  setTimeout(() => {
    for (const el of document.querySelectorAll<HTMLElement>('[data-path]')) {
      if (wanted.has(el.dataset.path ?? '')) {
        el.focus();
        el.scrollIntoView?.({ block: 'center' });
        return;
      }
    }
  }, 0);
}
