import {
  columnMaxAbs,
  denseLuFactor,
  denseLuSolve,
  denseLuSolveTransposed,
  SINGULAR_TOLERANCE,
} from './dense';
import {
  gilbertPeierlsFactor,
  sparseLuSolve,
  sparseLuSolveTransposed,
  type SparseLu,
} from './gilbert-peierls';
import { minimumDegreeOrder } from './ordering';
import { SingularMatrixError, type Csc, type Factorization, type SparseSolver } from './types';

export interface SparseSolverOptions {
  /** Diagonal blocks up to this size use dense LU (default 64). */
  denseBlockMax?: number;
  /** Threshold partial pivoting: keep the diagonal if |d| >= threshold * largest (default 0.1). */
  pivotThreshold?: number;
}

/**
 * Strongly connected components of the graph "column j feeds row i" (entry A[i,j] != 0, i != j).
 * `blockOf[v]` numbers the components in solve order: every component depends only on earlier
 * ones, so the symmetric permutation by block is block lower triangular.
 */
export function blockStructure(a: Csc): { blockOf: Int32Array; count: number } {
  const n = a.cols;
  const index = new Int32Array(n).fill(-1);
  const low = new Int32Array(n);
  const onStack = new Uint8Array(n);
  const comp = new Int32Array(n).fill(-1);
  const sstack = new Int32Array(n);
  const call = new Int32Array(n);
  const ptr = new Int32Array(n);
  let sp = 0;
  let cs = 0;
  let counter = 0;
  let count = 0;
  for (let root = 0; root < n; root++) {
    if (index[root]! >= 0) continue;
    index[root] = low[root] = counter++;
    ptr[root] = a.colPtr[root]!;
    sstack[sp++] = root;
    onStack[root] = 1;
    call[cs++] = root;
    while (cs > 0) {
      const v = call[cs - 1]!;
      if (ptr[v]! < a.colPtr[v + 1]!) {
        const w = a.rowIdx[ptr[v]!++]!;
        if (w === v) continue;
        if (index[w]! < 0) {
          index[w] = low[w] = counter++;
          ptr[w] = a.colPtr[w]!;
          sstack[sp++] = w;
          onStack[w] = 1;
          call[cs++] = w;
        } else if (onStack[w]) {
          low[v] = Math.min(low[v]!, index[w]!);
        }
      } else {
        cs--;
        if (low[v] === index[v]) {
          let w: number;
          do {
            w = sstack[--sp]!;
            onStack[w] = 0;
            comp[w] = count;
          } while (w !== v);
          count++;
        }
        if (cs > 0) {
          const parent = call[cs - 1]!;
          low[parent] = Math.min(low[parent]!, low[v]!);
        }
      }
    }
  }
  // Tarjan emits a component after everything it feeds; solve order is the reverse.
  for (let v = 0; v < n; v++) comp[v] = count - 1 - comp[v]!;
  return { blockOf: comp, count };
}

type Block =
  | { kind: 'one'; start: number; size: 1; diag: number }
  | { kind: 'dense'; start: number; size: number; lu: Float64Array; perm: Int32Array }
  | { kind: 'sparse'; start: number; size: number; lu: SparseLu; q: Int32Array };

/**
 * Block-triangular sparse LU for LCA technology matrices. Tarjan's strongly connected components
 * permute the matrix symmetrically into block lower triangular form; 1x1 blocks are solved by
 * substitution, blocks up to `denseBlockMax` by dense LU, and larger ones by Gilbert-Peierls
 * sparse LU with threshold pivoting after a minimum-degree ordering of the block's A+Aᵀ pattern.
 */
export function createSparseSolver(options: SparseSolverOptions = {}): SparseSolver {
  const denseMax = options.denseBlockMax ?? 64;
  const threshold = options.pivotThreshold ?? 0.1;
  return {
    name: 'sparse-lu',
    factor(a: Csc): Factorization {
      if (a.rows !== a.cols) throw new RangeError(`Matrix is ${a.rows}×${a.cols}, not square`);
      return factorBlocks(a, denseMax, threshold);
    },
  };
}

