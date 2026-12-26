import type { Compartment } from './compartments';
import type { FlowRef } from './reference';

export interface CharacterizationFactor {
  readonly compartment: Compartment;
  /** Always explicit; `(unspecified)` drives the sub-compartment fallback. */
  readonly subCompartment: string;
  readonly substance: string;
  /** Informational only; substances are matched by name and compartment. */
  readonly cas?: string;
  /** The factor as written in the file, per `unit`. */
  readonly value: number;
  readonly unit: string;
  /** Open formats: the flow's UUID and published context. */
  readonly flow?: FlowRef;
  /** Regionalised factors (stored; v1 calculations use only global ones, see `isGlobalFactor`). */
  readonly location?: string;
}

/**
 * Whether a CF applies in a non-regionalised calculation: it has no location, or location `GLO`.
 * Regional factors (a country's acidification CF, AWARE's per-basin water CFs) are kept in the
 * method but not used in v1; a flow with only regional factors is not characterised.
 */
export function isGlobalFactor(cf: CharacterizationFactor): boolean {
  return cf.location === undefined || cf.location === '' || cf.location.toUpperCase() === 'GLO';
}

export interface ImpactCategory {
  readonly name: string;
  readonly unit: string;
  readonly factors: readonly CharacterizationFactor[];
}

export interface DamageFactor {
  readonly impactCategory: string;
  readonly factor: number;
  /** Display text such as `DALY / DALY`. */
  readonly unitRatio?: string;
}

export interface DamageCategory {
  readonly name: string;
  readonly unit: string;
  readonly factors: readonly DamageFactor[];
}

const nameKey = (name: string): string => name.trim().toLowerCase();

/**
 * The damage category that counts an impact category, as an index into the list. An impact category
 * counts in one damage category only, the last one that lists it (B25, B27). Undefined when none
 * lists it.
 */
export function countingDamageCategory(
  damageCategories: readonly { readonly factors: readonly { readonly impactCategory: string }[] }[],
): (impactCategory: string) => number | undefined {
  const last = new Map<string, number>();
  damageCategories.forEach((d, i) => {
    for (const f of d.factors) last.set(nameKey(f.impactCategory), i);
  });
  return (impactCategory) => last.get(nameKey(impactCategory));
}

export interface NwValue {
  readonly category: string;
  readonly value: number;
}

/** A normalisation-weighting set; normalisation values are stored as in the file (1/N). */
export interface NwSet {
  readonly name: string;
  /** Damage categories when the method uses damage assessment, else impact categories. */
  readonly level: 'damage' | 'impact';
  readonly normalization: readonly NwValue[];
  readonly weighting: readonly NwValue[];
}

export interface Method {
  readonly name: string;
  /** Open formats: the data set's version, e.g. `00.00.037`. */
  readonly version?: string;
  readonly comment?: string;
  /** Method group (CSV only). */
  readonly category?: string;
  readonly useDamage: boolean;
  readonly useNormalization: boolean;
  readonly useWeighting: boolean;
  readonly useAddition: boolean;
  readonly weightingUnit?: string;
  readonly impactCategories: readonly ImpactCategory[];
  readonly damageCategories: readonly DamageCategory[];
  readonly nwSets: readonly NwSet[];
}
