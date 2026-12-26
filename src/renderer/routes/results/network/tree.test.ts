import { describe, expect, it } from 'vitest';
import type { TreeNodeDto } from '../../../../shared/dto';
import { flattenTree, treeKeyAction } from './tree';

const leaf = (name: string): TreeNodeDto => ({
  activity: 0,
  product: name,
  label: name,
  processName: name,
  library: 'L',
  unit: 'kg',
  amount: 1,
  value: 1,
  share: 0.1,
  children: [],
});
const root: TreeNodeDto = {
  ...leaf('root'),
  children: [{ ...leaf('a'), children: [leaf('a1'), leaf('a2')] }, leaf('b')],
};

describe('flattenTree', () => {
  it('lists all rows when expanded', () => {
    const rows = flattenTree(root, new Set());
    expect(rows.map((r) => r.node.product)).toEqual(['root', 'a', 'a1', 'a2', 'b']);
    expect(rows.map((r) => r.depth)).toEqual([0, 1, 2, 2, 1]);
    expect(rows.map((r) => r.key)).toEqual(['0', '0.0', '0.0.0', '0.0.1', '0.1']);
  });
  it('hides the children of collapsed rows', () => {
    const rows = flattenTree(root, new Set(['0.0']));
    expect(rows.map((r) => r.node.product)).toEqual(['root', 'a', 'b']);
    expect(rows[1]?.expanded).toBe(false);
    expect(rows[1]?.expandable).toBe(true);
  });
});

describe('treeKeyAction', () => {
  const rows = flattenTree(root, new Set(['0.0']));
  it('moves with arrows, Home and End', () => {
    expect(treeKeyAction(rows, 0, 'ArrowDown')?.focus).toBe('0.0');
    expect(treeKeyAction(rows, 0, 'ArrowUp')).toBeUndefined();
    expect(treeKeyAction(rows, 1, 'Home')?.focus).toBe('0');
    expect(treeKeyAction(rows, 0, 'End')?.focus).toBe('0.1');
  });
  it('expands, descends, collapses and goes to the parent', () => {
    expect(treeKeyAction(rows, 1, 'ArrowRight')).toEqual({
      focus: '0.0',
      setExpanded: { key: '0.0', expanded: true },
    });
    expect(treeKeyAction(rows, 0, 'ArrowRight')?.focus).toBe('0.0');
    expect(treeKeyAction(rows, 0, 'ArrowLeft')?.setExpanded).toEqual({ key: '0', expanded: false });
    expect(treeKeyAction(rows, 1, 'ArrowLeft')?.focus).toBe('0');
    expect(treeKeyAction(rows, 2, 'ArrowRight')).toBeUndefined();
  });
});
