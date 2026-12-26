import { describe, expect, it } from 'vitest';
import {
  convert,
  createDiagnosticSink,
  createUnitTable,
  sameUnitDefinition,
  alignUnit,
  factorPerReferenceUnit,
  normalizeSubCompartment,
  parseCompartment,
  toReference,
  UNSPECIFIED,
  type Unit,
} from './index';

const unit = (name: string, factor: number, referenceUnit: string, quantity: string): Unit => ({
  name,
  factor,
  referenceUnit,
  quantity,
  metric: false,
  calculate: false,
  edit: false,
});

const table = createUnitTable([
  unit('kg', 1, 'kg', 'Mass'),
  unit('g', 0.001, 'kg', 'Mass'),
  unit('µg', 1e-9, 'kg', 'Mass'),
  unit('MJ', 1, 'MJ', 'Energy'),
  unit('kWh', 3.6, 'MJ', 'Energy'),
]);

describe('units', () => {
  it('converts to the reference unit', () => {
    expect(toReference(5, 'µg', table)).toEqual({ value: 5e-9, unit: 'kg' });
  });

  it('converts between units of one quantity', () => {
    expect(convert(1.6, 'kWh', 'MJ', table)).toBeCloseTo(5.76, 12);
    expect(convert(1, 'MJ', 'kWh', table)).toBeCloseTo(1 / 3.6, 12);
  });

  it('rejects a quantity mismatch and unknown units', () => {
    expect(() => convert(1, 'kg', 'MJ', table)).toThrow(/Cannot convert/);
    expect(() => toReference(1, 'lb', table)).toThrow(/Unknown unit/);
  });

  it('re-expresses a factor per reference unit', () => {
    expect(factorPerReferenceUnit(2, 'g', table)).toEqual({ value: 2000, unit: 'kg' });
  });
});

describe('compartments', () => {
  it('accepts every spelling, case-insensitively', () => {
    for (const s of ['Emissions to air', 'Airborne emissions', 'air', ' AIR ']) {
      expect(parseCompartment(s)).toBe('air');
    }
    expect(parseCompartment('Raw materials')).toBe('raw');
    expect(parseCompartment('Non mat.')).toBe('non-material');
    expect(parseCompartment('Nowhere')).toBeUndefined();
  });

  it('makes blank sub-compartments explicit', () => {
    expect(normalizeSubCompartment('')).toBe(UNSPECIFIED);
    expect(normalizeSubCompartment(undefined)).toBe(UNSPECIFIED);
    expect(normalizeSubCompartment(' low. pop. ')).toBe('low. pop.');
  });
});

describe('diagnostic sink', () => {
  it('counts everything but keeps only the first N per code', () => {
    const sink = createDiagnosticSink(2);
    for (let i = 0; i < 5; i++)
      sink.report({ severity: 'warning', code: 'bad-number', message: '' });
    sink.report({ severity: 'error', code: 'truncated', message: '' });
    expect(sink.counts).toEqual({ 'bad-number': 5, truncated: 1 });
    expect(sink.kept).toHaveLength(3);
  });
});

describe('sameUnitDefinition', () => {
  const u = (name: string, factor: number, referenceUnit: string) => ({
    name,
    factor,
    referenceUnit,
    quantity: 'Q',
    metric: false,
    calculate: false,
    edit: false,
  });
  const table = createUnitTable([
    u('Bq', 1, 'Bq'),
    u('kBq', 1000, 'Bq'),
    u('h', 3600, 's'),
    u('s', 1, 's'),
  ]);

  it('accepts the same unit written against another reference unit the table knows', () => {
    expect(sameUnitDefinition(u('mBq', 1e-6, 'kBq'), u('mBq', 0.001, 'Bq'), table)).toBe(true);
    expect(sameUnitDefinition(u('s', 0.00027777768, 'h'), u('s', 1, 's'), table)).toBe(true);
  });

  it('rejects different factors or unrelated reference units', () => {
    expect(sameUnitDefinition(u('kcal', 0.004184, 'MJ'), u('kcal', 0.0041855, 'MJ'))).toBe(false);
    expect(sameUnitDefinition(u('mBq', 1e-6, 'kBq'), u('mBq', 0.001, 'Bq'))).toBe(false);
    expect(sameUnitDefinition(u('x', 1, 'kg'), u('x', 1, 'm3'), table)).toBe(false);
  });
});

describe('alignUnit', () => {
  const u = (name: string, factor: number, referenceUnit: string, quantity = 'Q') => ({
    name,
    factor,
    referenceUnit,
    quantity,
    metric: false,
    calculate: false,
    edit: false,
  });
  const table = createUnitTable([
    u('m2a', 1, 'm2a', 'Land use'),
    u('s', 1, 's', 'Time'),
    u('Bq', 1, 'Bq', 'Radioactivity'),
    u('kBq', 1000, 'Bq', 'Radioactivity'),
  ]);

  it('re-expresses units against a known reference unit or its alias', () => {
    expect(alignUnit(u('ha*a', 10000, 'm2*a', 'Area*Time'), table)).toMatchObject({
      factor: 10000,
      referenceUnit: 'm2a',
      quantity: 'Land use',
    });
    expect(alignUnit(u('a', 8760, 'h'), table)).toMatchObject({
      factor: 8760 * 3600,
      referenceUnit: 's',
    });
    expect(alignUnit(u('mBq', 1e-6, 'kBq'), table)).toMatchObject({
      factor: 0.001,
      referenceUnit: 'Bq',
    });
    const plain = u('kg', 1, 'kg');
    expect(alignUnit(plain, table)).toBe(plain);
    expect(sameUnitDefinition(u('cm2a', 1e-4, 'm2*a'), u('cm2a', 1e-4, 'm2a'), table)).toBe(true);
  });
});
