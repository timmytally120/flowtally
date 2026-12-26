import { SingularMatrixError, type Csc, type Factorization, type SparseSolver } from './types';

/** A pivot at or below this fraction of the original column's largest entry counts as zero. */
export const SINGULAR_TOLERANCE = 1e-13;

/** Largest absolute entry of every column. */
export function columnMaxAbs(a: Csc): Float64Array {
  const out = new Float64Array(a.cols);
  for (let j = 0; j < a.cols; j++) {
    let m = 0;
    for (let p = a.colPtr[j]!; p < a.colPtr[j + 1]!; p++) m = Math.max(m, Math.abs(a.values[p]!));
    out[j] = m;
  }
  return out;
}

/**
 * In-place LU with partial pivoting of a row-major m×m matrix (`P·A = L·U`, unit-lower L stored
 * below the diagonal). Returns the row permutation (`perm[i]` = original row now at position i).
 * `colTol[k]` is the smallest acceptable pivot magnitude in step k; a smaller pivot throws
 * `SingularMatrixError(k)`.
 */
export function denseLuFactor(lu: Float64Array, m: number, colTol: Float64Array): Int32Array {
  const perm = new Int32Array(m);
  for (let i = 0; i < m; i++) perm[i] = i;
  for (let k = 0; k < m; k++) {
    let best = k;
    let bestAbs = Math.abs(lu[k * m + k]!);
    for (let i = k + 1; i < m; i++) {
      const v = Math.abs(lu[i * m + k]!);
      if (v > bestAbs) {
        bestAbs = v;
        best = i;
      }
    }
    if (!(bestAbs > colTol[k]!)) throw new SingularMatrixError(k);
    if (best !== k) {
      for (let j = 0; j < m; j++) {
        const t = lu[k * m + j]!;
        lu[k * m + j] = lu[best * m + j]!;
        lu[best * m + j] = t;
      }
      const t = perm[k]!;
      perm[k] = perm[best]!;
      perm[best] = t;
    }
    const pivot = lu[k * m + k]!;
    for (let i = k + 1; i < m; i++) {
      const l = lu[i * m + k]! / pivot;
      lu[i * m + k] = l;
      if (l === 0) continue;
      for (let j = k + 1; j < m; j++) lu[i * m + j]! -= l * lu[k * m + j]!;
    }
  }
  return perm;
}

/** Solves `A·x = v` in place in `v` using a factorisation from `denseLuFactor`; `w` is scratch. */
export function denseLuSolve(
  lu: Float64Array,
  perm: Int32Array,
  m: number,
  v: Float64Array,
  w: Float64Array,
): void {
  for (let i = 0; i < m; i++) w[i] = v[perm[i]!]!;
  for (let i = 0; i < m; i++) {
    let s = w[i]!;
    const row = i * m;
    for (let j = 0; j < i; j++) s -= lu[row + j]! * w[j]!;
    w[i] = s;
  }
  for (let i = m - 1; i >= 0; i--) {
    let s = w[i]!;
    const row = i * m;
    for (let j = i + 1; j < m; j++) s -= lu[row + j]! * w[j]!;
    w[i] = s / lu[row + i]!;
  }
  for (let i = 0; i < m; i++) v[i] = w[i]!;
}

/** Solves `Aᵀ·x = v` in place in `v`; `w` is scratch. */
export function denseLuSolveTransposed(
  lu: Float64Array,
  perm: Int32Array,
  m: number,
  v: Float64Array,
  w: Float64Array,
): void {
  for (let i = 0; i < m; i++) {
    let s = v[i]!;
    for (let j = 0; j < i; j++) s -= lu[j * m + i]! * w[j]!;
    w[i] = s / lu[i * m + i]!;
  }
  for (let i = m - 1; i >= 0; i--) {
    let s = w[i]!;
    for (let j = i + 1; j < m; j++) s -= lu[j * m + i]! * w[j]!;
    w[i] = s;
  }
  for (let i = 0; i < m; i++) v[perm[i]!] = w[i]!;
}

/** Dense LU with partial pivoting of the whole matrix: the test oracle. */
export const denseSolver: SparseSolver = {
  name: 'dense',
  factor(a: Csc): Factorization {
    if (a.rows !== a.cols) throw new RangeError(`Matrix is ${a.rows}×${a.cols}, not square`);
    const n = a.cols;
    const lu = new Float64Array(n * n);
    for (let j = 0; j < n; j++)
      for (let p = a.colPtr[j]!; p < a.colPtr[j + 1]!; p++) lu[a.rowIdx[p]! * n + j] = a.values[p]!;
    const tol = columnMaxAbs(a);
    for (let j = 0; j < n; j++) tol[j] = tol[j]! * SINGULAR_TOLERANCE;
    const perm = denseLuFactor(lu, n, tol);
    const w = new Float64Array(n);
    return {
      n,
      solve(b) {
        const x = Float64Array.from(b);
        denseLuSolve(lu, perm, n, x, w);
        return x;
      },
      solveTransposed(b) {
        const x = Float64Array.from(b);
        denseLuSolveTransposed(lu, perm, n, x, w);
        return x;
      },
    };
  },
};
