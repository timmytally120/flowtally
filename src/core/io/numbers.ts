import type { Amount, Distribution, Uncertainty } from '../model';

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** Parses a plain number written with `decimal` as separator; undefined if it isn't one. */
export function parseNumber(text: string | undefined, decimal = '.'): number | undefined {
  if (text === undefined) return undefined;
  let t = text.trim();
  if (decimal !== '.') t = t.split(decimal).join('.');
  return NUMBER.test(t) ? Number(t) : undefined;
}

/** A number, else the trimmed text as an expression; undefined for an empty cell. */
export function parseAmount(text: string | undefined, decimal = '.'): Amount | undefined {
  const t = (text ?? '').trim();
  if (t === '') return undefined;
  return parseNumber(t, decimal) ?? t;
}

const DISTRIBUTIONS: Readonly<Record<string, Distribution>> = {
  undefined: 'undefined',
  lognormal: 'lognormal',
  normal: 'normal',
  triangle: 'triangle',
  uniform: 'uniform',
};

/** A distribution name as written in exports (`Undefined`, `Lognormal`, …), case-insensitive. */
export function parseDistribution(text: string | undefined): Distribution | undefined {
  if (text === undefined) return undefined;
  const key = text.trim().toLowerCase();
  return Object.hasOwn(DISTRIBUTIONS, key) ? DISTRIBUTIONS[key] : undefined;
}

/** Builds an uncertainty from the cell after the distribution: SD², min, max (empty = absent). */
export function parseUncertainty(
  distribution: Distribution,
  cells: readonly (string | undefined)[],
  decimal = '.',
): Uncertainty {
  const [sd2, min, max] = cells.map((c) => parseNumber(c, decimal));
  return {
    distribution,
    ...(sd2 !== undefined && { sd2 }),
    ...(min !== undefined && { min }),
    ...(max !== undefined && { max }),
  };
}

/** `Yes` → true; anything else false. */
export function parseYes(text: string | undefined): boolean {
  return (text ?? '').trim().toLowerCase() === 'yes';
}
