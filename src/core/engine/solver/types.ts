/**
 * Compressed sparse column matrix. Column j holds rows `rowIdx[colPtr[j] .. colPtr[j+1])` with the
 * matching `values`. Row indices within a column are strictly increasing and unique.
 */
export interface Csc {
  readonly rows: number;
  readonly cols: number;
  /** Length `cols + 1`; `colPtr[cols]` is the number of stored entries. */
  readonly colPtr: Int32Array;
  readonly rowIdx: Int32Array;
  readonly values: Float64Array;
}

/** A factorised square matrix, reusable for any number of right-hand sides. */
export interface Factorization {
  readonly n: number;
  /** Solves `A·x = b`. `b` is not modified. */
  solve(b: Float64Array): Float64Array;
  /** Solves `Aᵀ·x = b`. `b` is not modified. */
  solveTransposed(b: Float64Array): Float64Array;
  /** Frees native memory (WASM solvers); a no-op for the TS solver. */
  dispose?(): void;
}

export interface SparseSolver {
  readonly name: string;
  /** Factorises a square matrix; throws `SingularMatrixError` when it is (numerically) singular. */
  factor(a: Csc): Factorization;
}

export class SingularMatrixError extends Error {
  /** `column`: the column (activity index) where elimination found no usable pivot. */
  constructor(readonly column: number) {
    super(`The technology matrix is singular at column ${column}`);
    this.name = 'SingularMatrixError';
  }
}
