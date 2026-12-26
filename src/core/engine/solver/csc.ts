import type { Csc } from './types';

/** Accumulates (row, col, value) entries; duplicates are summed when converted to CSC. */
export class TripletBuilder {
  private readonly r: number[] = [];
  private readonly c: number[] = [];
  private readonly v: number[] = [];

  constructor(
    readonly rows: number,
    readonly cols: number,
  ) {}

  add(row: number, col: number, value: number): void {
    if (row < 0 || row >= this.rows || col < 0 || col >= this.cols) {
      throw new RangeError(`Entry (${row}, ${col}) outside a ${this.rows}×${this.cols} matrix`);
    }
    this.r.push(row);
    this.c.push(col);
    this.v.push(value);
  }

  get size(): number {
    return this.v.length;
  }

  /** CSC with sorted, unique row indices per column. Exact zeros after summing are kept out. */
  toCsc(): Csc {
    return cscFromTriplets(this.rows, this.cols, this.r, this.c, this.v);
  }
}

export function cscFromTriplets(
  rows: number,
  cols: number,
  ri: ArrayLike<number>,
  ci: ArrayLike<number>,
  vi: ArrayLike<number>,
): Csc {
  const nnz = vi.length;
  const count = new Int32Array(cols + 1);
  for (let k = 0; k < nnz; k++) count[(ci[k] as number) + 1]!++;
  for (let j = 0; j < cols; j++) count[j + 1]! += count[j]!;
  const order = new Int32Array(nnz);
  const next = count.slice(0, cols);
  for (let k = 0; k < nnz; k++) order[next[ci[k] as number]!++] = k;

  const colPtr = new Int32Array(cols + 1);
  const rowIdx: number[] = [];
  const values: number[] = [];
  const mark = new Int32Array(rows).fill(-1);
  const acc = new Float64Array(rows);
  for (let j = 0; j < cols; j++) {
    const colRows: number[] = [];
    for (let p = count[j]!; p < count[j + 1]!; p++) {
      const k = order[p]!;
      const r = ri[k] as number;
      if (mark[r] !== j) {
        mark[r] = j;
        acc[r] = 0;
        colRows.push(r);
      }
      acc[r]! += vi[k] as number;
    }
    colRows.sort((a, b) => a - b);
    for (const r of colRows) {
      if (acc[r] !== 0) {
        rowIdx.push(r);
        values.push(acc[r]!);
      }
    }
    colPtr[j + 1] = rowIdx.length;
  }
  return { rows, cols, colPtr, rowIdx: Int32Array.from(rowIdx), values: Float64Array.from(values) };
}

/** y = M·x */
export function cscMulVec(m: Csc, x: ArrayLike<number>): Float64Array {
  const y = new Float64Array(m.rows);
  for (let j = 0; j < m.cols; j++) {
    const xj = x[j] as number;
    if (xj === 0) continue;
    for (let p = m.colPtr[j]!; p < m.colPtr[j + 1]!; p++) y[m.rowIdx[p]!]! += m.values[p]! * xj;
  }
  return y;
}

/** y = Mᵀ·x */
export function cscMulVecTransposed(m: Csc, x: ArrayLike<number>): Float64Array {
  const y = new Float64Array(m.cols);
  for (let j = 0; j < m.cols; j++) {
    let s = 0;
    for (let p = m.colPtr[j]!; p < m.colPtr[j + 1]!; p++)
      s += m.values[p]! * (x[m.rowIdx[p]!] as number);
    y[j] = s;
  }
  return y;
}

/** Column j as a dense vector. */
export function cscColumn(m: Csc, j: number): Float64Array {
  const y = new Float64Array(m.rows);
  for (let p = m.colPtr[j]!; p < m.colPtr[j + 1]!; p++) y[m.rowIdx[p]!] = m.values[p]!;
  return y;
}
