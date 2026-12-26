import type { TreeNodeDto } from '../../../../shared/dto';

export interface FlatRow {
  /** Path of child indices from the root, e.g. `0.2.1`; unique and stable. */
  key: string;
  node: TreeNodeDto;
  depth: number;
  parentKey: string | undefined;
  expandable: boolean;
  expanded: boolean;
}

/** The visible rows of the tree, in display order, given the set of collapsed keys. */
export function flattenTree(root: TreeNodeDto, collapsed: ReadonlySet<string>): FlatRow[] {
  const rows: FlatRow[] = [];
  const visit = (node: TreeNodeDto, key: string, depth: number, parentKey: string | undefined) => {
    const expandable = node.children.length > 0;
    const expanded = expandable && !collapsed.has(key);
    rows.push({ key, node, depth, parentKey, expandable, expanded });
    if (expanded) node.children.forEach((c, i) => visit(c, `${key}.${i}`, depth + 1, key));
  };
  visit(root, '0', 0, undefined);
  return rows;
}

/** A process's tooltip: its product, and its own name where that differs. */
export function nodeTitle(n: Pick<TreeNodeDto, 'product' | 'processName'>): string {
  return n.processName === '' || n.processName === n.product
    ? n.product
    : `${n.product}\nProcess: ${n.processName}`;
}

export type TreeKey = 'ArrowDown' | 'ArrowUp' | 'ArrowRight' | 'ArrowLeft' | 'Home' | 'End';

export interface TreeKeyResult {
  /** Key of the row to focus. */
  focus: string;
  /** Toggle the expansion state of this key (to the given state). */
  setExpanded?: { key: string; expanded: boolean };
}

/** What a navigation key does on the row at `index` of `rows` (the usual tree-view pattern). */
export function treeKeyAction(
  rows: readonly FlatRow[],
  index: number,
  key: TreeKey,
): TreeKeyResult | undefined {
  const row = rows[index];
  if (!row) return undefined;
  switch (key) {
    case 'ArrowDown':
      return rows[index + 1] ? { focus: (rows[index + 1] as FlatRow).key } : undefined;
    case 'ArrowUp':
      return rows[index - 1] ? { focus: (rows[index - 1] as FlatRow).key } : undefined;
    case 'Home':
      return { focus: (rows[0] as FlatRow).key };
    case 'End':
      return { focus: (rows[rows.length - 1] as FlatRow).key };
    case 'ArrowRight':
      if (row.expandable && !row.expanded) {
        return { focus: row.key, setExpanded: { key: row.key, expanded: true } };
      }
      return row.expanded ? { focus: (rows[index + 1] as FlatRow).key } : undefined;
    case 'ArrowLeft':
      if (row.expanded) return { focus: row.key, setExpanded: { key: row.key, expanded: false } };
      return row.parentKey !== undefined ? { focus: row.parentKey } : undefined;
  }
}
