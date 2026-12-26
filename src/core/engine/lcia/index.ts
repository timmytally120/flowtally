export { compileMethod } from './compile';
export { characterizationMatrix } from './matrix';
export type { CharacterizationMatrix, CompiledMethod, ImpactSteps, Indicator } from './types';
export {
  defaultIndicator,
  hasIndicatorStep,
  INDICATOR_STEPS,
  indicatorCategories,
  resolveIndicator,
} from './indicators';
export type { IndicatorChoice, IndicatorStepName, ResolvedIndicator } from './indicators';
