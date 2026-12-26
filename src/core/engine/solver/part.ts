import { SingularMatrixError, type Csc, type Factorization, type SparseSolver } from './types';

/**
 * Factorises only the given columns of `a` (and their rows), so a column that isn't needed can't
 * make the system singular. The columns must be closed: every row they use is among them,
 * as `reachable` gives them.
 *
 * The result works in `a`'s own indices. `solve` gives exactly 0 for the columns left out and
 * refuses a demand on one; `solveTransposed` ignores their entries of `b` and gives 0 for them.
 */
export function factorPart(
  solver: SparseSolver,
  a: Csc,
  columns: ReadonlySet<number>,
): Factorization {
  const n = a.cols;
  if (columns.size === n) return solver.factor(a);

  const kept = Int32Array.from(columns).sort();
  const local = new Int32Array(n).fill(-1);
  kept.forEach((j, l) => (local[j] = l));

  const colPtr = new Int32Array(kept.length + 1);
  kept.forEach((j, l) => (colPtr[l + 1] = colPtr[l]! + a.colPtr[j + 1]! - a.colPtr[j]!));
  const rowIdx = new Int32Array(colPtr[kept.length]!);
  const values = new Float64Array(rowIdx.length);
  let q = 0;
  for (const j of kept) {
    for (let p = a.colPtr[j]!; p < a.colPtr[j + 1]!; p++) {
      const row = local[a.rowIdx[p]!]!;
      if (row < 0) throw new RangeError(`Column ${j} uses row ${a.rowIdx[p]}, which is left out`);
      rowIdx[q] = row;
      values[q++] = a.values[p]!;
    }
  }

  let part: Factorization;
  try {
    part = solver.factor({ rows: kept.length, cols: kept.length, colPtr, rowIdx, values });
  } catch (e) {
    if (e instanceof SingularMatrixError) throw new SingularMatrixError(kept[e.column]!);
    throw e;
  }
  const take = (b: Float64Array) => Float64Array.from(kept, (j) => b[j]!);
  const spread = (x: Float64Array) => {
    const out = new Float64Array(n);
    kept.forEach((j, l) => (out[j] = x[l]!));
    return out;
  };
  return {
    n,
    solve(b) {
      const outside = b.findIndex((v, j) => v !== 0 && local[j]! < 0);
      if (outside >= 0) throw new RangeError(`Demand on column ${outside}, which is left out`);
      return spread(part.solve(take(b)));
    },
    solveTransposed: (b) => spread(part.solveTransposed(take(b))),
    ...(part.dispose && { dispose: () => part.dispose!() }),
  };
}
