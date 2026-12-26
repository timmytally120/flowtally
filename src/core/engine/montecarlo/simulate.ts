import type { CalculationSetup, Method } from '../../model';
import { calculate, type CalculationResult } from '../calculate';
import type { LcaModel } from '../model';
import type { SparseSolver } from '../solver/types';
import type { CompileStages } from '../stages/types';
import { createRng } from './random';
import { createSampler } from './sample';

/** Which result step an indicator belongs to. */
export type IndicatorStep =
  'characterization' | 'damage' | 'normalization' | 'weighting' | 'singleScore';

/** One entry of the per-run vector. */
export interface IndicatorInfo {
  readonly step: IndicatorStep;
  readonly name: string;
  readonly unit: string;
}

/** The plain-data part of a Monte Carlo input: what can be sent to a worker. */
export interface SimulationData {
  readonly model: LcaModel;
  readonly setup: CalculationSetup;
  readonly method: Method | undefined;
}

/** Names and units of the indicators in a result's column, in vector order. */
export function indicatorLayout(result: CalculationResult, column: number): IndicatorInfo[] {
  const impacts = result.columns[column]?.impacts;
  const m = result.method;
  if (!impacts || !m) return [];
  const out: IndicatorInfo[] = [];
  const add = (step: IndicatorStep, list: readonly { name: string; unit: string }[]) =>
    list.forEach((c) => out.push({ step, name: c.name, unit: c.unit }));
  add('characterization', m.impactCategories);
  if (impacts.damage) add('damage', m.damageCategories);
  if (impacts.normalization)
    add(
      'normalization',
      m.nwCategories.map((c) => ({ ...c, unit: '' })),
    );
  if (impacts.weighting) {
    add(
      'weighting',
      m.nwCategories.map((c) => ({ ...c, unit: m.weightingUnit ?? '' })),
    );
  }
  if (impacts.singleScore !== undefined) {
    out.push({ step: 'singleScore', name: 'Single score', unit: m.weightingUnit ?? '' });
  }
  return out;
}

/** The indicator values of a result column, in `indicatorLayout` order. */
export function indicatorValues(result: CalculationResult, column: number): Float64Array {
  const impacts = result.columns[column]?.impacts;
  if (!impacts) return new Float64Array(0);
  const parts: ArrayLike<number>[] = [impacts.characterization];
  if (impacts.damage) parts.push(impacts.damage);
  if (impacts.normalization) parts.push(impacts.normalization);
  if (impacts.weighting) parts.push(impacts.weighting);
  if (impacts.singleScore !== undefined) parts.push([impacts.singleScore]);
  const out = new Float64Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    for (let i = 0; i < p.length; i++) out[at++] = p[i]!;
  }
  return out;
}

/** The outcome of one run: its indicator vector, or the error message when it threw. */
export interface RunOutcome {
  readonly run: number;
  readonly values?: Float64Array;
  readonly error?: string;
}

/** Runs one sampled calculation with the stream of (`seed`, `run`). Never throws. */
export function simulateRun(
  data: SimulationData,
  seed: number,
  run: number,
  column: number,
  extra: { solver?: SparseSolver; compileStages?: CompileStages } = {},
): RunOutcome {
  try {
    const sample = createSampler(createRng(seed, run));
    const result = calculate(data.model, data.setup, data.method, {
      sample,
      // Analyze breakdown columns and per-activity impacts aren't needed for the Total or a Compare
      // column.
      totalOnly: column === 0 || data.setup.calculation === 'compare',
      keepZeroInputs: true,
      ...(extra.solver && { solver: extra.solver }),
      ...(extra.compileStages && { compileStages: extra.compileStages }),
    });
    return { run, values: indicatorValues(result, column) };
  } catch (e) {
    return { run, error: e instanceof Error ? e.message : String(e) };
  }
}
