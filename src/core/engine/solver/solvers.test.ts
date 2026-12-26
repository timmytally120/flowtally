import { describe, expect, it } from 'vitest';
import { cscFromTriplets, cscMulVec, cscMulVecTransposed } from './csc';
import { denseSolver } from './dense';
import {
  blockStructure,
  createSparseSolver,
  sparseSolver,
  tsSolver,
  generateLcaMatrix,
} from './index';
import { solveOnce } from './index';
import { SingularMatrixError, type Csc, type SparseSolver } from './types';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function norm(v: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += (v[i] as number) ** 2;
  return Math.sqrt(s);
}

function residual(a: Csc, x: Float64Array, b: Float64Array, transposed = false): number {
  const ax = transposed ? cscMulVecTransposed(a, x) : cscMulVec(a, x);
  const d = new Float64Array(b.length);
  for (let i = 0; i < b.length; i++) d[i] = ax[i]! - b[i]!;
  return norm(d) / norm(b);
}

function relDiff(x: Float64Array, y: Float64Array): number {
  const d = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) d[i] = x[i]! - y[i]!;
  return norm(d) / norm(y);
}

function randomVec(n: number, rand: () => number): Float64Array {
  return Float64Array.from({ length: n }, () => rand() * 2 - 1 + 0.1);
}

/** Random sparse matrix with a strong (optionally row-shuffled) diagonal, so zero diagonals occur. */
function randomSparse(n: number, perRow: number, seed: number, shuffleRows: boolean): Csc {
  const rand = rng(seed);
  const rowMap = Array.from({ length: n }, (_, i) => i);
  if (shuffleRows)
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [rowMap[i], rowMap[j]] = [rowMap[j]!, rowMap[i]!];
    }
  const r: number[] = [];
  const c: number[] = [];
  const v: number[] = [];
  for (let j = 0; j < n; j++) {
    r.push(rowMap[j]!);
    c.push(j);
    v.push(2 + rand());
    for (let t = 0; t < perRow; t++) {
      r.push(rowMap[Math.floor(rand() * n)]!);
      c.push(j);
      v.push(rand() - 0.5);
    }
  }
  return cscFromTriplets(n, n, r, c, v);
}

const smallBlocks = createSparseSolver({ denseBlockMax: 2 });
const solvers: SparseSolver[] = [sparseSolver, smallBlocks, tsSolver];

describe('solvers against the dense oracle', () => {
  for (const solver of solvers) {
    it(`${solver.name}: random sparse systems, solve and transposed solve`, () => {
      for (const [n, perRow, shuffle, seed] of [
        [5, 1, false, 1],
        [40, 3, false, 2],
        [120, 4, true, 3],
        [200, 6, true, 4],
      ] as const) {
        const a = randomSparse(n, perRow, seed, shuffle);
        const b = randomVec(n, rng(seed + 100));
        const oracle = denseSolver.factor(a);
        const f = solver.factor(a);
        const x = f.solve(b);
        expect(residual(a, x, b)).toBeLessThanOrEqual(1e-12);
        expect(relDiff(x, oracle.solve(b))).toBeLessThanOrEqual(1e-10);
        const xt = f.solveTransposed(b);
        expect(residual(a, xt, b, true)).toBeLessThanOrEqual(1e-12);
        expect(relDiff(xt, oracle.solveTransposed(b))).toBeLessThanOrEqual(1e-10);
      }
    });

    it(`${solver.name}: synthetic LCA systems`, () => {
      for (const [n, seed] of [
        [150, 1],
        [600, 2],
      ] as const) {
        const a = generateLcaMatrix({ n, seed });
        const b = randomVec(n, rng(seed));
        const x = solver.factor(a).solve(b);
        expect(residual(a, x, b)).toBeLessThanOrEqual(1e-12);
        expect(relDiff(x, denseSolver.factor(a).solve(b))).toBeLessThanOrEqual(1e-10);
      }
    });
  }

  it('reuses one factorisation for many right-hand sides without touching the inputs', () => {
    const a = generateLcaMatrix({ n: 300, seed: 7 });
    const f = sparseSolver.factor(a);
    const rand = rng(9);
    for (let t = 0; t < 25; t++) {
      const b = randomVec(300, rand);
      const copy = Float64Array.from(b);
      const x = f.solve(b);
      expect(b).toEqual(copy);
      expect(residual(a, x, b)).toBeLessThanOrEqual(1e-12);
    }
  });

  it('pivots around a zero diagonal inside a strongly connected block', () => {
    // [[0, 1, 0], [1, 0, 1], [0, 1, 2]] has zero diagonal entries and one cycle.
    const a = cscFromTriplets(3, 3, [1, 0, 2, 1, 2], [0, 1, 1, 2, 2], [1, 1, 1, 1, 2]);
    expect(blockStructure(a).count).toBe(1);
    for (const solver of [denseSolver, smallBlocks, sparseSolver]) {
      const f = solver.factor(a);
      const b = Float64Array.from([1, 2, 3]);
      expect(residual(a, f.solve(b), b)).toBeLessThanOrEqual(1e-14);
      expect(residual(a, f.solveTransposed(b), b, true)).toBeLessThanOrEqual(1e-14);
    }
  });

  it('solves the trivial and block-triangular shapes', () => {
    const empty = cscFromTriplets(0, 0, [], [], []);
    expect(tsSolver.factor(empty).solve(new Float64Array(0)).length).toBe(0);
    const tri = cscFromTriplets(3, 3, [0, 1, 2, 1, 2, 2], [0, 0, 0, 1, 1, 2], [1, -2, -3, 4, 5, 6]);
    expect(blockStructure(tri).count).toBe(3);
    const b = Float64Array.from([1, 1, 1]);
    expect(Array.from(solveOnce(tri, b)).map((v) => +v.toFixed(12))).toEqual(
      Array.from(denseSolver.factor(tri).solve(b)).map((v) => +v.toFixed(12)),
    );
  });
});

