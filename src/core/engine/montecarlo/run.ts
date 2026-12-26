import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { CalculationSetup, Method } from '../../model';
import { calculate } from '../calculate';
import type { LcaModel } from '../model';
import type { SparseSolver } from '../solver/types';
import type { CompileStages } from '../stages/types';
import {
  indicatorLayout,
  indicatorValues,
  simulateRun,
  type IndicatorInfo,
  type RunOutcome,
  type SimulationData,
} from './simulate';
import type { WorkerInput, WorkerOutput } from './worker';

export interface MonteCarloInput {
  readonly model: LcaModel;
  readonly setup: CalculationSetup;
  readonly method: Method | undefined;
  /** Used by the in-process runner (and by the deterministic reference run). */
  readonly compileStages?: CompileStages;
  /**
   * Worker runner only: load `compileStages` from `../stages` inside each worker (a function can't
   * be sent to a thread). Untested until the stages module exists.
   */
  readonly useStages?: boolean;
}

export interface MonteCarloOptions {
  readonly runs: number;
  readonly seed: number;
  /** Worker threads; 0 (default) runs in-process. */
  readonly workers?: number;
  /** In-process only: a solver can't be sent to a worker, which uses the TypeScript solver. */
  readonly solver?: SparseSolver;
  /** Result column to summarise (default 0: Total in Analyze, first product in Compare). */
  readonly column?: number;
  /** Keep every successful run's value per indicator (`MonteCarloIndicator.samples`). */
  readonly keepSamples?: boolean;
}

export interface MonteCarloStats {
  readonly mean: number;
  /** Sample standard deviation (n - 1). */
  readonly sd: number;
  /** sd / |mean|; 0 when the mean is 0. */
  readonly cv: number;
  readonly median: number;
  readonly p2_5: number;
  readonly p97_5: number;
  readonly min: number;
  readonly max: number;
}

export interface MonteCarloIndicator extends IndicatorInfo {
  /** The non-sampled calculation's value. */
  readonly deterministic: number;
  readonly stats: MonteCarloStats;
  /** Successful runs' values in run order; only with `keepSamples`. */
  readonly samples?: Float64Array;
}

export interface MonteCarloResult {
  /** Runs requested. */
  readonly runs: number;
  /** Runs that produced values. */
  readonly succeeded: number;
  readonly failed: { readonly count: number; readonly firstError?: string };
  readonly seed: number;
  /** Name of the summarised result column. */
  readonly column: string;
  readonly indicators: readonly MonteCarloIndicator[];
}

/** Statistics of a sample (linear-interpolated percentiles; NaN when empty). */
export function summarize(values: ArrayLike<number>): MonteCarloStats {
  const n = values.length;
  if (n === 0) {
    const nan = Number.NaN;
    return { mean: nan, sd: nan, cv: nan, median: nan, p2_5: nan, p97_5: nan, min: nan, max: nan };
  }
  const sorted = Float64Array.from(values).sort();
  let sum = 0;
  for (let i = 0; i < n; i++) sum += sorted[i]!;
  const mean = sum / n;
  let ss = 0;
  for (let i = 0; i < n; i++) ss += (sorted[i]! - mean) ** 2;
  const sd = n > 1 ? Math.sqrt(ss / (n - 1)) : 0;
  const pct = (p: number): number => {
    const pos = p * (n - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(lo + 1, n - 1);
    return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
  };
  return {
    mean,
    sd,
    cv: mean === 0 ? 0 : sd / Math.abs(mean),
    median: pct(0.5),
    p2_5: pct(0.025),
    p97_5: pct(0.975),
    min: sorted[0]!,
    max: sorted[n - 1]!,
  };
}

/**
 * Where the worker script lives. Works under Vitest and tsx (both give CJS-style `__dirname`).
 * Bundling the worker for the packaged Electron app is a later phase: it needs a built .js file
 * next to the main bundle instead of a TypeScript file loaded through tsx.
 */
/**
 * tsx's loader as an absolute URL, resolved from this module, so workers start whatever the
 * process's working directory is (`--import tsx` resolves from the cwd).
 */
function tsxLoader(): string {
  return pathToFileURL(createRequire(__filename).resolve('tsx')).href;
}

function workerPath(): string {
  return path.join(__dirname, 'worker.ts');
}

function runWorker(data: WorkerInput): Promise<RunOutcome[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath(), {
      execArgv: ['--import', tsxLoader()],
      workerData: data,
    });
    let settled = false;
    worker.once('message', (msg: WorkerOutput) => {
      settled = true;
      if (msg.fatal) reject(new Error(`Monte Carlo worker failed: ${msg.fatal}`));
      else resolve(msg.outcomes);
      void worker.terminate();
    });
    worker.once('error', (e) => {
      settled = true;
      reject(e instanceof Error ? e : new Error(String(e)));
    });
    worker.once('exit', (code) => {
      if (!settled) reject(new Error(`Monte Carlo worker exited with code ${code}`));
    });
  });
}

/**
 * Monte Carlo uncertainty analysis: runs `calculate` `runs` times with uncertain amounts and input
 * parameters drawn from per-run seeded streams, and summarises each indicator of the chosen result
 * column. Results depend only on `seed`, not on `workers`. A run that throws is counted in
 * `failed`; a failing deterministic reference run throws.
 */
export async function runMonteCarlo(
  input: MonteCarloInput,
  options: MonteCarloOptions,
): Promise<MonteCarloResult> {
  const { runs, seed, workers = 0, column = 0, keepSamples = false } = options;
  const data: SimulationData = { model: input.model, setup: input.setup, method: input.method };
  const extra = {
    ...(options.solver && { solver: options.solver }),
    ...(input.compileStages && { compileStages: input.compileStages }),
    keepZeroInputs: true,
  };

  // Deterministic reference: gives the indicator layout and the non-sampled values.
  const reference = calculate(input.model, input.setup, input.method, extra);
  const layout = indicatorLayout(reference, column);
  const refValues = indicatorValues(reference, column);

  let outcomes: RunOutcome[];
  if (workers > 0 && runs > 0) {
    const n = Math.min(workers, runs);
    const base = Math.floor(runs / n);
    const rest = runs % n;
    const jobs: Promise<RunOutcome[]>[] = [];
    let start = 0;
    for (let w = 0; w < n; w++) {
      const end = start + base + (w < rest ? 1 : 0);
      jobs.push(
        runWorker({ ...data, seed, column, start, end, useStages: input.useStages ?? false }),
      );
      start = end;
    }
    outcomes = (await Promise.all(jobs)).flat();
  } else {
    outcomes = [];
    for (let run = 0; run < runs; run++) {
      outcomes.push(simulateRun(data, seed, run, column, extra));
    }
  }
  outcomes.sort((a, b) => a.run - b.run);

  const good = outcomes.filter((o) => o.values?.length === layout.length);
  const goodSet = new Set(good);
  const failed = outcomes.filter((o) => !goodSet.has(o));
  const firstError = failed.find((o) => o.error !== undefined)?.error;

  const indicators = layout.map((info, k): MonteCarloIndicator => {
    const samples = new Float64Array(good.length);
    good.forEach((o, i) => (samples[i] = o.values![k]!));
    return {
      ...info,
      deterministic: refValues[k]!,
      stats: summarize(samples),
      ...(keepSamples && { samples }),
    };
  });

  return {
    runs,
    succeeded: good.length,
    failed: { count: failed.length, ...(firstError !== undefined && { firstError }) },
    seed,
    column: reference.columns[column]?.name ?? '',
    indicators,
  };
}
