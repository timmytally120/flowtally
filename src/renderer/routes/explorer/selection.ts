/**
 * The Explorer's multi-selection of processes and product stages, shared by the tree
 * and the search results. Pure: keys are node ids (`p:<id>`, `s:<id>`); "visible" lists are the
 * selectable rows on screen, in screen order.
 *
 * - A plain click opens an item and makes it the only one selected (`selectOnly`).
 * - Ctrl/⌘+click (or Ctrl/⌘+Space) adds or removes one item (`toggleKey`).
 * - Shift+click adds every visible item from the last clicked one to this one (`selectRange`).
 * - Ctrl/⌘+A adds every visible item (`selectAll`).
 * - While nothing has been picked, the open item counts as selected (`effectiveKeys`), so
 *   "open A, Ctrl+click B" selects both.
 * - The selection carries across searches and library filters; Clear
 *   selection empties it.
 */

import type { SelectMode } from '../../components/tree/tree-logic';

export interface Selection {
  /** Picked keys, in the order they were picked (the order of a Compare setup's lines). */
  keys: readonly string[];
  /** Where the next Shift+click range starts. */
  anchor?: string;
}

export const EMPTY_SELECTION: Selection = { keys: [] };

const ITEM_KEY = /^([ps]):(\d+)$/;

/** Whether the node id names a process or product stage (the only selectable rows). */
export function isItemKey(key: string): boolean {
  return ITEM_KEY.test(key);
}

/** The item a selectable key names. */
export function itemOfKey(key: string): { kind: 'process' | 'stage'; id: number } | undefined {
  const m = ITEM_KEY.exec(key);
  return m ? { kind: m[1] === 'p' ? 'process' : 'stage', id: Number(m[2]) } : undefined;
}

/** The selected keys: the picked ones, or else the open item (when it is one). */
export function effectiveKeys(sel: Selection, openKey: string | undefined): readonly string[] {
  if (sel.keys.length > 0) return sel.keys;
  return openKey !== undefined && isItemKey(openKey) ? [openKey] : [];
}

export function selectOnly(key: string): Selection {
  return isItemKey(key) ? { keys: [key], anchor: key } : EMPTY_SELECTION;
}

export function toggleKey(sel: Selection, key: string, openKey: string | undefined): Selection {
  if (!isItemKey(key)) return sel;
  const base = effectiveKeys(sel, openKey);
  const keys = base.includes(key) ? base.filter((k) => k !== key) : [...base, key];
  return { keys, anchor: key };
}

/** `base`, then the keys of `add` not in it yet, in order. */
const union = (base: readonly string[], add: readonly string[]) => {
  const out = [...base];
  const seen = new Set(base);
  for (const k of add) {
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  return out;
};

/**
 * Adds the visible items from the anchor (the last clicked item, else the open one) to `key`.
 * Without an anchor on screen it adds `key` alone. The anchor stays, so a second Shift+click
 * extends from the same place.
 */
export function selectRange(
  sel: Selection,
  key: string,
  visible: readonly string[],
  openKey: string | undefined,
): Selection {
  if (!isItemKey(key)) return sel;
  const base = effectiveKeys(sel, openKey);
  const anchor = sel.anchor ?? (openKey !== undefined && isItemKey(openKey) ? openKey : undefined);
  const from = anchor === undefined ? -1 : visible.indexOf(anchor);
  const to = visible.indexOf(key);
  if (from < 0 || to < 0) return { keys: union(base, [key]), anchor: key };
  const range = visible.slice(Math.min(from, to), Math.max(from, to) + 1);
  // From the anchor towards the clicked item, so the lines follow the direction of the click.
  const ordered = from <= to ? range : [...range].reverse();
  return { keys: union(base, ordered), ...(anchor !== undefined && { anchor }) };
}

export function selectAll(
  sel: Selection,
  visible: readonly string[],
  openKey: string | undefined,
): Selection {
  return {
    keys: union(effectiveKeys(sel, openKey), visible.filter(isItemKey)),
    ...(sel.anchor !== undefined && { anchor: sel.anchor }),
  };
}

/** Applies a select action to the selection. */
export function applySelect(
  sel: Selection,
  mode: SelectMode,
  key: string,
  visible: readonly string[],
  openKey: string | undefined,
): Selection {
  switch (mode) {
    case 'toggle':
      return toggleKey(sel, key, openKey);
    case 'range':
      return selectRange(sel, key, visible, openKey);
    case 'all':
      return selectAll(sel, visible, openKey);
  }
}
