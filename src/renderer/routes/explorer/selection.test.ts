import { describe, expect, it } from 'vitest';
import {
  applySelect,
  effectiveKeys,
  EMPTY_SELECTION,
  isItemKey,
  itemOfKey,
  selectAll,
  selectOnly,
  selectRange,
  toggleKey,
} from './selection';

const VISIBLE = ['p:1', 'p:2', 's:3', 'p:4', 'p:5'];

describe('Explorer selection', () => {
  it('selects processes and product stages only', () => {
    expect(isItemKey('p:12')).toBe(true);
    expect(isItemKey('s:3')).toBe(true);
    expect(isItemKey('lib:1')).toBe(false);
    expect(isItemKey('params:1')).toBe(false);
    expect(isItemKey('goal-scope:1')).toBe(false);
    expect(isItemKey('interpretation:1')).toBe(false);
    expect(isItemKey('cat:1:material:x')).toBe(false);
    expect(itemOfKey('p:12')).toEqual({ kind: 'process', id: 12 });
    expect(itemOfKey('s:3')).toEqual({ kind: 'stage', id: 3 });
    expect(itemOfKey('lib:1')).toBeUndefined();
    expect(selectOnly('lib:1')).toEqual(EMPTY_SELECTION);
    expect(toggleKey(EMPTY_SELECTION, 'params:1', undefined)).toBe(EMPTY_SELECTION);
  });

  it('counts the open item while nothing is picked', () => {
    expect(effectiveKeys(EMPTY_SELECTION, 'p:2')).toEqual(['p:2']);
    expect(effectiveKeys(EMPTY_SELECTION, 'params:1')).toEqual([]);
    expect(effectiveKeys(EMPTY_SELECTION, undefined)).toEqual([]);
    expect(effectiveKeys({ keys: ['p:4'] }, 'p:2')).toEqual(['p:4']);
  });

  it('a plain click selects one item; Ctrl+click adds and removes, starting from the open item', () => {
    expect(selectOnly('p:2')).toEqual({ keys: ['p:2'], anchor: 'p:2' });
    const two = toggleKey(EMPTY_SELECTION, 'p:4', 'p:2');
    expect(two).toEqual({ keys: ['p:2', 'p:4'], anchor: 'p:4' });
    const three = toggleKey(two, 's:3', 'p:2');
    expect(three.keys).toEqual(['p:2', 'p:4', 's:3']);
    expect(toggleKey(three, 'p:2', 'p:2').keys).toEqual(['p:4', 's:3']);
  });

  it('Shift+click adds the visible range from the anchor, in click direction', () => {
    const one = selectOnly('p:2');
    expect(selectRange(one, 'p:4', VISIBLE, undefined)).toEqual({
      keys: ['p:2', 's:3', 'p:4'],
      anchor: 'p:2',
    });
    // Upwards: the lines follow the click, and the anchor stays for the next Shift+click.
    expect(selectRange(selectOnly('p:4'), 'p:1', VISIBLE, undefined).keys).toEqual([
      'p:4',
      's:3',
      'p:2',
      'p:1',
    ]);
    // Without an anchor, the open item is where the range starts.
    expect(selectRange(EMPTY_SELECTION, 's:3', VISIBLE, 'p:1').keys).toEqual(['p:1', 'p:2', 's:3']);
  });

  it('Shift+click keeps what was picked elsewhere (another search) and adds alone without an anchor on screen', () => {
    const elsewhere = { keys: ['p:99'], anchor: 'p:99' };
    expect(selectRange(elsewhere, 'p:2', VISIBLE, undefined)).toEqual({
      keys: ['p:99', 'p:2'],
      anchor: 'p:2',
    });
    expect(selectRange(EMPTY_SELECTION, 'p:2', VISIBLE, undefined).keys).toEqual(['p:2']);
    // The selection carries across searches: a second list adds to it.
    const next = toggleKey(elsewhere, 'p:5', undefined);
    expect(next.keys).toEqual(['p:99', 'p:5']);
  });

  it('Ctrl+A adds every visible item, keeping earlier picks first', () => {
    expect(selectAll({ keys: ['p:99'] }, ['lib:1', ...VISIBLE], undefined).keys).toEqual([
      'p:99',
      ...VISIBLE,
    ]);
    expect(selectAll(EMPTY_SELECTION, ['p:1', 'p:2'], 'p:2').keys).toEqual(['p:2', 'p:1']);
  });

  it('applySelect dispatches by mode', () => {
    expect(applySelect(EMPTY_SELECTION, 'toggle', 'p:1', VISIBLE, undefined).keys).toEqual(['p:1']);
    expect(applySelect(selectOnly('p:1'), 'range', 's:3', VISIBLE, undefined).keys).toEqual([
      'p:1',
      'p:2',
      's:3',
    ]);
    expect(applySelect(EMPTY_SELECTION, 'all', 'p:1', VISIBLE, undefined).keys).toEqual(VISIBLE);
  });
});
