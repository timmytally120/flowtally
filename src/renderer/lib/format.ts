import type { Amount } from '../../core/model';

/**
 * A result value for display: `digits` significant digits, plain notation when the rounded value
 * is between 1e-3 and 1e6, scientific outside it. Zero is `0`.
 */
export function formatNumber(value: number, digits = 4): string {
  if (!Number.isFinite(value)) return String(value);
  if (value === 0) return '0';
  // Round first, so the notation follows the value shown (999,950 is 1E6, not 1000000).
  const rounded = Number(value.toPrecision(digits));
  const abs = Math.abs(rounded);
  if (abs >= 1e-3 && abs < 1e6) {
    return rounded.toLocaleString('en', {
      maximumSignificantDigits: digits,
      useGrouping: false,
    });
  }
  const [m, e] = rounded.toExponential(digits - 1).split('e');
  return `${Number(m)}E${Number(e)}`;
}

/** An amount as entered: a number in full precision, or the expression text. */
export function formatAmount(a: Amount): string {
  return typeof a === 'number' ? String(a) : a;
}

/** A share as a percentage, e.g. `12.3 %`. */
export function formatPercent(share: number, digits = 3): string {
  return `${formatNumber(share * 100, digits)} %`;
}

/** Parses what a user typed into an amount field: a number, else the trimmed expression. */
export function parseAmount(text: string): Amount {
  const t = text.trim();
  if (t !== '' && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return Number(t);
  return t;
}
