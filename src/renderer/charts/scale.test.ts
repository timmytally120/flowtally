import { describe, expect, it } from 'vitest';
import {
  ellipsize,
  linearScale,
  niceTicks,
  groupSeries,
  relativeValues,
  seriesClass,
  shareOfLargerSide,
  stackOffsets,
  wrapLabel,
} from './scale';

describe('niceTicks', () => {
  it('covers the range with round steps and includes zero', () => {
    const t = niceTicks(3, 87);
    expect(t.min).toBe(0);
    expect(t.max).toBeGreaterThanOrEqual(87);
    expect(t.ticks).toContain(0);
    const steps = t.ticks.slice(1).map((v, i) => v - (t.ticks[i] as number));
    expect(new Set(steps.map((s) => s.toFixed(9))).size).toBe(1);
  });
  it('handles negatives and tiny values', () => {
    const t = niceTicks(-0.0031, 0.0007);
    expect(t.min).toBeLessThanOrEqual(-0.0031);
    expect(t.max).toBeGreaterThanOrEqual(0.0007);
  });
  it('falls back for an empty range', () => {
    expect(niceTicks(0, 0).ticks).toEqual([0, 1]);
  });
});

describe('linearScale', () => {
  it('maps the domain to the range', () => {
    const s = linearScale(-100, 100, 0, 200);
    expect(s(0)).toBe(100);
    expect(s(100)).toBe(200);
  });
});

describe('relativeValues', () => {
  it('scales each category to its largest absolute value', () => {
    expect(
      relativeValues([
        [2, 4],
        [-5, 1],
        [0, 0],
      ]),
    ).toEqual([
      [50, 100],
      [-100, 20],
      [0, 0],
    ]);
  });
});

describe('shareOfLargerSide', () => {
  const r2 = (vs: number[]) => vs.map((v) => Math.round(v * 100) / 100);
  it('puts the positive side at 100 % when it is the larger one', () => {
    const s = shareOfLargerSide([0, 3, -1]);
    expect(s.scale).toBe('side');
    expect(r2(s.values)).toEqual([0, 100, -33.33]);
  });
  it('puts a larger credit at -100 %, so the positive parts stay below 100 %', () => {
    const s = shareOfLargerSide([1, 2, -12]);
    expect(r2(s.values)).toEqual([8.33, 16.67, -100]);
  });
  it('treats a Total of 0 like any other category', () => {
    expect(r2(shareOfLargerSide([2, -2, 1]).values)).toEqual([66.67, -66.67, 33.33]);
  });
  it('keeps an all-zero category at 0', () => {
    expect(shareOfLargerSide([0, 0])).toEqual({ values: [0, 0], scale: 'none' });
  });
});

describe('groupSeries', () => {
  it('leaves up to max series alone', () => {
    const g = groupSeries(['a', 'b'], [[1, 2]], 8);
    expect(g).toEqual({ names: ['a', 'b'], values: [[1, 2]], other: false });
  });
  it('keeps the max-1 largest in their order and sums the rest into Other', () => {
    const names = ['a', 'b', 'c', 'd', 'e'];
    // Shares per category: c and e are largest in category 1, a in category 2.
    const g = groupSeries(
      names,
      [
        [1, 1, 10, 1, 5],
        [9, 0, 0, -1, 0],
      ],
      4,
      'Other columns',
    );
    expect(g.names).toEqual(['a', 'c', 'e', 'Other columns']);
    expect(g.values).toEqual([
      [1, 10, 5, 2],
      [9, 0, 0, -1],
    ]);
    expect(g.other).toBe(true);
  });
});

describe('stackOffsets', () => {
  it('stacks positives up and negatives down', () => {
    const c = stackOffsets([2, -1, 3, -2]);
    expect(c.segments).toEqual([
      { start: 0, end: 2 },
      { start: 0, end: -1 },
      { start: 2, end: 5 },
      { start: -1, end: -3 },
    ]);
    expect(c.total).toBe(2);
    expect(c.top).toBe(5);
    expect(c.bottom).toBe(-3);
  });
});

describe('labels', () => {
  it('ellipsizes', () => {
    expect(ellipsize('abcdef', 4)).toBe('abc…');
    expect(ellipsize('abc', 4)).toBe('abc');
  });
  it('wraps to at most maxLines', () => {
    const lines = wrapLabel('Global warming potential over 100 years', 14, 2);
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => l.length <= 14)).toBe(true);
    expect(lines[1]?.endsWith('…')).toBe(true);
  });
  it('keeps short labels whole', () => {
    expect(wrapLabel('Acidification', 20, 2)).toEqual(['Acidification']);
  });
});

describe('seriesClass', () => {
  it('repeats after eight', () => {
    expect(seriesClass(0)).toBe('chart-s1');
    expect(seriesClass(8)).toBe('chart-s1');
    expect(seriesClass(7)).toBe('chart-s8');
  });
});
