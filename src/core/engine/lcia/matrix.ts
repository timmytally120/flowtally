import { TripletBuilder } from '../solver/csc';
import type { FlowKey } from '../types';
import type { CharacterizationMatrix, CompiledMethod } from './types';

/**
 * C: impact categories × flows, built from `factorsFor`. `missing` lists the flows no category
 * characterises (the Checks table).
 */
export function characterizationMatrix(
  m: CompiledMethod,
  flows: readonly FlowKey[],
): CharacterizationMatrix {
  const b = new TripletBuilder(m.impactCategories.length, flows.length);
  const missing: number[] = [];
  flows.forEach((flow, j) => {
    const f = m.factorsFor(flow);
    if (!f) {
      missing.push(j);
      return;
    }
    f.forEach((v, i) => {
      if (v !== 0) b.add(i, j, v);
    });
  });
  return { matrix: b.toCsc(), missing };
}
