import type Database from 'better-sqlite3';
import type { Amount, Distribution, Uncertainty } from '../../../core/model';

const cache = new WeakMap<Database.Database, Map<string, Database.Statement>>();

/** A prepared statement cached per database handle, so row loops reuse it. */
export function stmt(db: Database.Database, sql: string): Database.Statement {
  let m = cache.get(db);
  if (!m) cache.set(db, (m = new Map<string, Database.Statement>()));
  let s = m.get(sql);
  if (!s) m.set(sql, (s = db.prepare(sql)));
  return s;
}

/** Splits an `Amount` into its `[value, expr]` columns; exactly one is non-null. */
export function amountCols(a: Amount): [number | null, string | null] {
  if (typeof a === 'string') return [null, a];
  if (Number.isNaN(a)) throw new Error('Cannot store a NaN amount');
  return [a, null];
}

export function readAmount(value: number | null, expr: string | null): Amount {
  if (value !== null) return value;
  if (expr !== null) return expr;
  throw new Error('Amount has neither a value nor an expression');
}

export type UncCols = [string | null, number | null, number | null, number | null];

export function uncCols(u?: Uncertainty): UncCols {
  return u
    ? [u.distribution, u.sd2 ?? null, u.min ?? null, u.max ?? null]
    : [null, null, null, null];
}

export interface UncRow {
  dist: string | null;
  sd2: number | null;
  min: number | null;
  max: number | null;
}

/** Rebuilds an `Uncertainty`, omitting absent fields (no `undefined` values). */
export function readUnc(r: UncRow): Uncertainty | undefined {
  if (r.dist === null) return undefined;
  return {
    distribution: r.dist as Distribution,
    ...(r.sd2 !== null && { sd2: r.sd2 }),
    ...(r.min !== null && { min: r.min }),
    ...(r.max !== null && { max: r.max }),
  };
}

/** `{ comment }` when the column is set, else `{}`; spread into a result object. */
export function optional<K extends string>(key: K, v: string | null): { [P in K]?: string } {
  return (v === null ? {} : { [key]: v }) as { [P in K]?: string };
}

export const bool = (b: boolean): number => (b ? 1 : 0);
