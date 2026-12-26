export interface Toast {
  readonly id: number;
  readonly kind: 'error' | 'info';
  readonly message: string;
}

/** Most messages kept; the oldest goes first. */
export const MAX_TOASTS = 5;

/** Most messages shown at once: two fit side by side in the top bar. The rest wait. */
export const VISIBLE_TOASTS = 2;

/**
 * The list with `t` added, newest first. It replaces a message of the same kind and text, so a
 * repeated "Saved" shows once and its time starts again. Other messages are never replaced: one of
 * them can be the notice that unsaved edits were dropped.
 */
export function addToast(list: readonly Toast[], t: Toast): Toast[] {
  const others = list.filter((o) => o.kind !== t.kind || o.message !== t.message);
  return [t, ...others].slice(0, MAX_TOASTS);
}
