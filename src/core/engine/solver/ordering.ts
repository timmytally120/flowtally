/**
 * Fill-reducing ordering: a quotient-graph minimum-degree ordering using the approximate external
 * degree bound of Amestoy, Davis and Duff (approximate minimum degree), with element absorption
 * but WITHOUT supervariable detection or dense-row removal. Simpler than full AMD and a little
 * slower on very large blocks; quality is close for the sparsity of LCA technology matrices.
 *
 * The input is a symmetric pattern in CSR form (`ptr`, `idx`) without self loops or duplicates.
 * Returns the elimination order (`order[k]` = node eliminated k-th).
 */
export function minimumDegreeOrder(n: number, ptr: Int32Array, idx: Int32Array): Int32Array {
  const order = new Int32Array(n);
  if (n === 0) return order;
  const varAdj: number[][] = new Array<number[]>(n);
  const varElem: number[][] = new Array<number[]>(n);
  const elemVars: number[][] = new Array<number[]>(n);
  const elemLen = new Int32Array(n);
  const elemAlive = new Uint8Array(n);
  const alive = new Uint8Array(n).fill(1);
  const deg = new Int32Array(n);
  const head = new Int32Array(n + 1).fill(-1);
  const next = new Int32Array(n);
  const prev = new Int32Array(n);
  const mark = new Int32Array(n).fill(-1);
  const wStamp = new Int32Array(n).fill(-1);
  const w = new Int32Array(n);

  const insert = (i: number, d: number): void => {
    const h = head[d]!;
    next[i] = h;
    prev[i] = -1;
    if (h >= 0) prev[h] = i;
    head[d] = i;
  };
  const remove = (i: number): void => {
    const pv = prev[i]!;
    const nx = next[i]!;
    if (pv >= 0) next[pv] = nx;
    else head[deg[i]!] = nx;
    if (nx >= 0) prev[nx] = pv;
  };

  for (let i = 0; i < n; i++) {
    varAdj[i] = Array.from(idx.subarray(ptr[i], ptr[i + 1]));
    varElem[i] = [];
    elemVars[i] = [];
    deg[i] = ptr[i + 1]! - ptr[i]!;
    insert(i, deg[i]!);
  }

  let minDeg = 0;
  for (let k = 0; k < n; k++) {
    while (head[minDeg]! < 0) minDeg++;
    const p = head[minDeg]!;
    remove(p);
    alive[p] = 0;
    order[k] = p;

    // Lp = (A_p ∪ ⋃ L_e over e in E_p) \ {p}, restricted to live variables.
    const lp: number[] = [];
    mark[p] = k;
    for (const v of varAdj[p]!) {
      if (alive[v] && mark[v] !== k) {
        mark[v] = k;
        lp.push(v);
      }
    }
    for (const e of varElem[p]!) {
      if (!elemAlive[e]) continue;
      for (const v of elemVars[e]!) {
        if (alive[v] && mark[v] !== k) {
          mark[v] = k;
          lp.push(v);
        }
      }
      elemAlive[e] = 0; // absorbed into the new element p
      elemVars[e] = [];
    }
    varAdj[p] = [];
    varElem[p] = [];

    // w[e] = |L_e \ Lp| for every live element touching Lp.
    for (const i of lp) {
      remove(i);
      for (const e of varElem[i]!) {
        if (!elemAlive[e]) continue;
        if (wStamp[e] !== k) {
          wStamp[e] = k;
          w[e] = elemLen[e]!;
        }
        w[e]!--;
      }
    }

    const remaining = n - k - 1;
    const lpExt = lp.length - 1;
    for (const i of lp) {
      const na: number[] = [];
      for (const v of varAdj[i]!) if (alive[v] && mark[v] !== k) na.push(v);
      const ne: number[] = [];
      let sumE = 0;
      for (const e of varElem[i]!) {
        if (!elemAlive[e]) continue;
        if (w[e] === 0) {
          elemAlive[e] = 0; // aggressive absorption: L_e ⊆ Lp
          elemVars[e] = [];
        } else {
          ne.push(e);
          sumE += w[e]!;
        }
      }
      ne.push(p);
      const d = Math.max(0, Math.min(remaining - 1, deg[i]! + lpExt, na.length + lpExt + sumE));
      varAdj[i] = na;
      varElem[i] = ne;
      deg[i] = d;
      insert(i, d);
      if (d < minDeg) minDeg = d;
    }
    elemVars[p] = lp;
    elemLen[p] = lp.length;
    elemAlive[p] = lp.length > 0 ? 1 : 0;
  }
  return order;
}
