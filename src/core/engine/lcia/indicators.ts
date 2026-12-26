import type { CompiledMethod, Indicator } from './types';

/**
 * The Indicator list for contributions besides the plain amounts, in order (B22, B25): by substance
 * (Inventory tab) and by process (Process contribution, Network, Tree).
 */
export const INDICATOR_STEPS = [
  'Characterization',
  'Damage assessment',
  'Normalization',
  'Weighting',
  'Single score',
] as const;
export type IndicatorStepName = (typeof INDICATOR_STEPS)[number];

/** What a contribution is measured in. A category name alone isn't enough: steps share them. */
export interface IndicatorChoice {
  readonly step: IndicatorStepName;
  /** One of `indicatorCategories` (default: the first). Single score has none. */
  readonly category?: string;
}

/** An `IndicatorChoice` of one method. Its name is the category's, or `Single score`. */
export interface ResolvedIndicator extends Indicator {
  readonly step: IndicatorStepName;
  readonly category?: string;
  /**
   * The indicator's value for characterised results (one per impact category). Every step is
   * linear, so the values of parts (substances, processes) add up to the value of the whole.
   */
  readonly valueFor: (characterization: Float64Array) => number;
}

/** Repeated names get ` (2)`, ` (3)`…: a choice names its category, and imports allow repeats. */
function distinct(list: readonly Indicator[]): readonly Indicator[] {
  const taken = new Set(list.map((c) => c.name));
  if (taken.size === list.length) return list;
  const seen = new Set<string>();
  return list.map((c) => {
    let name = c.name;
    for (let n = 2; seen.has(name); n++) {
      const next = `${c.name} (${n})`;
      if (!taken.has(next)) name = next;
    }
    seen.add(name);
    return { ...c, name };
  });
}

/**
 * The categories `step` offers, with the unit their values have at that step: impact categories for
 * Characterization, damage categories for Damage assessment, the method's normalisation-weighting
 * rows (damage categories when it has them) for Normalization (no unit) and Weighting, none for
 * Single score.
 */
export function indicatorCategories(
  m: CompiledMethod,
  step: IndicatorStepName,
): readonly Indicator[] {
  switch (step) {
    case 'Characterization':
      return distinct(m.impactCategories);
    case 'Damage assessment':
      return distinct(m.damageCategories);
    case 'Normalization':
      return m.method.useNormalization
        ? distinct(m.nwCategories).map((c) => ({ ...c, unit: '' }))
        : [];
    case 'Weighting':
      return m.method.useWeighting
        ? distinct(m.nwCategories).map((c) => ({ ...c, unit: m.weightingUnit ?? '' }))
        : [];
    case 'Single score':
      return [];
  }
}

/** Whether the method gives `step` at all (the lists offer only these). */
export function hasIndicatorStep(m: CompiledMethod, step: IndicatorStepName): boolean {
  if (step === 'Single score') {
    return m.method.useWeighting && m.method.useAddition && m.nwCategories.length > 0;
  }
  return indicatorCategories(m, step).length > 0;
}

/** The single score when the method has one, otherwise the first impact category. */
export function defaultIndicator(m: CompiledMethod): IndicatorChoice {
  return { step: hasIndicatorStep(m, 'Single score') ? 'Single score' : 'Characterization' };
}

/** Looks a choice up in the method; throws when the method doesn't give that step or category. */
export function resolveIndicator(m: CompiledMethod, choice: IndicatorChoice): ResolvedIndicator {
  const { step } = choice;
  if (!INDICATOR_STEPS.includes(step)) throw new Error(`Unknown indicator "${String(step)}"`);
  if (!hasIndicatorStep(m, step)) throw new Error(`The method has no ${step.toLowerCase()}`);
  if (step === 'Single score') {
    return {
      step,
      name: step,
      unit: m.weightingUnit ?? '',
      valueFor: (h) => m.assess(h).singleScore ?? 0,
    };
  }
  const categories = indicatorCategories(m, step);
  const index =
    choice.category === undefined ? 0 : categories.findIndex((c) => c.name === choice.category);
  const found = categories[index];
  if (!found) throw new Error(`Unknown ${step.toLowerCase()} category "${choice.category}"`);
  const valueFor = (h: Float64Array): number => {
    if (step === 'Characterization') return h[index]!;
    const s = m.assess(h);
    if (step === 'Damage assessment') return s.damage?.[index] ?? 0;
    if (step === 'Normalization') return s.normalization?.[index] ?? 0;
    return s.weighting?.[index] ?? 0;
  };
  return { step, category: found.name, name: found.name, unit: found.unit, valueFor };
}