function factorBlocks(a: Csc, denseMax: number, threshold: number): Factorization {
  const n = a.cols;
  const colMax = columnMaxAbs(a);
  const { blockOf, count } = blockStructure(a);

  // Permutation into block order.
  const blockStart = new Int32Array(count + 1);
  for (let v = 0; v < n; v++) blockStart[blockOf[v]! + 1]!++;
  for (let b = 0; b < count; b++) blockStart[b + 1]! += blockStart[b]!;
  const cursor = blockStart.slice(0, count);
  const newIdx = new Int32Array(n);
  const perm = new Int32Array(n);
  for (let v = 0; v < n; v++) {
    const k = cursor[blockOf[v]!]!++;
    newIdx[v] = k;
    perm[k] = v;
  }

  // Entries outside the diagonal blocks, by new column, with new row indices.
  const offPtr = new Int32Array(n + 1);
  for (let k = 0; k < n; k++) {
    const j = perm[k]!;
    let c = 0;
    for (let p = a.colPtr[j]!; p < a.colPtr[j + 1]!; p++)
      if (blockOf[a.rowIdx[p]!] !== blockOf[j]) c++;
    offPtr[k + 1] = offPtr[k]! + c;
  }
  const offRow = new Int32Array(offPtr[n]!);
  const offVal = new Float64Array(offPtr[n]!);
  for (let k = 0; k < n; k++) {
    const j = perm[k]!;
    let q = offPtr[k]!;
    for (let p = a.colPtr[j]!; p < a.colPtr[j + 1]!; p++) {
      const r = a.rowIdx[p]!;
      if (blockOf[r] === blockOf[j]) continue;
      offRow[q] = newIdx[r]!;
      offVal[q++] = a.values[p]!;
    }
  }

  const blocks: Block[] = [];
  let maxBlock = 1;
  for (let b = 0; b < count; b++) {
    const start = blockStart[b]!;
    const size = blockStart[b + 1]! - start;
    maxBlock = Math.max(maxBlock, size);
    if (size === 1) {
      const j = perm[start]!;
      let d = 0;
      for (let p = a.colPtr[j]!; p < a.colPtr[j + 1]!; p++) if (a.rowIdx[p] === j) d = a.values[p]!;
      if (!(Math.abs(d) > SINGULAR_TOLERANCE * colMax[j]!)) throw new SingularMatrixError(j);
      blocks.push({ kind: 'one', start, size: 1, diag: d });
    } else if (size <= denseMax) {
      blocks.push(denseBlock(a, start, size, perm, newIdx, colMax));
    } else {
      blocks.push(sparseBlock(a, start, size, perm, newIdx, colMax, threshold));
    }
  }

  const scratch = new Float64Array(maxBlock);
  const scratch2 = new Float64Array(maxBlock);

  function solveBlock(blk: Block, y: Float64Array, transposed: boolean): void {
    if (blk.kind === 'one') {
      y[blk.start] = y[blk.start]! / blk.diag;
      return;
    }
    const m = blk.size;
    const v = scratch.subarray(0, m);
    const w = scratch2.subarray(0, m);
    if (blk.kind === 'dense') {
      for (let i = 0; i < m; i++) v[i] = y[blk.start + i]!;
      if (transposed) denseLuSolveTransposed(blk.lu, blk.perm, m, v, w);
      else denseLuSolve(blk.lu, blk.perm, m, v, w);
      for (let i = 0; i < m; i++) y[blk.start + i] = v[i]!;
    } else {
      for (let i = 0; i < m; i++) v[i] = y[blk.start + blk.q[i]!]!;
      if (transposed) sparseLuSolveTransposed(blk.lu, v, w);
      else sparseLuSolve(blk.lu, v, w);
      for (let i = 0; i < m; i++) y[blk.start + blk.q[i]!] = v[i]!;
    }
  }

  return {
    n,
    solve(b) {
      const y = new Float64Array(n);
      for (let k = 0; k < n; k++) y[k] = b[perm[k]!]!;
      for (const blk of blocks) {
        solveBlock(blk, y, false);
        for (let k = blk.start; k < blk.start + blk.size; k++) {
          const yk = y[k]!;
          if (yk === 0) continue;
          for (let p = offPtr[k]!; p < offPtr[k + 1]!; p++) y[offRow[p]!]! -= offVal[p]! * yk;
        }
      }
      const x = new Float64Array(n);
      for (let k = 0; k < n; k++) x[perm[k]!] = y[k]!;
      return x;
    },
    solveTransposed(b) {
      const y = new Float64Array(n);
      for (let k = 0; k < n; k++) y[k] = b[perm[k]!]!;
      for (let bi = blocks.length - 1; bi >= 0; bi--) {
        const blk = blocks[bi]!;
        for (let k = blk.start; k < blk.start + blk.size; k++) {
          let s = 0;
          for (let p = offPtr[k]!; p < offPtr[k + 1]!; p++) s += offVal[p]! * y[offRow[p]!]!;
          y[k]! -= s;
        }
        solveBlock(blk, y, true);
      }
      const x = new Float64Array(n);
      for (let k = 0; k < n; k++) x[perm[k]!] = y[k]!;
      return x;
    },
  };
}

