import type { ProductRef } from '../../shared/dto';

/** How a product suggestion names what provides it: process, waste treatment, stage type, … */
export function productKindLabel(p: Pick<ProductRef, 'kind' | 'stageType'>): string {
  switch (p.kind) {
    case 'wasteTreatment':
      return 'waste treatment';
    case 'wasteScenario':
      return 'waste scenario';
    case 'stage':
      return p.stageType ?? 'stage';
    default:
      return 'process';
  }
}
