/**
 * Benchmarks the sparse linear solvers on a synthetic ecoinvent-like technology matrix.
 *
 *   npx tsx scripts/bench-solver.ts [--n 20000] [--solvers ts,dense,eigen] [--rhs 100] [--seed 1]
 *
 * `eigen` is loaded from tools/eigen-bench/adapter.ts when that module exists. `dense` is skipped
 * above n = 3000 (O(n²) memory, O(n³) time).
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { cscMulVec, cscMulVecTransposed } from '../src/core/engine/solver/csc';
import {
  blockStructure,
  denseSolver,
  generateLcaMatrix,
  tsSolver,
} from '../src/core/engine/solver';
import type { Csc, Factorization, SparseSolver } from '../src/core/engine/solver/types';

const DENSE_MAX_N = 3000;

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1]! : fallback;
}

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function relResidual(a: Csc, x: Float64Array, b: Float64Array, transposed: boolean): number {
  const ax = transposed ? cscMulVecTransposed(a, x) : cscMulVec(a, x);
  let num = 0;
  let den = 0;
  for (let i = 0; i < b.length; i++) {
    num += (ax[i]! - b[i]!) ** 2;
    den += b[i]! ** 2;
  }
  return Math.sqrt(num / den);
}

const mb = (bytes: number): string => (bytes / 1048576).toFixed(0);
const ms = (v: number): string => v.toFixed(v < 10 ? 2 : 0);

async function loadSolver(name: string): Promise<SparseSolver | string> {
  if (name === 'ts') return tsSolver;
  if (name === 'dense') return denseSolver;
  if (name === 'eigen') {
    try {
      const file = path.resolve(__dirname, '../../tools/eigen-bench/adapter.ts');
      const mod = (await import(pathToFileURL(file).href)) as {
        createEigenSolver: () => Promise<SparseSolver>;
      };
      return await mod.createEigenSolver();
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }
  return `unknown solver "${name}"`;
}

function maybeGc(): void {
  (globalThis as { gc?: () => void }).gc?.();
}

async function main(): Promise<void> {
  const n = Number(arg('n', '20000'));
  const rhsCount = Number(arg('rhs', '100'));
  const seed = Number(arg('seed', '1'));
  const names = arg('solvers', 'ts,dense,eigen')
    .split(',')
    .map((s) => s.trim());

  const t0 = performance.now();
  const a = generateLcaMatrix({ n, seed });
  const { blockOf, count } = blockStructure(a);
  const sizes = new Int32Array(count);
  for (const b of blockOf) sizes[b]!++;
  let largest = 0;
  for (const s of sizes) largest = Math.max(largest, s);
  console.log(
    `Matrix: n = ${n}, nnz = ${a.colPtr[n]}, blocks = ${count}, largest SCC = ${largest}, ` +
      `generated in ${ms(performance.now() - t0)} ms (seed ${seed})`,
  );

  const rand = rng(seed + 1);
  const rhs = Array.from({ length: rhsCount }, () =>
    Float64Array.from({ length: n }, () => rand() + 0.1),
  );

  const rows: string[][] = [];
  for (const name of names) {
    if (name === 'dense' && n > DENSE_MAX_N) {
      console.log(`dense: skipped (n = ${n} > ${DENSE_MAX_N})`);
      continue;
    }
    const solver = await loadSolver(name);
    if (typeof solver === 'string') {
      console.log(`${name}: not available (${solver})`);
      continue;
    }
    maybeGc();
    const before = process.memoryUsage();
    let f: Factorization | undefined;
    try {
      const tf = performance.now();
      f = solver.factor(a);
      const factorMs = performance.now() - tf;
      const after = process.memoryUsage();

      const ts = performance.now();
      const x1 = f.solve(rhs[0] ?? new Float64Array(n).fill(1));
      const solveMs = performance.now() - ts;
      const b1 = rhs[0] ?? new Float64Array(n).fill(1);

      const tm = performance.now();
      for (const b of rhs) f.solve(b);
      const manyMs = performance.now() - tm;

      const tt = performance.now();
      const xt = f.solveTransposed(b1);
      const transMs = performance.now() - tt;

      const res = Math.max(relResidual(a, x1, b1, false), relResidual(a, xt, b1, true));
      rows.push([
        solver.name,
        ms(factorMs),
        ms(solveMs),
        `${ms(manyMs)} (${rhsCount})`,
        ms(transMs),
        mb(after.rss - before.rss),
        mb(after.heapUsed - before.heapUsed),
        res.toExponential(1),
      ]);
    } catch (e) {
      console.log(`${name}: failed (${e instanceof Error ? e.message : String(e)})`);
    } finally {
      f?.dispose?.();
    }
  }

  const header = [
    'solver',
    'factor ms',
    'solve ms',
    'many solves ms (count)',
    'solveT ms',
    'rss Δ MB',
    'heap Δ MB',
    'max rel residual',
  ];
  console.log('');
  console.log(`| ${header.join(' | ')} |`);
  console.log(`|${header.map(() => '---').join('|')}|`);
  for (const r of rows) console.log(`| ${r.join(' | ')} |`);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
