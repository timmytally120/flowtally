/**
 * Seeded pseudo-random numbers for Monte Carlo.
 *
 * Generator: xoshiro128** (Blackman and Vigna, 32-bit state), seeded through splitmix32 from a
 * hash of (seed, run index). Every run owns an independent stream, so a run can be reproduced on
 * its own and results don't depend on how runs are split across workers.
 */

/** A source of uniform numbers in (0, 1) and standard normal numbers. */
export interface Rng {
  /** Uniform in the open interval (0, 1). */
  uniform(): number;
  /** Standard normal (Box-Muller; the second value of each pair is cached). */
  normal(): number;
}

/** 32-bit finaliser (murmur3 fmix32). */
function fmix(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Splitmix32: next output and state of a counter-based mixer. */
function splitmix32(state: number): [number, number] {
  const s = (state + 0x9e3779b9) >>> 0;
  let z = s;
  z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
  z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
  return [(z ^ (z >>> 15)) >>> 0, s];
}

const rotl = (x: number, k: number): number => ((x << k) | (x >>> (32 - k))) >>> 0;

/** The stream of run `runIndex` under `seed` (any finite number; its integer part is used). */
export function createRng(seed: number, runIndex: number): Rng {
  const s = Math.trunc(seed);
  const lo = s >>> 0;
  const hi = Math.floor(s / 4294967296) >>> 0;
  let st = fmix(lo ^ fmix(hi ^ fmix((runIndex >>> 0) ^ 0xa5a5a5a5)));
  const state = new Uint32Array(4);
  for (let i = 0; i < 4; i++) {
    const [out, next] = splitmix32(st);
    state[i] = out;
    st = next;
  }
  if ((state[0]! | state[1]! | state[2]! | state[3]!) === 0) state[0] = 1;

  const next32 = (): number => {
    const s0 = state[0]!;
    const s1 = state[1]!;
    const s2 = state[2]! ^ s0;
    const s3 = state[3]! ^ s1;
    const result = Math.imul(rotl(Math.imul(s1, 5), 7), 9) >>> 0;
    const t = s1 << 9;
    state[1] = s1 ^ s2;
    state[0] = s0 ^ s3;
    state[2] = s2 ^ t;
    state[3] = rotl(s3, 11);
    return result;
  };

  const uniform = (): number => {
    // 53 random bits would need two draws; 32 bits plus a half step keeps the value in (0, 1).
    const hiBits = next32() >>> 5; // 27 bits
    const loBits = next32() >>> 6; // 26 bits
    return (hiBits * 67108864 + loBits + 0.5) / 9007199254740992;
  };

  let spare: number | undefined;
  const normal = (): number => {
    if (spare !== undefined) {
      const v = spare;
      spare = undefined;
      return v;
    }
    const u1 = uniform();
    const u2 = uniform();
    const r = Math.sqrt(-2 * Math.log(u1));
    spare = r * Math.sin(2 * Math.PI * u2);
    return r * Math.cos(2 * Math.PI * u2);
  };

  return { uniform, normal };
}
