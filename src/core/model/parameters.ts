import type { Distribution, Uncertainty } from './common';
import type { Parameter } from './process';

/** A parameter name as scopes compare it: outer spaces and capitals don't count. */
export const parameterKey = (name: string): string => name.trim().toLowerCase();

/** The fields each distribution uses. Files may fill the others in (some programs write 0). */
const USED_FIELDS: Readonly<Record<Distribution, readonly ('sd2' | 'min' | 'max')[]>> = {
  undefined: [],
  lognormal: ['sd2'],
  normal: ['sd2'],
  triangle: ['min', 'max'],
  uniform: ['min', 'max'],
};

function sameUncertainty(a: Uncertainty | undefined, b: Uncertainty | undefined): boolean {
  const distribution = a?.distribution ?? 'undefined';
  return (
    distribution === (b?.distribution ?? 'undefined') &&
    USED_FIELDS[distribution].every((f) => a?.[f] === b?.[f])
  );
}

/**
 * Whether two parameters of one name mean the same in a calculation: the same kind, and the same
 * value and uncertainty or the same expression. Comments and the Hide flag don't count.
 */
export function sameParameterDefinition(a: Parameter, b: Parameter): boolean {
  if (a.kind === 'input') {
    return (
      b.kind === 'input' && a.value === b.value && sameUncertainty(a.uncertainty, b.uncertainty)
    );
  }
  return b.kind === 'calculated' && a.expression.trim() === b.expression.trim();
}

/** A parameter's definition in a few words: `0.05`, `0.05 (lognormal, SD² 1.2)` or `= a * 2`. */
export function describeParameter(p: Parameter): string {
  if (p.kind === 'calculated') return `= ${p.expression}`;
  const u = p.uncertainty;
  if (!u || u.distribution === 'undefined') return String(p.value);
  const range = USED_FIELDS[u.distribution].map((f) => `${f === 'sd2' ? 'SD²' : f} ${u[f] ?? '?'}`);
  return `${p.value} (${[u.distribution, ...range].join(', ')})`;
}
