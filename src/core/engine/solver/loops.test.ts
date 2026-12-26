import { describe, expect, it } from 'vitest';
import { cscFromTriplets } from './csc';
import { tsSolver } from './index';
import { balancedLoops, divergentLoops, selfConsumers } from './loops';
import type { Csc } from './types';

/** A from N's off-diagonal "uses" (A = I − N, column-normalised, as `buildSystem` makes it). */
function system(n: number, entries: readonly [row: number, col: number, a: number][]): Csc {
  const t: [number, number, number][] = [];
  for (let i = 0; i < n; i++) t.push([i, i, 1]);
  t.push(...entries);
  return cscFromTriplets(
    n,
    n,
    t.map((e) => e[0]),
    t.map((e) => e[1]),
    t.map((e) => e[2]),
  );
}

describe('balancedLoops', () => {
  // 0 uses all of itself; 1 and 2 use all of each other; 3 and 4 converge; 5 and 6 diverge.
  const a = system(7, [
    [0, 0, -1],
    [1, 2, -0.5],
    [2, 1, -2],
    [3, 4, -0.5],
    [4, 3, -0.2],
    [5, 6, -0.5],
    [6, 5, -2.5],
  ]);

  it('finds the loops that use exactly what they make', () => {
    expect(balancedLoops(a, new Set()).sort()).toEqual([[0], [1, 2]]);
  });

  it('leaves out the columns to skip', () => {
    expect(balancedLoops(a, new Set([1, 2, 3, 4]))).toEqual([[0]]);
  });

  it('leaves alone a loop of credits, which can have a result', () => {
    const credits = system(3, [
      [1, 0, 1],
      [2, 1, 1],
      [0, 2, 1],
    ]);
    expect([...tsSolver.factor(credits).solve(Float64Array.from([1, 0, 0]))]).toEqual([
      0.5, -0.5, 0.5,
    ]);
    expect(balancedLoops(credits, new Set())).toEqual([]);
  });

  it('leaves alone a net output that is small or negative, not zero', () => {
    expect(
      balancedLoops(
        system(2, [
          [0, 0, -0.999],
          [1, 1, -1.1],
        ]),
        new Set(),
      ),
    ).toEqual([]);
  });
});

describe('divergentLoops', () => {
  it('passes a chain and a converging loop (B17 XL-U/XL-V: gain √0.1)', () => {
    expect(
      divergentLoops(
        system(3, [
          [1, 0, -2],
          [2, 1, -3],
        ]),
      ),
    ).toEqual([]);
    // U uses 0.5 V, V uses 0.2 U.
    expect(
      divergentLoops(
        system(2, [
          [1, 0, -0.5],
          [0, 1, -0.2],
        ]),
      ),
    ).toEqual([]);
  });

  it('reports a loop that uses up more than it makes (B17 XM-U/XM-V: 0.5 × 2.5)', () => {
    const loops = divergentLoops(
      system(3, [
        [1, 0, -0.5],
        [0, 1, -2.5],
        [1, 2, -1],
      ]),
    );
    expect(loops).toHaveLength(1);
    expect(loops[0]!.columns).toEqual([0, 1]);
    expect(loops[0]!.gain).toBeCloseTo(Math.sqrt(1.25), 9);
  });

  it('nets a self-loop into its output (B17 XL-S 0.1, XM-S 1.1 gives −10)', () => {
    expect(divergentLoops(system(1, [[0, 0, -0.1]]))).toEqual([]);
    expect(divergentLoops(system(1, [[0, 0, -1.1]]))).toEqual([]);
    expect(
      selfConsumers(
        system(2, [
          [0, 0, -1.1],
          [1, 1, -0.1],
        ]),
      ),
    ).toEqual([0]);
  });

  it('measures a loop on net outputs', () => {
    // U makes 1, uses 0.5 of itself (net 0.5) and 0.5 V; V uses 0.5 U: M = [[0, 0.5], [1, 0]].
    expect(
      divergentLoops(
        system(2, [
          [0, 0, -0.5],
          [1, 0, -0.5],
          [0, 1, -0.5],
        ]),
      ),
    ).toEqual([]);
    // V uses 1.5 U instead: ρ = √1.5.
    const loops = divergentLoops(
      system(2, [
        [0, 0, -0.5],
        [1, 0, -0.5],
        [0, 1, -1.5],
      ]),
    );
    expect(loops).toHaveLength(1);
    expect(loops[0]!.gain).toBeCloseTo(Math.sqrt(1.5), 9);
  });

  it('leaves a loop of exactly 1 to the solver (singular)', () => {
    expect(divergentLoops(system(1, [[0, 0, -1]]))).toEqual([]);
    expect(
      divergentLoops(
        system(2, [
          [1, 0, -0.5],
          [0, 1, -2],
        ]),
      ),
    ).toEqual([]);
  });

  it('tightens on a long periodic loop near 1', () => {
    // A 5-cycle with every use 1.01: ρ = 1.01, round trip 1.01⁵.
    const n = 5;
    const ring = Array.from(
      { length: n },
      (_, i) => [(i + 1) % n, i, -1.01] as [number, number, number],
    );
    const loops = divergentLoops(system(n, ring));
    expect(loops).toHaveLength(1);
    expect(loops[0]!.gain).toBeCloseTo(1.01, 6);
    const fine = ring.map(([r, c]) => [r, c, -0.99] as [number, number, number]);
    expect(divergentLoops(system(n, fine))).toEqual([]);
  });

  it('handles credits inside a loop by sign (an avoided product is a positive A entry)', () => {
    // U uses 3 V, V credits 0.5 U: N = [[0, -0.5], [3, 0]], eigenvalues ±i√1.5 → diverges.
    const strong = divergentLoops(
      system(2, [
        [1, 0, -3],
        [0, 1, 0.5],
      ]),
    );
    expect(strong).toHaveLength(1);
    expect(strong[0]!.gain).toBeCloseTo(Math.sqrt(1.5), 3);
    // U uses 1.2 V, V credits 0.5 U: |N| has ρ √0.6 < 1, so it converges whatever the signs.
    expect(
      divergentLoops(
        system(2, [
          [1, 0, -1.2],
          [0, 1, 0.5],
        ]),
      ),
    ).toEqual([]);
    // A 3-loop with a credit: N = [[0, 0, -1.1], [1.1, 0, 0], [0, 1.1, 0]] has ρ 1.1 (its
    // eigenvalues are the cube roots of −1.331), so it diverges; with 0.9 everywhere it converges.
    expect(
      divergentLoops(
        system(3, [
          [1, 0, -1.1],
          [2, 1, -1.1],
          [0, 2, 1.1],
        ]),
      ),
    ).toHaveLength(1);
    expect(
      divergentLoops(
        system(3, [
          [1, 0, -0.9],
          [2, 1, -0.9],
          [0, 2, 0.9],
        ]),
      ),
    ).toEqual([]);
  });

  it('separates two loops in one system and reports only the divergent one', () => {
    const a = system(4, [
      [1, 0, -0.5],
      [0, 1, -0.2],
      [2, 1, -1],
      [3, 2, -2],
      [2, 3, -0.6],
    ]);
    const loops = divergentLoops(a);
    expect(loops.map((l) => l.columns)).toEqual([[2, 3]]);
    expect(loops[0]!.gain).toBeCloseTo(Math.sqrt(1.2), 9);
  });
});
