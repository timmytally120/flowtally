import { SingularMatrixError } from './types';

/** Sparse LU of one block: `P·C = L·U`, L unit-lower and U upper, both stored by column. */
export interface SparseLu {
  readonly m: number;
  /** Row → pivot step. */
  readonly pinv: Int32Array;
  readonly lp: Int32Array;
  /** Row indices are pivot steps (> the column). */
  readonly li: Int32Array;
  readonly lx: Float64Array;
  readonly up: Int32Array;
  /** Row indices are pivot steps (< the column), unsorted. */
  readonly ui: Int32Array;
  readonly ux: Float64Array;
  readonly udiag: Float64Array;
}

/**
 * Left-looking sparse LU (Gilbert and Peierls): each column is computed by a sparse triangular
 * solve against the columns of L found so far, whose nonzero pattern comes from a depth-first
 * search. Pivoting is by threshold: the diagonal is kept when it is at least `threshold` times
 * the largest candidate, otherwise the largest candidate is used. `colTol[k]` is the smallest
 * acceptable pivot in column k; failing it throws `SingularMatrixError(k)`.
 */
export function gilbertPeierlsFactor(
  m: number,
  cp: Int32Array,
  ci: Int32Array,
  cx: Float64Array,
  colTol: Float64Array,
  threshold: number,
): SparseLu {
  const pinv = new Int32Array(m).fill(-1);
  const lp = new Int32Array(m + 1);
  const up = new Int32Array(m + 1);
  const cap0 = Math.max(16, cp[m]! * 2);
  let li = new Int32Array(cap0);
  let lx = new Float64Array(cap0);
  let ui = new Int32Array(cap0);
  let ux = new Float64Array(cap0);
  let lnz = 0;
  let unz = 0;
  const udiag = new Float64Array(m);
  const x = new Float64Array(m);
  const mark = new Int32Array(m).fill(-1);
  const stack = new Int32Array(m);
  const pstack = new Int32Array(m);
  const topo = new Int32Array(m);

  for (let k = 0; k < m; k++) {
    let top = m;
    for (let p = cp[k]!; p < cp[k + 1]!; p++) {
      const i = ci[p]!;
      x[i] = cx[p]!;
      if (mark[i] === k) continue;
      // Iterative depth-first search over the graph of L; reverse post-order is topological.
      let sp = 0;
      stack[0] = i;
      mark[i] = k;
      pstack[0] = pinv[i]! >= 0 ? lp[pinv[i]!]! : 0;
      while (sp >= 0) {
        const node = stack[sp]!;
        const j = pinv[node]!;
        const end = j >= 0 ? lp[j + 1]! : 0;
        let q = pstack[sp]!;
        let pushed = false;
        while (q < end) {
          const ch = li[q++]!;
          if (mark[ch] !== k) {
            mark[ch] = k;
            pstack[sp] = q;
            sp++;
            stack[sp] = ch;
            const jc = pinv[ch]!;
            pstack[sp] = jc >= 0 ? lp[jc]! : 0;
            pushed = true;
            break;
          }
        }
        if (!pushed) {
          sp--;
          top--;
          topo[top] = node;
        }
      }
    }

    // Numeric sparse triangular solve L·x = column k.
    for (let t = top; t < m; t++) {
      const node = topo[t]!;
      const j = pinv[node]!;
      if (j < 0) continue;
      const xi = x[node]!;
      if (xi === 0) continue;
      for (let q = lp[j]!; q < lp[j + 1]!; q++) x[li[q]!]! -= lx[q]! * xi;
    }

    // Threshold pivot among rows not yet pivotal.
    let best = -1;
    let bestAbs = 0;
    for (let t = top; t < m; t++) {
      const node = topo[t]!;
      if (pinv[node]! >= 0) continue;
      const v = Math.abs(x[node]!);
      if (v > bestAbs || best < 0) {
        bestAbs = v;
        best = node;
      }
    }
    if (best < 0 || !(bestAbs > colTol[k]!)) throw new SingularMatrixError(k);
    let prow = best;
    if (pinv[k]! < 0 && mark[k] === k) {
      const d = Math.abs(x[k]!);
      if (d >= threshold * bestAbs && d > colTol[k]!) prow = k;
    }
    const pivot = x[prow]!;

    const need = m - top;
    if (lnz + need > lx.length) {
      const cap = Math.max(lx.length * 2, lnz + need);
      const nli = new Int32Array(cap);
      nli.set(li.subarray(0, lnz));
      li = nli;
      const nlx = new Float64Array(cap);
      nlx.set(lx.subarray(0, lnz));
      lx = nlx;
    }
    if (unz + need > ux.length) {
      const cap = Math.max(ux.length * 2, unz + need);
      const nui = new Int32Array(cap);
      nui.set(ui.subarray(0, unz));
      ui = nui;
      const nux = new Float64Array(cap);
      nux.set(ux.subarray(0, unz));
      ux = nux;
    }
    for (let t = top; t < m; t++) {
      const node = topo[t]!;
      const j = pinv[node]!;
      if (j >= 0) {
        ui[unz] = j;
        ux[unz++] = x[node]!;
      } else if (node !== prow) {
        li[lnz] = node;
        lx[lnz++] = x[node]! / pivot;
      }
      x[node] = 0;
    }
    udiag[k] = pivot;
    pinv[prow] = k;
    up[k + 1] = unz;
    lp[k + 1] = lnz;
  }
  for (let q = 0; q < lnz; q++) li[q] = pinv[li[q]!]!;
  return { m, pinv, lp, li, lx, up, ui, ux, udiag };
}

/** Solves `C·y = v` in place in `v`; `w` is scratch of length m. */
export function sparseLuSolve(f: SparseLu, v: Float64Array, w: Float64Array): void {
  const { m, pinv, lp, li, lx, up, ui, ux, udiag } = f;
  for (let i = 0; i < m; i++) w[pinv[i]!] = v[i]!;
  for (let k = 0; k < m; k++) {
    const ck = w[k]!;
    if (ck === 0) continue;
    for (let q = lp[k]!; q < lp[k + 1]!; q++) w[li[q]!]! -= lx[q]! * ck;
  }
  for (let k = m - 1; k >= 0; k--) {
    const ck = w[k]! / udiag[k]!;
    w[k] = ck;
    if (ck === 0) continue;
    for (let q = up[k]!; q < up[k + 1]!; q++) w[ui[q]!]! -= ux[q]! * ck;
  }
  for (let i = 0; i < m; i++) v[i] = w[i]!;
}

/** Solves `Cᵀ·y = v` in place in `v`; `w` is scratch of length m. */
export function sparseLuSolveTransposed(f: SparseLu, v: Float64Array, w: Float64Array): void {
  const { m, pinv, lp, li, lx, up, ui, ux, udiag } = f;
  for (let k = 0; k < m; k++) {
    let s = v[k]!;
    for (let q = up[k]!; q < up[k + 1]!; q++) s -= ux[q]! * w[ui[q]!]!;
    w[k] = s / udiag[k]!;
  }
  for (let k = m - 1; k >= 0; k--) {
    let s = w[k]!;
    for (let q = lp[k]!; q < lp[k + 1]!; q++) s -= lx[q]! * w[li[q]!]!;
    w[k] = s;
  }
  for (let i = 0; i < m; i++) v[i] = w[pinv[i]!]!;
}
