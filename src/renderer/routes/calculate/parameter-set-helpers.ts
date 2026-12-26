import {
  parameterItemText,
  parameterRefKey,
  type CalculationSetup,
  type ParameterRef,
  type ParameterSets,
} from '../../../core/model';
import type { UsedParameterDto } from '../../../shared/dto';

/** Edits of a setup's parameter sets; each returns new sets. */

export const NO_SETS: ParameterSets = { parameters: [], sets: [] };

/** The setup with these sets; without parameters and sets it is a setup that has none. */
export function withParameterSets(s: CalculationSetup, sets: ParameterSets): CalculationSetup {
  if (sets.parameters.length + sets.sets.length > 0) return { ...s, parameterSets: sets };
  const copy: { -readonly [K in keyof CalculationSetup]: CalculationSetup[K] } = { ...s };
  delete copy.parameterSets;
  return copy;
}

/** Adds parameters; the sets there are get their stored values. */
export function addParameters(
  s: ParameterSets,
  chosen: readonly UsedParameterDto[],
): ParameterSets {
  const known = new Set(s.parameters.map(parameterRefKey));
  const added = chosen.filter((c) => !known.has(parameterRefKey(c.ref)));
  return {
    parameters: [...s.parameters, ...added.map((a) => a.ref)],
    sets: s.sets.map((x) => ({ ...x, values: [...x.values, ...added.map((a) => a.value)] })),
  };
}

export function removeParameter(s: ParameterSets, index: number): ParameterSets {
  const others = <T>(list: readonly T[]) => list.filter((_, i) => i !== index);
  return {
    parameters: others(s.parameters),
    sets: s.sets.map((x) => ({ ...x, values: others(x.values) })),
  };
}

/** The first set is the baseline; the others are numbered until they are named. */
export function nextSetName(s: ParameterSets): string {
  if (s.sets.length === 0) return 'Baseline';
  const used = new Set(s.sets.map((x) => x.name.trim().toLowerCase()));
  let n = s.sets.length + 1;
  while (used.has(`set ${n}`)) n++;
  return `Set ${n}`;
}

/** Adds a set with the stored values; `undefined` (not found, calculated) is left to fill in. */
export function addSet(s: ParameterSets, stored: readonly (number | undefined)[]): ParameterSets {
  const values = s.parameters.map((_, i) => stored[i] ?? Number.NaN);
  return { ...s, sets: [...s.sets, { name: nextSetName(s), values }] };
}

export function removeSet(s: ParameterSets, index: number): ParameterSets {
  return { ...s, sets: s.sets.filter((_, i) => i !== index) };
}

export function renameSet(s: ParameterSets, index: number, name: string): ParameterSets {
  return { ...s, sets: s.sets.map((x, i) => (i === index ? { ...x, name } : x)) };
}

export function setValue(
  s: ParameterSets,
  set: number,
  parameter: number,
  value: number,
): ParameterSets {
  return {
    ...s,
    sets: s.sets.map((x, i) =>
      i === set ? { ...x, values: x.values.map((v, k) => (k === parameter ? value : v)) } : x,
    ),
  };
}

/** Where a parameter is defined, in words: `Product stage PET bottle`, `Database`. */
export function levelText(r: ParameterRef): string {
  switch (r.level) {
    case 'database':
      return 'Database';
    case 'project':
      return `Project ${r.library ?? ''}`;
    case 'process':
      return `Process ${parameterItemText(r)}`;
    case 'stage':
      return `Product stage ${parameterItemText(r)}`;
  }
}

/** The found parameters that aren't chosen yet and hold every word of `text`. */
export function parameterChoices(
  found: readonly UsedParameterDto[],
  chosen: readonly ParameterRef[],
  text: string,
): UsedParameterDto[] {
  const known = new Set(chosen.map(parameterRefKey));
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return found.filter((f) => {
    if (known.has(parameterRefKey(f.ref))) return false;
    const hay = `${f.ref.name} ${levelText(f.ref)}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
