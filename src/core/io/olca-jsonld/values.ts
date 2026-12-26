import { parseExpression } from '../../engine/expressions/parse';
import type { Amount, Parameter, ParameterScope, Uncertainty } from '../../model';
import { enumKey, flag, num, obj, str, type Json } from './json';
import type { Report } from './reference';

const noNegZero = (x: number): number => (x === 0 ? 0 : x);

function parses(formula: string): boolean {
  try {
    parseExpression(formula);
    return true;
  } catch {
    return false;
  }
}

/**
 * The formula in the model's expression syntax, or undefined if the parser still rejects it.
 * openLCA separates arguments with ';' and writes '==' and '!='; when the text does not parse as
 * written, those are rewritten to ',', '=' and '<>'.
 */
export function usableFormula(formula: string): string | undefined {
  if (parses(formula)) return formula;
  const alt = formula.replace(/;/g, ',').replace(/==/g, '=').replace(/!=/g, '<>');
  return alt !== formula && parses(alt) ? alt : undefined;
}

/**
 * An exchange amount as the model holds it: the formula when the expression parser accepts it,
 * else the number (reported as `formula-unparsed`). `k` is the factor that turns the olca amount
 * into the model's amount (unit conversion and sign); a formula is wrapped to apply it:
 * `-(f)` for -1, `(f)*k` otherwise.
 */
export function scaledAmount(
  amount: number,
  formula: string | undefined,
  k: number,
  report: Report,
  item: string,
): Amount {
  const value = noNegZero(amount * k);
  if (formula === undefined) return value;
  const usable = usableFormula(formula);
  if (usable === undefined) {
    report(
      'info',
      'formula-unparsed',
      `Amount formula "${formula}" is not readable; using ${value}`,
      item,
    );
    return value;
  }
  if (k === 1) return usable;
  const wrapped = k === -1 ? `-(${usable})` : k < 0 ? `-(${usable})*${-k}` : `(${usable})*${k}`;
  if (parses(wrapped)) return wrapped;
  report(
    'info',
    'formula-unparsed',
    `Amount formula "${formula}" can't be converted; using ${value}`,
    item,
  );
  return value;
}

/**
 * olca uncertainty → the model's convention. `k` scales the amount (unit conversion,
 * sign); min/max and a normal SD scale with it, a geometric SD does not.
 *
 * - `LOG_NORMAL`: `geomSd` is the geometric standard deviation, so `sd2 = geomSd²`.
 * - `NORMAL`: `sd` is the arithmetic SD, and the model stores 2·SD, so `sd2 = 2·sd`.
 * - `TRIANGLE`: `minimum`, `maximum` (the `mode` has no slot; a mode away from `amount` is reported).
 * - `UNIFORM`: `minimum`, `maximum`.
 */
export function mapUncertainty(
  u: Json | undefined,
  amount: number,
  k: number,
  report: Report,
  item: string,
): Uncertainty | undefined {
  const type = enumKey(u?.['distributionType']);
  if (u === undefined || type === undefined || type === 'NONE' || type === 'UNDEFINED') {
    return undefined;
  }
  const range = (): { min: number; max: number } | undefined => {
    const a = num(u, 'minimum');
    const b = num(u, 'maximum');
    if (a === undefined || b === undefined) return undefined;
    const lo = noNegZero(a * k);
    const hi = noNegZero(b * k);
    return { min: Math.min(lo, hi), max: Math.max(lo, hi) };
  };
  switch (type) {
    case 'LOGNORMAL': {
      const g = num(u, 'geomSd');
      if (g === undefined || g <= 0) break;
      return { distribution: 'lognormal', sd2: g * g };
    }
    case 'NORMAL': {
      const sd = num(u, 'sd');
      if (sd === undefined) break;
      return { distribution: 'normal', sd2: 2 * Math.abs(sd * k) };
    }
    case 'TRIANGLE': {
      const r = range();
      if (!r) break;
      const mode = num(u, 'mode');
      if (mode !== undefined && Math.abs(mode - amount) > 1e-9 * Math.max(1, Math.abs(amount))) {
        report(
          'info',
          'unsupported-feature',
          'Triangle mode differs from the amount and is not kept',
          item,
        );
      }
      return { distribution: 'triangle', ...r };
    }
    case 'UNIFORM': {
      const r = range();
      if (!r) break;
      return { distribution: 'uniform', ...r };
    }
    default:
      report(
        'warning',
        'bad-value',
        `Unknown distribution "${String(u['distributionType'])}"`,
        item,
      );
      return undefined;
  }
  report('warning', 'bad-value', `Incomplete ${type.toLowerCase()} uncertainty; ignored`, item);
  return undefined;
}

/** A global or process parameter; a formula the parser rejects becomes an input parameter with its value. */
export function mapParameter(
  p: Json,
  scope: ParameterScope,
  report: Report,
  item: string,
): Parameter | undefined {
  const name = str(p, 'name');
  if (name === undefined) return undefined;
  const comment = str(p, 'description');
  const formula = str(p, 'formula');
  const isInput = flag(p, 'isInputParameter', 'inputParameter');
  const value = num(p, 'value') ?? 0;
  if (!isInput && formula !== undefined) {
    const usable = usableFormula(formula);
    if (usable !== undefined) {
      return { kind: 'calculated', scope, name, expression: usable, ...(comment && { comment }) };
    }
    report(
      'info',
      'formula-unparsed',
      `Parameter "${name}": formula "${formula}" is not readable; using ${value}`,
      item,
    );
  }
  const uncertainty = mapUncertainty(obj(p, 'uncertainty'), value, 1, report, `${item} / ${name}`);
  return {
    kind: 'input',
    scope,
    name,
    value,
    ...(uncertainty && { uncertainty }),
    hidden: false,
    ...(comment && { comment }),
  };
}
