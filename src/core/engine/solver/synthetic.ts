import { cscFromTriplets } from './csc';
import type { Csc } from './types';

export interface SyntheticOptions {
  n: number;
  /** Average number of inputs (off-diagonal entries) per column. */
  avgInputs?: number;
  /** Size of the one big strongly connected block. */
  bigScc?: number;
  seed: number;
}

/** Small deterministic PRNG (mulberry32), uniform in [0, 1). */
function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A reproducible ecoinvent-like technology matrix: unit diagonal; negative inputs mostly to
 * upstream processes (skewed to a few popular ones); one big strongly connected block and some
 * small 2-5 process loops; a few positive entries (avoided products). Column sums of |inputs|
 * stay below 0.5, so the matrix is strictly column diagonally dominant: non-singular and well
 * conditioned. Labels are shuffled so the triangular structure is not visible in the indices.
 */
export function generateLcaMatrix(options: SyntheticOptions): Csc {
  const { n, seed } = options;
  const avgInputs = options.avgInputs ?? 10;
  const bigScc = Math.min(n, options.bigScc ?? Math.round(n * 0.15));
  const rand = prng(seed);

  // Logical order: column j mostly takes inputs from rows i < j.
  const bigStart = Math.floor(n * 0.3);
  const bigEnd = bigScc >= 2 ? bigStart + bigScc : bigStart;
  const ring = new Map<number, number>(); // column -> ring input row
  if (bigScc >= 2) {
    for (let j = bigStart; j < bigEnd; j++) ring.set(j, j === bigStart ? bigEnd - 1 : j - 1);
  }
  const loops = Math.floor(n / 100);
  const stride = loops > 0 ? n / loops : n;
  for (let t = 0; t < loops; t++) {
    const len = 2 + Math.floor(rand() * 4);
    const s = Math.floor((t + 0.5) * stride);
    if (s + len > n || (s + len > bigStart && s < bigEnd)) continue;
    for (let i = 0; i < len; i++) ring.set(s + i, s + ((i + len - 1) % len));
  }

  const label = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = label[i]!;
    label[i] = label[j]!;
    label[j] = t;
  }

  const ri: number[] = [];
  const ci: number[] = [];
  const vi: number[] = [];
  const upstream = (limit: number): number => Math.floor(limit * rand() * rand());
  for (let j = 0; j < n; j++) {
    const inputs = new Map<number, number>();
    const forced = ring.get(j);
    if (forced !== undefined) inputs.set(forced, 1);
    const inBig = bigScc >= 2 && j >= bigStart && j < bigEnd;
    const k = Math.floor(rand() * 2 * avgInputs);
    for (let t = 0; t < k && j > 0; t++) {
      const row = inBig && t % 2 === 0 ? bigStart + Math.floor(rand() * bigScc) : upstream(j);
      if (row !== j) inputs.set(row, (inputs.get(row) ?? 0) + 0.05 + rand());
    }
    const total = 0.05 + 0.4 * rand();
    let sum = 0;
    for (const w of inputs.values()) sum += w;
    ri.push(label[j]!);
    ci.push(label[j]!);
    vi.push(1);
    const avoided = j > 0 && rand() < 0.02;
    const avoidedRow = avoided ? inputs.keys().next().value : undefined;
    for (const [row, w] of inputs) {
      const sign = row === avoidedRow ? 1 : -1;
      ri.push(label[row]!);
      ci.push(label[j]!);
      vi.push((sign * w * total) / sum);
    }
  }
  return cscFromTriplets(n, n, ri, ci, vi);
}
