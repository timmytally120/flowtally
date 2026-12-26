import { columnMaxAbs, SINGULAR_TOLERANCE } from './dense';
import { blockStructure } from './sparse-lu';
import type { Csc } from './types';

/** A loop of two or more columns whose chain of uses never ends (an iterative solution diverges). */
export interface DivergentLoop {
  /** The block's columns, in column order. */
  readonly columns: readonly number[];
  /** The loop factor: the spectral radius of the block's iteration matrix O·D⁻¹. */
  readonly gain: number;
}

export interface LoopCheckOptions {
  /** Loops with a factor at or above `1 + tolerance` are reported (default 1e-9). */
  readonly tolerance?: number;
  /** Iteration cap of the estimates (default 2000). */
  readonly maxIterations?: number;
  /** `blockStructure(a)`, when the caller already has it. */
  readonly structure?: { readonly blockOf: Int32Array; readonly count: number };
}

/**
 * Loops whose chain of uses never ends: solving them step by step diverges (B17).
 *
 * The steps work on each process's net output: a process's use of its own product is taken off
 * its output first (B17: 1.1 kg of its own product per kg gives −10). So a
 * one-column block never diverges, and a block of 2+ columns converges exactly when the spectral
 * radius of O·D⁻¹ is below 1, where D holds the columns' net outputs (A's diagonal) and O the uses
 * between them (−A off the diagonal, inside the block). B17's 0.5 × 2.5 loop needs 1.25 times as
 * much at every turn. A factor of exactly 1 is singular, the solver's error.
 *
 * Without credits (O·D⁻¹ ≥ 0), ρ is bracketed by Collatz–Wielandt bounds on M + I (shifted, so
 * periodic loops tighten too). With credits or a negative net output, ρ(M) ≤ ρ(|M|), so a loop
 * whose
 * |M| converges is fine; otherwise ρ(M) is estimated from the growth of ‖Mᵏx‖.
 */
export function divergentLoops(a: Csc, options: LoopCheckOptions = {}): DivergentLoop[] {
  const tol = options.tolerance ?? 1e-9;
  const maxIter = options.maxIterations ?? 2000;
  const { blockOf, count } = options.structure ?? blockStructure(a);
  const members: number[][] = Array.from({ length: count }, () => []);
  for (let v = 0; v < a.cols; v++) members[blockOf[v]!]!.push(v);

  const out: DivergentLoop[] = [];
  for (const cols of members) {
    if (cols.length === 1) continue;
    const block = blockMatrix(a, cols, blockOf);
    if (!block) continue; // a zero net output: singular, reported by the solver
    const abs = perronBracket(block, maxIter);
    if (abs.upper < 1 + tol) continue; // ρ(M) ≤ ρ(|M|) < 1 + tol
    if (!block.mixed) {
      const gain = (abs.lower + abs.upper) / 2;
      if (gain >= 1 + tol) out.push({ columns: cols, gain });
      continue;
    }
    const gain = growthRate(block, maxIter);
    if (gain >= 1 + tol) out.push({ columns: cols, gain });
  }
  return out;
}

/**
 * Loops that use exactly what they make, so they have no result: a column that uses all of its own
 * output, or a block of two or more columns with a loop factor of 1. Only blocks without a `skip`
 * column are looked at: the solver itself reports the others. Loops with credits aren't
 * recognised here.
 */
export function balancedLoops(
  a: Csc,
  skip: ReadonlySet<number>,
  options: LoopCheckOptions = {},
): number[][] {
  const tol = options.tolerance ?? 1e-9;
  const { blockOf, count } = options.structure ?? blockStructure(a);
  const members: number[][] = Array.from({ length: count }, () => []);
  for (let v = 0; v < a.cols; v++) if (!skip.has(v)) members[blockOf[v]!]!.push(v);

  const colMax = columnMaxAbs(a);
  return members.filter((cols) => {
    if (cols.length === 0) return false;
    if (cols.length === 1) return isZeroNet(a, cols[0]!, colMax);
    const block = blockMatrix(a, cols, blockOf);
    // With a credit, |M| having a factor of 1 doesn't mean that M has.
    if (!block || block.values.some((v) => v < 0)) return false;
    const { lower, upper } = perronBracket(block, options.maxIterations ?? 2000);
    return Math.abs((lower + upper) / 2 - 1) < tol;
  });
}

/** Whether nothing is left of a column's output after its own use (the solver's criterion). */
function isZeroNet(a: Csc, j: number, colMax: Float64Array): boolean {
  let net = 0;
  for (let p = a.colPtr[j]!; p < a.colPtr[j + 1]!; p++) if (a.rowIdx[p] === j) net = a.values[p]!;
  return !(Math.abs(net) > SINGULAR_TOLERANCE * colMax[j]!);
}

