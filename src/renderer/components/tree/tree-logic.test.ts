import { describe, expect, it } from 'vitest';
import {
  clickMode,
  flattenTree,
  keyMode,
  listKeyIndex,
  treeKeyAction,
  type ChildState,
  type TreeNodeBase,
} from './tree-logic';

const n = (id: string, hasChildren = false): TreeNodeBase => ({ id, label: id, hasChildren });
const roots = [n('Alpha', true), n('Beta', true), n('Gamma')];
const kids = new Map<string, ChildState<TreeNodeBase>>([
  ['Alpha', { status: 'ready', nodes: [n('Apple'), n('Avocado')] }],
  ['Beta', { status: 'ready', nodes: [n('Berry')], next: 1 }],
]);

describe('flattenTree', () => {
  it('lists only roots when nothing is expanded', () => {
    const rows = flattenTree(roots, new Set(), kids);
    expect(rows.map((r) => r.key)).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(rows.every((r) => r.level === 1)).toBe(true);
  });

  it('inserts children with level and parent, and a Show more row when paged', () => {
    const rows = flattenTree(roots, new Set(['Alpha', 'Beta']), kids);
    expect(rows.map((r) => r.key)).toEqual([
      'Alpha',
      'Apple',
      'Avocado',
      'Beta',
      'Berry',
      'Beta::more',
      'Gamma',
    ]);
    expect(rows[1]).toMatchObject({ level: 2, parentKey: 'Alpha' });
    expect(rows[5]).toMatchObject({ kind: 'more', parentKey: 'Beta' });
  });

  it('shows a loading row until children arrive, and an error row on failure', () => {
    expect(flattenTree(roots, new Set(['Alpha']), new Map()).map((r) => r.kind)).toEqual([
      'node',
      'loading',
      'node',
      'node',
    ]);
    const bad = new Map<string, ChildState<TreeNodeBase>>([
      ['Alpha', { status: 'error', message: 'x' }],
    ]);
    expect(flattenTree(roots, new Set(['Alpha']), bad)[1]).toMatchObject({
      kind: 'error',
      label: 'x',
    });
  });

  it('ignores expansion of leaves', () => {
    expect(flattenTree(roots, new Set(['Gamma']), kids)).toHaveLength(3);
  });
});

describe('treeKeyAction', () => {
  const rows = flattenTree(roots, new Set(['Alpha']), kids);
  it('moves with arrows, Home and End and clamps at the ends', () => {
    expect(treeKeyAction(rows, 'Alpha', 'ArrowDown')).toEqual({ type: 'focus', key: 'Apple' });
    expect(treeKeyAction(rows, 'Alpha', 'ArrowUp')).toEqual({ type: 'focus', key: 'Alpha' });
    expect(treeKeyAction(rows, 'Apple', 'End')).toEqual({ type: 'focus', key: 'Gamma' });
    expect(treeKeyAction(rows, 'Gamma', 'ArrowDown')).toEqual({ type: 'focus', key: 'Gamma' });
    expect(treeKeyAction(rows, 'Gamma', 'Home')).toEqual({ type: 'focus', key: 'Alpha' });
  });
  it('Right expands, then enters the first child; Left collapses, then goes to the parent', () => {
    expect(treeKeyAction(rows, 'Beta', 'ArrowRight')).toEqual({ type: 'expand', key: 'Beta' });
    expect(treeKeyAction(rows, 'Alpha', 'ArrowRight')).toEqual({ type: 'focus', key: 'Apple' });
    expect(treeKeyAction(rows, 'Alpha', 'ArrowLeft')).toEqual({ type: 'collapse', key: 'Alpha' });
    expect(treeKeyAction(rows, 'Apple', 'ArrowLeft')).toEqual({ type: 'focus', key: 'Alpha' });
    expect(treeKeyAction(rows, 'Gamma', 'ArrowRight')).toEqual({ type: 'none' });
    expect(treeKeyAction(rows, 'Alpha', 'Escape')).toEqual({ type: 'none' });
  });
  it('Enter activates', () => {
    expect(treeKeyAction(rows, 'Gamma', 'Enter')).toEqual({ type: 'activate', key: 'Gamma' });
  });
  it('typing jumps to the next label starting with the letter, wrapping around', () => {
    expect(treeKeyAction(rows, 'Alpha', 'a')).toEqual({ type: 'focus', key: 'Apple' });
    expect(treeKeyAction(rows, 'Avocado', 'A')).toEqual({ type: 'focus', key: 'Alpha' });
    expect(treeKeyAction(rows, 'Alpha', 'g')).toEqual({ type: 'focus', key: 'Gamma' });
    expect(treeKeyAction(rows, 'Alpha', 'z')).toEqual({ type: 'none' });
  });
  it('skips loading rows', () => {
    const loading = flattenTree(roots, new Set(['Alpha']), new Map());
    expect(treeKeyAction(loading, 'Alpha', 'ArrowDown')).toEqual({ type: 'focus', key: 'Beta' });
  });
});

describe('listKeyIndex', () => {
  it('moves within bounds', () => {
    expect(listKeyIndex(3, 0, 'ArrowDown')).toBe(1);
    expect(listKeyIndex(3, 2, 'ArrowDown')).toBe(2);
    expect(listKeyIndex(3, 0, 'ArrowUp')).toBe(0);
    expect(listKeyIndex(3, 1, 'End')).toBe(2);
    expect(listKeyIndex(3, 1, 'Home')).toBe(0);
    expect(listKeyIndex(3, 1, 'x')).toBeUndefined();
    expect(listKeyIndex(0, 0, 'ArrowDown')).toBeUndefined();
  });
});

describe('multi-selection modifiers', () => {
  const mods = { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
  it('reads clicks and key presses, ⌘ as Ctrl', () => {
    expect(clickMode(mods)).toBeUndefined();
    expect(clickMode({ ...mods, ctrlKey: true })).toBe('toggle');
    expect(clickMode({ ...mods, metaKey: true })).toBe('toggle');
    expect(clickMode({ ...mods, shiftKey: true })).toBe('range');
    expect(clickMode({ ...mods, altKey: true, ctrlKey: true })).toBeUndefined();
    expect(keyMode({ ...mods, key: ' ' })).toBeUndefined();
    expect(keyMode({ ...mods, key: ' ', ctrlKey: true })).toBe('toggle');
    expect(keyMode({ ...mods, key: 'a', metaKey: true })).toBe('all');
    expect(keyMode({ ...mods, key: 'a', ctrlKey: true, shiftKey: true })).toBeUndefined();
    expect(keyMode({ ...mods, key: 'z', ctrlKey: true })).toBeUndefined();
  });
});