function denseBlock(
  a: Csc,
  start: number,
  size: number,
  perm: Int32Array,
  newIdx: Int32Array,
  colMax: Float64Array,
): Block {
  const lu = new Float64Array(size * size);
  const tol = new Float64Array(size);
  for (let l = 0; l < size; l++) {
    const j = perm[start + l]!;
    tol[l] = SINGULAR_TOLERANCE * colMax[j]!;
    for (let p = a.colPtr[j]!; p < a.colPtr[j + 1]!; p++) {
      const r = newIdx[a.rowIdx[p]!]! - start;
      if (r >= 0 && r < size) lu[r * size + l] = a.values[p]!;
    }
  }
  try {
    return { kind: 'dense', start, size, lu, perm: denseLuFactor(lu, size, tol) };
  } catch (e) {
    if (e instanceof SingularMatrixError) throw new SingularMatrixError(perm[start + e.column]!);
    throw e;
  }
}

function sparseBlock(
  a: Csc,
  start: number,
  size: number,
  perm: Int32Array,
  newIdx: Int32Array,
  colMax: Float64Array,
  threshold: number,
): Block {
  // Local CSC of the diagonal block.
  const lp = new Int32Array(size + 1);
  for (let l = 0; l < size; l++) {
    const j = perm[start + l]!;
    let c = 0;
    for (let p = a.colPtr[j]!; p < a.colPtr[j + 1]!; p++) {
      const r = newIdx[a.rowIdx[p]!]! - start;
      if (r >= 0 && r < size) c++;
    }
    lp[l + 1] = lp[l]! + c;
  }
  const li = new Int32Array(lp[size]!);
  const lx = new Float64Array(lp[size]!);
  for (let l = 0; l < size; l++) {
    const j = perm[start + l]!;
    let q = lp[l]!;
    for (let p = a.colPtr[j]!; p < a.colPtr[j + 1]!; p++) {
      const r = newIdx[a.rowIdx[p]!]! - start;
      if (r >= 0 && r < size) {
        li[q] = r;
        lx[q++] = a.values[p]!;
      }
    }
  }

  // Symmetric pattern A + Aᵀ without diagonal, deduplicated.
  const cnt = new Int32Array(size + 1);
  for (let l = 0; l < size; l++)
    for (let p = lp[l]!; p < lp[l + 1]!; p++) {
      const r = li[p]!;
      if (r === l) continue;
      cnt[l + 1]!++;
      cnt[r + 1]!++;
    }
  for (let l = 0; l < size; l++) cnt[l + 1]! += cnt[l]!;
  const fill = cnt.slice(0, size);
  const raw = new Int32Array(cnt[size]!);
  for (let l = 0; l < size; l++)
    for (let p = lp[l]!; p < lp[l + 1]!; p++) {
      const r = li[p]!;
      if (r === l) continue;
      raw[fill[l]!++] = r;
      raw[fill[r]!++] = l;
    }
  const sPtr = new Int32Array(size + 1);
  let w = 0;
  for (let l = 0; l < size; l++) {
    const row = raw.subarray(cnt[l], cnt[l + 1]).sort();
    let last = -1;
    for (const v of row) {
      if (v !== last) raw[w++] = v;
      last = v;
    }
    sPtr[l + 1] = w;
  }
  const q = minimumDegreeOrder(size, sPtr, raw.subarray(0, w));
  const qinv = new Int32Array(size);
  for (let k = 0; k < size; k++) qinv[q[k]!] = k;

  // C = B[q, q] as CSC.
  const cp = new Int32Array(size + 1);
  const ci = new Int32Array(lp[size]!);
  const cx = new Float64Array(lp[size]!);
  const tol = new Float64Array(size);
  let o = 0;
  for (let k = 0; k < size; k++) {
    const l = q[k]!;
    tol[k] = SINGULAR_TOLERANCE * colMax[perm[start + l]!]!;
    for (let p = lp[l]!; p < lp[l + 1]!; p++) {
      ci[o] = qinv[li[p]!]!;
      cx[o++] = lx[p]!;
    }
    cp[k + 1] = o;
  }
  try {
    return {
      kind: 'sparse',
      start,
      size,
      lu: gilbertPeierlsFactor(size, cp, ci, cx, tol, threshold),
      q,
    };
  } catch (e) {
    if (e instanceof SingularMatrixError)
      throw new SingularMatrixError(perm[start + q[e.column]!]!);
    throw e;
  }
}

export const sparseSolver: SparseSolver = createSparseSolver();
