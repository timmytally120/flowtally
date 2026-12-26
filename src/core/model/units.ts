import type { Unit } from './reference';

/** Units by exact name (unit names are case-sensitive, e.g. `Mt` vs `mt`). */
export type UnitTable = ReadonlyMap<string, Unit>;

export function createUnitTable(units: Iterable<Unit>): UnitTable {
  const table = new Map<string, Unit>();
  for (const u of units) table.set(u.name, u);
  return table;
}

function lookup(table: UnitTable, name: string): Unit {
  const u = table.get(name);
  if (!u) throw new Error(`Unknown unit "${name}"`);
  return u;
}

/** Expresses `value` given in `unit` in the reference unit of its quantity. */
export function toReference(
  value: number,
  unit: string,
  table: UnitTable,
): { value: number; unit: string } {
  const u = lookup(table, unit);
  return { value: value * u.factor, unit: u.referenceUnit };
}

/** Converts `value` from one unit to another of the same quantity; throws on a mismatch. */
export function convert(value: number, from: string, to: string, table: UnitTable): number {
  if (from === to) return value;
  const a = lookup(table, from);
  const b = lookup(table, to);
  if (a.quantity !== b.quantity || a.referenceUnit !== b.referenceUnit) {
    throw new Error(`Cannot convert ${a.quantity} unit "${from}" to ${b.quantity} unit "${to}"`);
  }
  return (value * a.factor) / b.factor;
}

/**
 * A characterisation factor written per `unit`, re-expressed per reference unit of the
 * substance's quantity: a factor per g is 1000× the factor per kg.
 */
export function factorPerReferenceUnit(
  factor: number,
  unit: string,
  table: UnitTable,
): { value: number; unit: string } {
  const u = lookup(table, unit);
  return { value: factor / u.factor, unit: u.referenceUnit };
}

/**
 * Reference units that other unit systems write differently: openLCA/ILCD name → the name the
 * app's units table uses, and how many of those one unit is. General unit equivalences,
 * applied only when the table knows the target (`alignUnit`).
 */
export const REFERENCE_UNIT_ALIASES: ReadonlyMap<
  string,
  { readonly unit: string; readonly factor: number }
> = new Map([
  ['m2*a', { unit: 'm2a', factor: 1 }],
  ['m3*a', { unit: 'm3y', factor: 1 }],
  ['kg*a', { unit: 'kgy', factor: 1 }],
  ['m*a', { unit: 'my', factor: 1 }],
  ['t*km', { unit: 'tkm', factor: 1 }],
  ['p*km', { unit: 'personkm', factor: 1 }],
  ['Item(s)', { unit: 'p', factor: 1 }],
  ['h', { unit: 's', factor: 3600 }],
]);

/**
 * A unit re-expressed against the table's reference unit when its own reference unit is an alias
 * of one the table knows (`m2*a` → `m2a`, `h` → `s`); otherwise unchanged.
 */
export function alignUnit(u: Unit, table: UnitTable): Unit {
  if (table.has(u.referenceUnit)) {
    const ref = table.get(u.referenceUnit)!;
    if (ref.referenceUnit === u.referenceUnit) return u;
    return {
      ...u,
      factor: u.factor * ref.factor,
      referenceUnit: ref.referenceUnit,
      quantity: ref.quantity,
    };
  }
  const alias = REFERENCE_UNIT_ALIASES.get(u.referenceUnit);
  const target = alias && table.get(alias.unit);
  if (!alias || !target) return u;
  return {
    ...u,
    factor: u.factor * alias.factor * target.factor,
    referenceUnit: target.referenceUnit,
    quantity: target.quantity,
  };
}

/**
 * Whether two definitions of a unit name mean the same physical unit: the same reference unit and
 * factor, or reference units that the table (or `REFERENCE_UNIT_ALIASES`) converts between
 * (`mBq` = 1e-6 kBq = 0.001 Bq; `cm2a` = 1e-4 m2*a = 1e-4 m2a). Factors agree within a relative
 * 1e-6, which absorbs rounded factors in published unit groups (e.g. 1 s = 0.00027777768 h).
 */
export function sameUnitDefinition(a: Unit, b: Unit, table?: UnitTable, rel = 1e-6): boolean {
  const close = (x: number, y: number) =>
    Math.abs(x - y) <= rel * Math.max(Math.abs(x), Math.abs(y));
  if (a.referenceUnit === b.referenceUnit) return close(a.factor, b.factor);
  const x = table ? alignUnit(a, table) : a;
  const y = table ? alignUnit(b, table) : b;
  return x.referenceUnit === y.referenceUnit && close(x.factor, y.factor);
}

/**
 * A unit name resolved to its reference unit: from the table, or through
 * `REFERENCE_UNIT_ALIASES` when the name is another system's spelling of a reference unit the
 * table knows (`m2*a` → 1 m2a). Undefined when neither knows it.
 */
export function resolveUnit(
  name: string,
  table: UnitTable,
): { readonly factor: number; readonly referenceUnit: string } | undefined {
  const u = table.get(name);
  if (u) return { factor: u.factor, referenceUnit: u.referenceUnit };
  const alias = REFERENCE_UNIT_ALIASES.get(name);
  const target = alias && table.get(alias.unit);
  return alias && target
    ? { factor: alias.factor * target.factor, referenceUnit: target.referenceUnit }
    : undefined;
}
