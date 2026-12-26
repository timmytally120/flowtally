import { describe, expect, it } from 'vitest';
import { cscFromTriplets } from './csc';
import { denseSolver, factorPart, sparseSolver, tsSolver } from './index';
import { SingularMatrixError, type Csc } from './types';

const matrix = (n: number, t: readonly (readonly [number, number, number])[]): Csc =>
  cscFromTriplets(
    n,
    n,
    t.map((e) => e[0]),
    t.map((e) => e[1]),
    t.map((e) => e[2]),
  );

/** 1 uses 2 of 3; 3 and 4 are a loop (0.5 × 0.4); 0 uses all of itself; 2 uses 1. */
const a = matrix(5, [
  [1, 1, 1],
  [3, 1, -2],
  [2, 2, 1],
  [1, 2, -1],
  [3, 3, 1],
  [4, 3, -0.5],
  [4, 4, 1],
  [3, 4, -0.4],
]);

describe('factorPart', () => {
  for (const solver of [tsSolver, sparseSolver, denseSolver]) {
    it(`${solver.name}: solves the columns asked for, next to a singular one left out`, () => {
      expect(() => solver.factor(a)).toThrow(SingularMatrixError);
      const f = factorPart(solver, a, new Set([4, 1, 3]));
      expect(f.n).toBe(5);
      const x = f.solve(Float64Array.from([0, 1, 0, 0, 0]));
      // 3: 2 / (1 − 0.2) = 2.5; 4: half of it.
      [0, 1, 0, 2.5, 1.25].forEach((v, j) => expect(x[j]).toBeCloseTo(v, 12));
      expect([x[0], x[2]]).toEqual([0, 0]);
      // Direct results 1 per unit of 3; those of the columns left out don't count.
      const y = f.solveTransposed(Float64Array.from([9, 0, 9, 1, 0]));
      [0, 2.5, 0, 1.25, 0.5].forEach((v, j) => expect(y[j]).toBeCloseTo(v, 12));
      expect([y[0], y[2]]).toEqual([0, 0]);
    });
  }

  it('gives the same numbers as the whole system', () => {
    const whole = matrix(3, [
      [0, 0, 1],
      [1, 0, -0.3],
      [1, 1, 1],
      [2, 2, 1],
    ]);
    const b = Float64Array.from([2, 1, 0]);
    const part = factorPart(tsSolver, whole, new Set([0, 1]));
    expect(part.solve(b)).toEqual(tsSolver.factor(whole).solve(b));
    expect(factorPart(tsSolver, whole, new Set([0, 1, 2])).solve(b)).toEqual(part.solve(b));
  });

  it("reports a singular column by the whole matrix's index", () => {
    const m = matrix(3, [
      [0, 0, 1],
      [1, 1, 1],
      [2, 1, -1],
    ]);
    try {
      factorPart(tsSolver, m, new Set([1, 2]));
      expect.unreachable();
    } catch (e) {
      expect((e as SingularMatrixError).column).toBe(2);
    }
  });

  it('refuses columns that use one left out, and a demand on one left out', () => {
    expect(() => factorPart(tsSolver, a, new Set([1]))).toThrow(/uses row 3/);
    const f = factorPart(tsSolver, a, new Set([3, 4]));
    expect(() => f.solve(Float64Array.from([0, 1, 0, 0, 0]))).toThrow(/column 1/);
  });
});
