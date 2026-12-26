import { UNSPECIFIED } from '../../model/compartments';
import {
  countingDamageCategory,
  isGlobalFactor,
  type Method,
  type NwSet,
  type NwValue,
} from '../../model';
import { factorPerReferenceUnit, type UnitTable } from '../../model/units';
import type { FlowKey } from '../types';
import type { CompiledMethod, ImpactSteps, Indicator } from './types';

interface IndexedCf {
  readonly value: number;
  /** Reference unit the value is expressed per. */
  readonly unit: string;
}

const norm = (s: string): string => s.trim().toLowerCase();
const cfKey = (compartment: string, sub: string, substance: string): string =>
  `${compartment}\t${norm(sub)}\t${norm(substance)}`;
const UNSPEC = norm(UNSPECIFIED);

/** Values of an NW list by category name (trimmed, case-insensitive); the first entry wins. */
function nwLookup(values: readonly NwValue[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const v of values) {
    const k = norm(v.category);
    if (!map.has(k)) map.set(k, v.value);
  }
  return map;
}

function findNwSet(method: Method, name: string): NwSet {
  const wanted = norm(name);
  const set = method.nwSets.find((s) => norm(s.name) === wanted);
  if (!set) {
    const available = method.nwSets.map((s) => `"${s.name}"`).join(', ') || '(none)';
    throw new Error(
      `Method "${method.name}" has no normalisation-weighting set "${name}"; available: ${available}`,
    );
  }
  return set;
}

/**
 * Prepares a method for calculation. CFs are converted to per reference unit. Only global CFs are
 * used (`isGlobalFactor`: no location or `GLO`); when one impact category lists the same
 * (compartment, sub-compartment, substance) twice, the first global row is kept. A flow without a
 * factor for its own sub-compartment takes the `(unspecified)` one, raw materials included; never
 * the other way round.
 */
export function compileMethod(
  method: Method,
  units: UnitTable,
  nwSetName?: string,
): CompiledMethod {
  const impactCategories: Indicator[] = method.impactCategories.map((c) => ({
    name: c.name,
    unit: c.unit,
  }));
  const indexes = method.impactCategories.map((cat) => {
    const index = new Map<string, IndexedCf>();
    for (const cf of cat.factors) {
      if (!isGlobalFactor(cf)) continue;
      const key = cfKey(cf.compartment, cf.subCompartment, cf.substance);
      if (index.has(key)) continue;
      index.set(key, factorPerReferenceUnit(cf.value, cf.unit, units));
    }
    return index;
  });
  const nCat = impactCategories.length;

  // Damage: d = Σ factor × h_c, matched to impact categories by name. An impact category counts
  // only in the last damage category that lists it (B25, B27).
  const useDamage = method.useDamage;
  const impactByName = new Map<string, number>();
  method.impactCategories.forEach((c, i) => {
    if (!impactByName.has(norm(c.name))) impactByName.set(norm(c.name), i);
  });
  const countedIn = countingDamageCategory(method.damageCategories);
  const damageCategories: Indicator[] = useDamage
    ? method.damageCategories.map((d) => ({ name: d.name, unit: d.unit }))
    : [];
  const damageTerms: { impact: number; factor: number }[][] = useDamage
    ? method.damageCategories.map((d, k) =>
        d.factors.flatMap((f) => {
          const impact = impactByName.get(norm(f.impactCategory));
          if (impact === undefined) {
            throw new Error(
              `Damage category "${d.name}" of method "${method.name}" names unknown impact category "${f.impactCategory}"`,
            );
          }
          return countedIn(f.impactCategory) === k ? [{ impact, factor: f.factor }] : [];
        }),
      )
    : [];

  const nwSet = nwSetName === undefined ? undefined : findNwSet(method, nwSetName);
  const nwCategories: Indicator[] = nwSet ? (useDamage ? damageCategories : impactCategories) : [];
  const normValues = nwSet ? nwLookup(nwSet.normalization) : new Map<string, number>();
  const weightValues = nwSet ? nwLookup(nwSet.weighting) : new Map<string, number>();
  const nwNorm = nwCategories.map((c) => normValues.get(norm(c.name)) ?? 0);
  const nwWeight = nwCategories.map((c) => weightValues.get(norm(c.name)) ?? 0);
  const weightingUnit = method.weightingUnit;

  function lookup(
    index: Map<string, IndexedCf>,
    flow: FlowKey,
    sub: string,
  ): IndexedCf | undefined {
    const cf = index.get(cfKey(flow.compartment, sub, flow.substance));
    return cf && cf.unit === flow.unit ? cf : undefined;
  }

  return {
    method,
    ...(nwSet ? { nwSet } : {}),
    impactCategories,
    damageCategories,
    nwCategories,
    ...(weightingUnit !== undefined ? { weightingUnit } : {}),

    factorsFor(flow) {
      const out = new Float64Array(nCat);
      let found = false;
      for (let i = 0; i < nCat; i++) {
        const index = indexes[i]!;
        const cf = lookup(index, flow, flow.subCompartment) ?? lookup(index, flow, UNSPEC);
        if (cf) {
          out[i] = cf.value;
          found = true;
        }
      }
      return found ? out : undefined;
    },

    assess(h): ImpactSteps {
      const x = useDamage
        ? Float64Array.from(damageTerms, (terms) =>
            terms.reduce((s, t) => s + t.factor * (h[t.impact] ?? 0), 0),
          )
        : h;
      const normalization =
        nwSet && method.useNormalization
          ? Float64Array.from(x.subarray(0, nwCategories.length), (v, k) => v * nwNorm[k]!)
          : undefined;
      const weightInput = normalization ?? x;
      const weighting =
        nwSet && method.useWeighting
          ? Float64Array.from(
              { length: nwCategories.length },
              (_, k) => nwWeight[k]! * (weightInput[k] ?? 0),
            )
          : undefined;
      let singleScore: number | undefined;
      if (weighting && method.useAddition) {
        singleScore = 0;
        for (const w of weighting) singleScore += w;
      }
      return {
        characterization: h,
        ...(useDamage ? { damage: x } : {}),
        ...(normalization ? { normalization } : {}),
        ...(weighting ? { weighting } : {}),
        ...(singleScore !== undefined ? { singleScore } : {}),
      };
    },
  };
}
