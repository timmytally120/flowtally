import { describe, expect, it } from 'vitest';
import { createUnitTable, type Unit } from '../model';
import { resolvePackageUnits, type PackageUnitGroup } from './unit-clash';

const u = (name: string, factor: number, referenceUnit: string, quantity: string): Unit => ({
  name,
  factor,
  referenceUnit,
  quantity,
  metric: false,
  calculate: false,
  edit: false,
});
const db = createUnitTable([
  u('kg', 1, 'kg', 'Mass'),
  u('g', 0.001, 'kg', 'Mass'),
  u('lb', 0.45359237, 'kg', 'Mass'),
  u('MJ', 1, 'MJ', 'Energy'),
  u('kWh', 3.6, 'MJ', 'Energy'),
  u('a', 100, 'm2', 'Area'),
  u('m2', 1, 'm2', 'Area'),
  u('s', 1, 's', 'Time'),
  u('min', 60, 's', 'Time'),
  u('day', 86400, 's', 'Time'),
]);
const group = (
  id: string,
  quantity: string,
  refUnit: string,
  units: Record<string, number>,
): PackageUnitGroup => ({ id, quantity, refUnit, units: new Map(Object.entries(units)) });

describe('resolvePackageUnits', () => {
  it('changes nothing when every known name means the same', () => {
    const r = resolvePackageUnits([group('m', 'Mass', 'kg', { kg: 1, g: 0.001, t: 1000 })], db);
    expect(r.clashes).toEqual([]);
    expect(r.units).toEqual([u('t', 1000, 'kg', 'Mass')]);
    for (const n of ['kg', 'g', 't']) expect(r.substitute('m', n)).toBeUndefined();
  });

  it('stores amounts in a rounded unit in the reference unit, by the package factor', () => {
    const r = resolvePackageUnits([group('m', 'Mass', 'kg', { kg: 1, lb: 0.45 })], db);
    expect(r.substitute('m', 'lb')).toEqual({ unit: 'kg', factor: 0.45 });
    expect(r.clashes).toMatchObject([{ name: 'lb', here: '0.45 kg', known: '0.45359237 kg' }]);
    expect(r.units).toEqual([]);
  });

  it('finds a clashing reference unit by the units around it: a year known as an are', () => {
    const r = resolvePackageUnits(
      [group('t', 'Duration', 'a', { a: 1, day: 1 / 365, min: 1 / 525600, wk: 7 / 365 })],
      db,
    );
    expect(r.clashes.map((c) => c.name)).toEqual(['a']);
    expect(r.substitute('t', 'a')!.unit).toBe('day');
    expect(r.substitute('t', 'a')!.factor).toBeCloseTo(365, 9);
    expect(r.substitute('t', 'day')).toBeUndefined();
    // A new unit is stored against the units the database knows.
    expect(r.units).toHaveLength(1);
    expect(r.units[0]).toMatchObject({ name: 'wk', referenceUnit: 's', quantity: 'Time' });
    expect(r.units[0]!.factor).toBeCloseTo(7 * 86400, 6);
  });

  it('lets the others outvote a reference unit of another size (metric against short ton)', () => {
    const table = createUnitTable([...db.values(), u('ton', 907.18474, 'kg', 'Mass')]);
    const r = resolvePackageUnits(
      [group('m', 'Mass', 'ton', { ton: 1, kg: 0.001, g: 1e-6 })],
      table,
    );
    expect(r.clashes.map((c) => c.name)).toEqual(['ton']);
    expect(r.substitute('m', 'ton')!.unit).toBe('kg');
    expect(r.substitute('m', 'ton')!.factor).toBeCloseTo(1000, 9);
    expect(r.substitute('m', 'kg')).toBeUndefined();
    // One against one can't tell: warned about, not converted.
    const open = resolvePackageUnits([group('m', 'Mass', 'ton', { ton: 1, kg: 0.001 })], table);
    expect(open.clashes).toMatchObject([{ name: 'kg' }]);
    expect(open.substitute('m', 'kg')).toBeUndefined();
  });

  it('does not let units rounded alike outvote the reference unit', () => {
    const table = createUnitTable([...db.values(), u('oz', 0.45359237 / 16, 'kg', 'Mass')]);
    const r = resolvePackageUnits(
      [group('m', 'Mass', 'kg', { kg: 1, lb: 0.45, oz: 0.45 / 16 })],
      table,
    );
    expect(r.clashes.map((c) => c.name)).toEqual(['lb', 'oz']);
    expect(r.substitute('m', 'oz')).toEqual({ unit: 'kg', factor: 0.45 / 16 });
  });

  it('keeps a time group whose reference unit is new and whose factors are rounded', () => {
    const table = createUnitTable([...db.values(), u('h', 3600, 's', 'Time')]);
    const r = resolvePackageUnits(
      [group('t', 'Duration', 'd', { d: 1, h: 1 / 24, min: 0.000694, s: 1.16e-5 })],
      table,
    );
    expect(r.clashes.every((c) => c.substitute?.unit === 'd')).toBe(true);
    expect(r.units[0]).toMatchObject({ name: 'd', referenceUnit: 's' });
    expect(r.units[0]!.factor).toBeCloseTo(86400, 6);
  });

  it("goes by the group's quantity when the known units are split evenly", () => {
    const byName = resolvePackageUnits([group('t', 'Time', 'a', { a: 1, day: 1 / 365 })], db);
    expect(byName.substitute('t', 'a')!.unit).toBe('day');
    // Nothing to go by: warned about, never converted.
    const open = resolvePackageUnits([group('t', 'Duration', 'a', { a: 1, day: 1 / 365 })], db);
    expect(open.substitute('t', 'a')).toBeUndefined();
    expect(open.substitute('t', 'day')).toBeUndefined();
    expect(open.clashes).toMatchObject([{ name: 'day' }]);
    expect(open.clashes[0]!.substitute).toBeUndefined();
  });

  it('keeps known units when only the reference unit is new', () => {
    const r = resolvePackageUnits([group('e', 'Energy', 'J', { J: 1, kWh: 3.6e6, MJ: 1e6 })], db);
    expect(r.clashes).toEqual([]);
    expect(r.units).toMatchObject([{ name: 'J', referenceUnit: 'MJ', quantity: 'Energy' }]);
    expect(r.units[0]!.factor).toBeCloseTo(1e-6, 15);
  });

  it('still stores a unit the database knows under another spelling, as the package has it', () => {
    const r = resolvePackageUnits(
      [group('i', 'Number of items', 'Item(s)', { 'Item(s)': 1, Dozen: 12 })],
      createUnitTable([u('p', 1, 'p', 'Amount')]),
    );
    expect(r.clashes).toEqual([]);
    expect(r.units.map((x) => [x.name, x.factor, x.referenceUnit])).toEqual([
      ['Item(s)', 1, 'Item(s)'],
      ['Dozen', 12, 'Item(s)'],
    ]);
  });

  it('works within one package: the later of two groups that share a name converts', () => {
    const r = resolvePackageUnits(
      [
        group('v', 'Volume', 'l', { l: 1, min: 6.16e-5 }),
        group('t', 'Duration', 'h', { h: 1, min: 1 / 60 }),
      ],
      undefined,
    );
    expect(r.substitute('v', 'min')).toBeUndefined();
    expect(r.substitute('t', 'min')!.unit).toBe('h');
    expect(r.substitute('t', 'min')!.factor).toBeCloseTo(1 / 60, 12);
    expect(r.units.map((x) => [x.name, x.referenceUnit])).toEqual([
      ['l', 'l'],
      ['min', 'l'],
      ['h', 'h'],
    ]);
  });

  it('a second import of the same package finds the units it stored and changes nothing', () => {
    const groups = [
      group('m', 'Mass', 'kg', { kg: 1, lb: 0.45, st: 6.35 }),
      group('t', 'Duration', 'a', { a: 1, day: 1 / 365, min: 1 / 525600, wk: 7 / 365 }),
    ];
    const first = resolvePackageUnits(groups, db);
    const again = resolvePackageUnits(groups, createUnitTable([...db.values(), ...first.units]));
    expect(again.units).toEqual([]);
    expect(again.clashes).toEqual(first.clashes);
  });
});
