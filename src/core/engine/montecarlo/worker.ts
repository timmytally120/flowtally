/**
 * Worker thread of the Monte Carlo runner: re-runs `calculate` for a contiguous range of run
 * indices and posts the outcomes back. Spawned by `run.ts` through tsx.
 */
import { parentPort, workerData } from 'node:worker_threads';
import type { CompileStages } from '../stages/types';
import { simulateRun, type RunOutcome, type SimulationData } from './simulate';

export interface WorkerInput extends SimulationData {
  readonly seed: number;
  readonly column: number;
  readonly start: number;
  readonly end: number;
  /** Load `compileStages` from `../stages` inside the worker. */
  readonly useStages: boolean;
}

export interface WorkerOutput {
  readonly outcomes: RunOutcome[];
  /** Set when the worker itself failed (e.g. the stages module is missing). */
  readonly fatal?: string;
}

async function main(): Promise<void> {
  const input = workerData as WorkerInput;
  let compileStages: CompileStages | undefined;
  if (input.useStages) {
    // Loaded lazily and by a computed path: the stages module is optional for this runner.
    const modulePath = '../stages';
    const mod = (await import(modulePath)) as { compileStages?: CompileStages };
    compileStages = mod.compileStages;
    if (!compileStages) throw new Error('../stages does not export compileStages');
  }
  const outcomes: RunOutcome[] = [];
  for (let run = input.start; run < input.end; run++) {
    outcomes.push(
      simulateRun(input, input.seed, run, input.column, {
        ...(compileStages && { compileStages }),
      }),
    );
  }
  const out: WorkerOutput = { outcomes };
  parentPort?.postMessage(out);
}

main().catch((e: unknown) => {
  const out: WorkerOutput = { outcomes: [], fatal: e instanceof Error ? e.message : String(e) };
  parentPort?.postMessage(out);
});