/** Columns whose own use is larger than their output (net output below 0). */
export function selfConsumers(a: Csc): number[] {
  const out: number[] = [];
  for (let j = 0; j < a.cols; j++) {
    for (let p = a.colPtr[j]!; p < a.colPtr[j + 1]!; p++) {
      if (a.rowIdx[p] === j) {
        if (a.values[p]! < 0) out.push(j);
        break;
      }
    }
  }
  return out;
}

/** The iteration matrix M = O·D⁻¹ of one block, by local column (CSC-like lists). */
interface BlockMatrix {
  readonly size: number;
  readonly colPtr: Int32Array;
  readonly rowIdx: Int32Array;
  readonly values: Float64Array;
  /** Whether M has entries of both signs (credits, or a negative net output, in the loop). */
  readonly mixed: boolean;
}

function blockMatrix(
  a: Csc,
  cols: readonly number[],
  blockOf: Int32Array,
): BlockMatrix | undefined {
  const local = new Map<number, number>();
  cols.forEach((c, i) => local.set(c, i));
  const block = blockOf[cols[0]!]!;
  const colPtr = new Int32Array(cols.length + 1);
  const rows: number[] = [];
  const vals: number[] = [];
  let neg = false;
  let pos = false;
  for (let j = 0; j < cols.length; j++) {
    const c = cols[j]!;
    let diag = 0;
    for (let p = a.colPtr[c]!; p < a.colPtr[c + 1]!; p++) {
      if (a.rowIdx[p] === c) diag = a.values[p]!;
    }
    if (diag === 0) return undefined;
    for (let p = a.colPtr[c]!; p < a.colPtr[c + 1]!; p++) {
      const r = a.rowIdx[p]!;
      if (r === c || blockOf[r] !== block) continue;
      const v = -a.values[p]! / diag;
      rows.push(local.get(r)!);
      vals.push(v);
      if (v < 0) neg = true;
      else if (v > 0) pos = true;
    }
    colPtr[j + 1] = rows.length;
  }
  return {
    size: cols.length,
    colPtr,
    rowIdx: Int32Array.from(rows),
    values: Float64Array.from(vals),
    mixed: neg && pos,
  };
}

/** y = M·x for a block (or |M|·x when `abs`). */
function multiply(m: BlockMatrix, x: Float64Array, abs: boolean): Float64Array {
  const y = new Float64Array(m.size);
  for (let j = 0; j < m.size; j++) {
    const xj = x[j]!;
    if (xj === 0) continue;
    for (let p = m.colPtr[j]!; p < m.colPtr[j + 1]!; p++) {
      const v = m.values[p]!;
      y[m.rowIdx[p]!]! += (abs ? Math.abs(v) : v) * xj;
    }
  }
  return y;
}

/**
 * Collatz–Wielandt bracket of ρ(|M|) for an irreducible block, iterating on |M| + I so the
 * bracket also tightens for periodic loops.
 */
function perronBracket(m: BlockMatrix, maxIter: number): { lower: number; upper: number } {
  let x: Float64Array = new Float64Array(m.size).fill(1);
  let lower = 0;
  let upper = Infinity;
  for (let k = 0; k < maxIter; k++) {
    const nx = multiply(m, x, true);
    let lo = Infinity;
    let hi = 0;
    let norm = 0;
    for (let i = 0; i < m.size; i++) {
      const y = nx[i]! + x[i]!; // (|M| + I)·x
      const r = y / x[i]!;
      if (r < lo) lo = r;
      if (r > hi) hi = r;
      nx[i] = y;
      if (y > norm) norm = y;
    }
    lower = Math.max(lower, lo - 1);
    upper = Math.min(upper, hi - 1);
    // Converging loops (the usual case) stop as soon as they're shown to converge; a divergent
    // one is tightened further, so the message can name its gain.
    if (upper < 1 || upper - lower < 1e-12 * Math.max(1, upper)) break;
    for (let i = 0; i < m.size; i++) nx[i] = nx[i]! / norm;
    x = nx;
  }
  return { lower, upper };
}

/** ρ(M) from the growth of ‖Mᵏx‖ (any signs; complex dominant eigenvalues average out). */
function growthRate(m: BlockMatrix, maxIter: number): number {
  // A start vector with no special structure, so it isn't orthogonal to the dominant eigenvector.
  let x: Float64Array = new Float64Array(m.size);
  for (let i = 0; i < m.size; i++) x[i] = 1 + ((i * 7919) % 101) / 101;
  const burnIn = Math.min(200, Math.floor(maxIter / 4));
  let logSum = 0;
  let counted = 0;
  for (let k = 0; k < maxIter; k++) {
    const y = multiply(m, x, false);
    let norm = 0;
    for (let i = 0; i < m.size; i++) norm = Math.max(norm, Math.abs(y[i]!));
    if (norm === 0) return 0;
    if (k >= burnIn) {
      logSum += Math.log(norm);
      counted++;
    }
    for (let i = 0; i < m.size; i++) y[i] = y[i]! / norm;
    x = y;
  }
  return Math.exp(logSum / counted);
}