describe('exact zeros', () => {
  it('gives exactly 0 to what a demand does not use, in a small system too', () => {
    // 0 uses 0.86 of 1 and 1.8 of 2 (0.5 kWh in MJ, larger than the diagonal).
    const a = cscFromTriplets(3, 3, [0, 1, 2, 1, 2], [0, 0, 0, 1, 2], [1, -0.86, -1.8, 1, 1]);
    const f = tsSolver.factor(a);
    expect([...f.solve(Float64Array.from([0, 0, 1.8]))]).toEqual([0, 0, 1.8]);
    expect([...f.solve(Float64Array.from([1, 0, 0]))]).toEqual([1, 0.86, 1.8]);
    expect([...f.solveTransposed(Float64Array.from([0, 1, 0]))]).toEqual([0.86, 1, 0]);
  });
});

describe('singular matrices', () => {
  const cases: Record<string, Csc> = {
    'empty column': cscFromTriplets(3, 3, [0, 2, 1], [0, 2, 0], [1, 1, 1]),
    'zero row': cscFromTriplets(3, 3, [0, 1, 0, 1, 0], [0, 1, 1, 0, 2], [1, 1, 1, 1, 1]),
    'loop producing nothing net': cscFromTriplets(2, 2, [0, 1, 0, 1], [0, 0, 1, 1], [1, -1, -1, 1]),
  };
  for (const solver of [denseSolver, sparseSolver, smallBlocks, tsSolver]) {
    for (const [name, m] of Object.entries(cases)) {
      it(`${solver.name}: ${name}`, () => {
        expect(() => solver.factor(m)).toThrow(SingularMatrixError);
      });
    }
  }

  it('reports the original column index', () => {
    // Column 1 is empty; nodes are relabelled internally by block order.
    const m = cscFromTriplets(3, 3, [0, 2, 0], [0, 2, 2], [1, 1, -1]);
    for (const solver of [denseSolver, sparseSolver, smallBlocks]) {
      try {
        solver.factor(m);
        expect.unreachable();
      } catch (e) {
        expect((e as SingularMatrixError).column).toBe(1);
      }
    }
  });

  it('detects a singular large block through the sparse path', () => {
    const n = 80;
    const t = [] as [number, number, number][];
    for (let i = 0; i < n; i++) t.push([i, i, 1], [(i + 1) % n, i, -1]); // cycle: A·1 = 0
    const m = cscFromTriplets(
      n,
      n,
      t.map((e) => e[0]),
      t.map((e) => e[1]),
      t.map((e) => e[2]),
    );
    expect(() => sparseSolver.factor(m)).toThrow(SingularMatrixError);
  });
});

describe('generateLcaMatrix', () => {
  it('is deterministic per seed and differs between seeds', () => {
    const a = generateLcaMatrix({ n: 200, seed: 5 });
    const b = generateLcaMatrix({ n: 200, seed: 5 });
    const c = generateLcaMatrix({ n: 200, seed: 6 });
    expect(a.rowIdx).toEqual(b.rowIdx);
    expect(a.values).toEqual(b.values);
    expect(c.values).not.toEqual(a.values);
  });

  it('has a unit diagonal, a big loop block and a column sum of inputs below 0.5', () => {
    const a = generateLcaMatrix({ n: 500, seed: 3, bigScc: 80 });
    for (let j = 0; j < 500; j++) {
      let diag = 0;
      let off = 0;
      for (let p = a.colPtr[j]!; p < a.colPtr[j + 1]!; p++) {
        if (a.rowIdx[p] === j) diag = a.values[p]!;
        else off += Math.abs(a.values[p]!);
      }
      expect(diag).toBe(1);
      expect(off).toBeLessThan(0.5);
    }
    const { blockOf, count } = blockStructure(a);
    const sizes = new Int32Array(count);
    for (const b of blockOf) sizes[b]!++;
    expect(Math.max(...sizes)).toBeGreaterThanOrEqual(80);
  });
});

describe('performance', () => {
  it('solves a 2,000-column synthetic system quickly', () => {
    const a = generateLcaMatrix({ n: 2000, seed: 1 });
    const b = randomVec(2000, rng(1));
    const t0 = performance.now();
    const f = tsSolver.factor(a);
    const x = f.solve(b);
    expect(performance.now() - t0).toBeLessThan(4000);
    expect(residual(a, x, b)).toBeLessThanOrEqual(1e-12);
  });
});
