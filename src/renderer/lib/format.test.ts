import { describe, expect, it } from 'vitest';
import { formatAmount, formatNumber, formatPercent, parseAmount } from './format';

describe('formatNumber', () => {
  it('prints plain notation between 1e-3 and 1e6, with 4 significant digits', () => {
    expect(formatNumber(1)).toBe('1');
    expect(formatNumber(12.345678)).toBe('12.35');
    expect(formatNumber(0.0012346)).toBe('0.001235');
    expect(formatNumber(999_949)).toBe('999900');
    expect(formatNumber(-999_949)).toBe('-999900');
    expect(formatNumber(123_456)).toBe('123500');
  });

  it('chooses the notation from the rounded value at the 1e6 boundary', () => {
    expect(formatNumber(999_950)).toBe('1E6');
    expect(formatNumber(999_999)).toBe('1E6');
    expect(formatNumber(1_000_000)).toBe('1E6');
    expect(formatNumber(1_000_001)).toBe('1E6');
    expect(formatNumber(-999_950)).toBe('-1E6');
    expect(formatNumber(-1_000_001)).toBe('-1E6');
    expect(formatNumber(1_234_567)).toBe('1.235E6');
  });

  it('chooses the notation from the rounded value at the 1e-3 boundary', () => {
    expect(formatNumber(0.001)).toBe('0.001');
    expect(formatNumber(0.00099995)).toBe('0.001');
    expect(formatNumber(-0.00099995)).toBe('-0.001');
    expect(formatNumber(0.000999)).toBe('9.99E-4');
    expect(formatNumber(-0.000999)).toBe('-9.99E-4');
    expect(formatNumber(1.2345e-12)).toBe('1.235E-12');
  });

  it('honours the digits argument', () => {
    expect(formatNumber(2 / 3, 2)).toBe('0.67');
    expect(formatNumber(999_500, 3)).toBe('1E6');
  });

  it('prints zero, negative zero and non-finite values plainly', () => {
    expect(formatNumber(0)).toBe('0');
    expect(formatNumber(-0)).toBe('0');
    expect(formatNumber(Number.NaN)).toBe('NaN');
    expect(formatNumber(Number.POSITIVE_INFINITY)).toBe('Infinity');
    expect(formatNumber(Number.NEGATIVE_INFINITY)).toBe('-Infinity');
  });
});

describe('formatPercent', () => {
  it('prints a share as a percentage with 3 significant digits', () => {
    expect(formatPercent(0.1234)).toBe('12.3 %');
    expect(formatPercent(0.99999)).toBe('100 %');
    expect(formatPercent(1)).toBe('100 %');
    expect(formatPercent(-1)).toBe('-100 %');
    expect(formatPercent(0)).toBe('0 %');
  });
});

describe('formatAmount', () => {
  it('keeps numbers in full precision and expressions as text', () => {
    expect(formatAmount(0.1 + 0.2)).toBe('0.30000000000000004');
    expect(formatAmount('a * 2')).toBe('a * 2');
  });
});

describe('parseAmount', () => {
  it('reads plain numbers and exponents, trimming whitespace', () => {
    expect(parseAmount('1.5')).toBe(1.5);
    expect(parseAmount(' 2e-3 ')).toBe(0.002);
    expect(parseAmount('-4E2')).toBe(-400);
    expect(parseAmount('+7')).toBe(7);
    expect(parseAmount('.5')).toBe(0.5);
    expect(parseAmount('3.')).toBe(3);
  });

  it('keeps anything else as the trimmed expression text', () => {
    expect(parseAmount('1,5')).toBe('1,5');
    expect(parseAmount('  a * 2 ')).toBe('a * 2');
    expect(parseAmount('')).toBe('');
    expect(parseAmount('   ')).toBe('');
    expect(parseAmount('1e')).toBe('1e');
    expect(parseAmount('.')).toBe('.');
  });
});
