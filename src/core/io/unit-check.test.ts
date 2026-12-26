import { describe, expect, it } from 'vitest';
import {
  createUnitTable,
  type ImportSummary,
  type Method,
  type Process,
  type Unit,
} from '../model';
import { unitCheck } from './unit-check';

const unit = (name: string, factor = 1, referenceUnit = name, quantity = 'Mass'): Unit => ({
  name,
  factor,
  referenceUnit,
  quantity,
  metric: true,
  calculate: true,
  edit: false,
});

const summary: ImportSummary = {
  format: 'process-template',
  frontEnd: 'excel',
  kind: 'processes',
  truncated: false,
  lastRow: 0,
  counts: {},
  diagnosticCounts: {},
  diagnostics: [],
};

const process = (
  name: string,
  units: { product?: string; input?: string; emission?: string },
): Process => ({
  kind: 'unit',
  categoryType: 'Material',
  name,
  infrastructure: false,
  metadata: {},
  externalDocuments: [],
  literatureReferences: [],
  wasteFractions: [],
  parameters: [],
  products: [
    {
      name,
      amount: 1,
      unit: units.product ?? 'kg',
      allocation: 100,
      wasteType: 'not defined',
      category: '',
    },
  ],
  technosphere: [{ section: 'materialsFuels', name: 'x', amount: 1, unit: units.input ?? 'kg' }],
  elementary: [
    {
      section: 'emissionsToAir',
      substance: 'CO2',
      subCompartment: '(unspecified)',
      amount: 1,
      unit: units.emission ?? 'kg',
    },
  ],
});

const method = (cfUnit: string): Method => ({
  name: 'M',
  useDamage: false,
  useNormalization: false,
  useWeighting: false,
  useAddition: false,
  impactCategories: [
    {
      name: 'GW',
      unit: 'kg CO2 eq',
      factors: [
        {
          compartment: 'air',
          subCompartment: '(unspecified)',
          substance: 'CO2',
          value: 1,
          unit: cfUnit,
        },
      ],
    },
  ],
  damageCategories: [],
  nwSets: [],
});

const known = createUnitTable([unit('kg'), unit('g', 0.001, 'kg'), unit('MJ', 1, 'MJ', 'Energy')]);

describe('unit check', () => {
  it('passes units the database knows, exactly as written', () => {
    const c = unitCheck(known);
    c.onRecord({ type: 'process', process: process('A', { product: 'g', input: 'MJ' }) });
    c.onRecord({ type: 'method', method: method('kg') });
    expect(c.addTo(summary)).toBe(summary);
  });

  it('warns once per unknown unit, counts its uses and suggests a unique case-only match', () => {
    const c = unitCheck(known);
    c.onRecord({ type: 'process', process: process('A', { product: 'Kg', input: 'Kg' }) });
    c.onRecord({ type: 'process', process: process('B', { emission: 'Kg' }) });
    c.onRecord({ type: 'method', method: method('lb') });
    const out = c.addTo(summary);
    expect(out.diagnosticCounts['unknown-unit']).toBe(2);
    expect(out.diagnostics).toEqual([
      {
        severity: 'warning',
        code: 'unknown-unit',
        message:
          'Unit "Kg" is not in the Units table or this file (used 3 times, first by "A"); did you mean "kg"? Calculations can\'t use these amounts until the unit is corrected.',
        item: 'A',
      },
      {
        severity: 'warning',
        code: 'unknown-unit',
        message:
          'Unit "lb" is not in the Units table or this file (used once, first by "M / GW"). Calculations can\'t use these amounts until the unit is corrected.',
        item: 'M / GW',
      },
    ]);
  });

  it('gives no suggestion when the case-only match is ambiguous', () => {
    const c = unitCheck(createUnitTable([unit('Mt', 1e9, 'kg'), unit('mt', 1e-6, 'kg')]));
    c.onRecord({
      type: 'process',
      process: process('A', { product: 'MT', input: 'Mt', emission: 'Mt' }),
    });
    const [d] = c.addTo(summary).diagnostics;
    expect(d?.message).toContain('Unit "MT"');
    expect(d?.message).not.toContain('did you mean');
  });

  it("accepts the file's own units, whatever the record order", () => {
    const c = unitCheck(createUnitTable([]));
    c.onRecord({ type: 'process', process: process('A', { input: 'm2*a' }) });
    c.onRecord({ type: 'unit', unit: unit('kg') });
    c.onRecord({ type: 'unit', unit: unit('m2*a', 1, 'm2*a', 'Land use') });
    expect(c.addTo(summary)).toBe(summary);
  });

  it('leaves blank units to the formats and skips the check without a database', () => {
    const blank = unitCheck(known);
    blank.onRecord({ type: 'process', process: process('A', { product: '' }) });
    expect(blank.addTo(summary)).toBe(summary);
    const none = unitCheck(undefined);
    none.onRecord({ type: 'process', process: process('A', { product: 'Kg' }) });
    expect(none.addTo(summary)).toBe(summary);
  });

  it('says once that nothing can be checked when no units are known at all', () => {
    const c = unitCheck(createUnitTable([]));
    c.onRecord({ type: 'process', process: process('A', { input: 'MJ' }) });
    const out = c.addTo(summary);
    expect(out.diagnostics).toHaveLength(1);
    expect(out.diagnostics[0]).toMatchObject({ severity: 'warning', code: 'unknown-unit' });
    expect(out.diagnostics[0]!.message).toMatch(/^No units are known yet, so the 2 unit\(s\)/);
  });

  it('keeps the per-code cap and the full count', () => {
    const c = unitCheck(known);
    for (const u of ['a1', 'a2', 'a3']) c.onRecord({ type: 'method', method: method(u) });
    const out = c.addTo(summary, 2);
    expect(out.diagnosticCounts['unknown-unit']).toBe(3);
    expect(out.diagnostics).toHaveLength(2);
  });
});
