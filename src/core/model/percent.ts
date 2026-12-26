/**
 * How far percentages that must add up to 100 may be off, in percentage points: 99.9999999 %
 * passes as rounding and 99.9999 % does not (B29).
 */
export const PERCENT_SUM_TOLERANCE = 1e-6;

/** Whether percentages add up to 100; false when their sum can't be worked out. */
export const isHundredPercent = (sum: number | undefined): boolean =>
  sum !== undefined && Math.abs(sum - 100) <= PERCENT_SUM_TOLERANCE;
