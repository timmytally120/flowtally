/** Pure flattening and keyboard logic of the tree view (no DOM, tested under Node). */

export interface TreeNodeBase {
  /** Unique across the whole tree. */
  id: string;
  label: string;
  hasChildren: boolean;
}

export type ChildState<N> =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | {
      status: 'ready';
      nodes: N[];
      /** Cursor for the next page; absent when everything is loaded. */
      next?: number;
    };

export type RowKind = 'node' | 'more' | 'loading' | 'error' | 'empty';

export interface FlatRow<N> {
  key: string;
  kind: RowKind;
  /** 1-based, as `aria-level`. */
  level: number;
  parentKey: string | null;
  label: string;
  node?: N;
  expandable: boolean;
  expanded: boolean;
}

export const moreKey = (parentId: string) => `${parentId}::more`;
export const stripMoreKey = (key: string) => key.slice(0, -'::more'.length);

export function flattenTree<N extends TreeNodeBase>(
  roots: readonly N[],
  expanded: ReadonlySet<string>,
  children: ReadonlyMap<string, ChildState<N>>,
): FlatRow<N>[] {
  const rows: FlatRow<N>[] = [];
  const walk = (nodes: readonly N[], level: number, parentKey: string | null) => {
    for (const node of nodes) {
      const isOpen = node.hasChildren && expanded.has(node.id);
      rows.push({
        key: node.id,
        kind: 'node',
        level,
        parentKey,
        label: node.label,
        node,
        expandable: node.hasChildren,
        expanded: isOpen,
      });
      if (!isOpen) continue;
      const state = children.get(node.id);
      const sub = (kind: RowKind, label: string, key: string) =>
        rows.push({
          key,
          kind,
          level: level + 1,
          parentKey: node.id,
          label,
          expandable: false,
          expanded: false,
        });
      if (!state || state.status === 'loading') sub('loading', 'Loading…', `${node.id}::loading`);
      else if (state.status === 'error') sub('error', state.message, `${node.id}::error`);
      else {
        if (state.nodes.length === 0) sub('empty', 'Nothing here', `${node.id}::empty`);
        walk(state.nodes, level + 1, node.id);
        if (state.next !== undefined) sub('more', 'Show more', moreKey(node.id));
      }
    }
  };
  walk(roots, 1, null);
  return rows;
}

export type KeyResult =
  | { type: 'none' }
  | { type: 'focus'; key: string }
  | { type: 'expand'; key: string }
  | { type: 'collapse'; key: string }
  | { type: 'activate'; key: string };

const isFocusable = (r: FlatRow<unknown>) => r.kind === 'node' || r.kind === 'more';

/** What a key press on the row `currentKey` does. Printable characters jump to the next label starting with them. */
export function treeKeyAction<N>(
  rows: readonly FlatRow<N>[],
  currentKey: string,
  key: string,
): KeyResult {
  const list = rows.filter(isFocusable);
  const at = list.findIndex((r) => r.key === currentKey);
  if (at < 0) return { type: 'none' };
  const cur = list[at]!;
  const focus = (r: FlatRow<N> | undefined): KeyResult =>
    r ? { type: 'focus', key: r.key } : { type: 'none' };
  switch (key) {
    case 'ArrowDown':
      return focus(list[Math.min(at + 1, list.length - 1)]);
    case 'ArrowUp':
      return focus(list[Math.max(at - 1, 0)]);
    case 'Home':
      return focus(list[0]);
    case 'End':
      return focus(list[list.length - 1]);
    case 'ArrowRight':
      if (cur.kind === 'node' && cur.expandable) {
        if (!cur.expanded) return { type: 'expand', key: cur.key };
        return focus(list.find((r) => r.parentKey === cur.key));
      }
      return { type: 'none' };
    case 'ArrowLeft':
      if (cur.kind === 'node' && cur.expandable && cur.expanded) {
        return { type: 'collapse', key: cur.key };
      }
      return focus(list.find((r) => r.key === cur.parentKey));
    case 'Enter':
    case ' ':
      return { type: 'activate', key: cur.key };
    default: {
      if (key.length !== 1) return { type: 'none' };
      const ch = key.toLowerCase();
      for (let i = 1; i <= list.length; i++) {
        const r = list[(at + i) % list.length]!;
        if (r.kind === 'node' && r.label.toLowerCase().startsWith(ch)) return focus(r);
      }
      return { type: 'none' };
    }
  }
}

/** How a click or key press changes a multi-selection. */
export type SelectMode = 'toggle' | 'range' | 'all';

interface Modifiers {
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** The selection mode of a click: Ctrl/⌘ toggles, Shift extends, otherwise none (it opens). */
export function clickMode(e: Modifiers): 'toggle' | 'range' | undefined {
  if (e.altKey) return undefined;
  if (e.ctrlKey || e.metaKey) return 'toggle';
  if (e.shiftKey) return 'range';
  return undefined;
}

/** The selection mode of a key press: Ctrl/⌘+Space toggles the focused row, Ctrl/⌘+A all. */
export function keyMode(e: Modifiers & { key: string }): 'toggle' | 'all' | undefined {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return undefined;
  if (e.key === ' ') return 'toggle';
  if (e.key === 'a' || e.key === 'A') return 'all';
  return undefined;
}

/** Arrow-key movement in a plain list of `count` items; returns the new index, or `undefined` if the key is not handled. */
export function listKeyIndex(count: number, current: number, key: string): number | undefined {
  if (count <= 0) return undefined;
  switch (key) {
    case 'ArrowDown':
      return Math.min(current + 1, count - 1);
    case 'ArrowUp':
      return Math.max(current - 1, 0);
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return undefined;
  }
}
