import { describe, expect, it } from 'vitest';
import { countsSummary, formatLabel } from './history-format';

describe('history formatting', () => {
  it('summarises counts', () => {
    expect(countsSummary({})).toBe('Nothing stored');
    // The record kinds are named as the preview names them, in running text.
    expect(countsSummary({ a: 0, flow: 3, process: 2 })).toBe('3 elementary flows, 2 processes');
    expect(countsSummary({ process: 1, method: 1 })).toBe('1 method, 1 process');
    expect(countsSummary({ a: 4, b: 3, c: 2, d: 1 })).toBe('4 a, 3 b, 2 c, …');
    // What replaced records already in the library.
    expect(countsSummary({ process: 2 }, 3, { process: 2 })).toBe('2 processes · 2 replaced');
    expect(countsSummary({ process: 2 }, 3, {})).toBe('2 processes');
  });
  it('labels formats and passes unknown ones through', () => {
    expect(formatLabel('ilcd')).toBe('ILCD');
    expect(formatLabel('zzz')).toBe('zzz');
  });
});
