import { describe, expect, it } from 'vitest';
import type { CharacterizationFactor, Method } from '../../model';
import { createUnitTable } from '../../model/units';
import type { FlowKey } from '../types';
import { perImpactCategorySteps } from '../results';
import { cscMulVec } from '../solver/csc';
import { characterizationMatrix, compileMethod } from './index';

const u = (name: string, factor: number, referenceUnit: string, quantity: string) => ({
  name,
  factor,
  referenceUnit,
  quantity,
  metric: true,
  calculate: true,
  edit: true,
});
const units = createUnitTable([
  u('kg', 1, 'kg', 'Mass'),
  u('g', 0.001, 'kg', 'Mass'),
  u('m3', 1, 'm3', 'Volume'),
  u('kBq', 1000, 'Bq', 'Radioactivity'),
  u('Bq', 1, 'Bq', 'Radioactivity'),
]);

const cf = (
  substance: string,
  value: number,
  compartment: CharacterizationFactor['compartment'] = 'air',
  subCompartment = '(unspecified)',
  unit = 'kg',
): CharacterizationFactor => ({ compartment, subCompartment, substance, value, unit });
const flow = (
  substance: string,
  compartment: FlowKey['compartment'] = 'air',
  subCompartment = '(unspecified)',
  unit = 'kg',
): FlowKey => ({ substance, compartment, subCompartment, unit });

function method(over: Partial<Method> = {}): Method {
  return {
    name: 'Test method',
    useDamage: false,
    useNormalization: false,
    useWeighting: false,
    useAddition: false,
    impactCategories: [],
    damageCategories: [],
    nwSets: [],
    ...over,
  };
}
const oneCat = (factors: CharacterizationFactor[], name = 'Warming') =>
  method({ impactCategories: [{ name, unit: 'kg Zz', factors }] });

describe('factorsFor', () => {
  it('matches exactly, then falls back to (unspecified) of the same compartment, per category', () => {
    const m = compileMethod(
      method({
        impactCategories: [
          {
            name: 'A',
            unit: 'a',
            factors: [cf('Foo', 2, 'air', 'low population'), cf('Foo', 3)],
          },
          { name: 'B', unit: 'b', factors: [cf('Foo', 5)] },
        ],
      }),
      units,
    );
    expect([...m.factorsFor(flow('Foo', 'air', 'low population'))!]).toEqual([2, 5]);
    expect([...m.factorsFor(flow('Foo', 'air', 'high population'))!]).toEqual([3, 5]);
  });

  it('uses only global CFs: a regional row listed first is ignored, GLO counts as global', () => {
    const m = compileMethod(
      oneCat([
        { ...cf('SO2', 9), location: 'FR' },
        cf('SO2', 1.5),
        { ...cf('NOx', 7), location: 'DE' },
        { ...cf('NH3', 3), location: 'GLO' },
      ]),
      units,
    );
    expect([...m.factorsFor(flow('SO2'))!]).toEqual([1.5]);
    expect(m.factorsFor(flow('NOx'))).toBeUndefined();
    expect([...m.factorsFor(flow('NH3'))!]).toEqual([3]);
  });

  it('lets an explicit zero block the fallback', () => {
    const m = compileMethod(oneCat([cf('Foo', 0, 'air', 'lake'), cf('Foo', 4)]), units);
    expect([...m.factorsFor(flow('Foo', 'air', 'lake'))!]).toEqual([0]);
  });

  it('has no reverse fallback from (unspecified) to a specific sub-compartment', () => {
    const m = compileMethod(oneCat([cf('Foo', 2, 'air', 'lake')]), units);
    expect(m.factorsFor(flow('Foo'))).toBeUndefined();
  });

  it('falls back for raw materials like emissions', () => {
    const m = compileMethod(oneCat([cf('Ore', 7, 'raw')]), units);
    expect([...m.factorsFor(flow('Ore', 'raw', 'in ground'))!]).toEqual([7]);
  });

  it('ignores case and whitespace in names and sub-compartments', () => {
    const m = compileMethod(oneCat([cf(' Foo Bar ', 2, 'air', ' Lake ')]), units);
    expect([...m.factorsFor(flow('foo bar', 'air', 'LAKE'))!]).toEqual([2]);
  });

  it('requires the compartment to match', () => {
    const m = compileMethod(oneCat([cf('Foo', 2, 'air')]), units);
    expect(m.factorsFor(flow('Foo', 'water'))).toBeUndefined();
  });

  it('converts a CF per g to per kg and per kBq to per Bq', () => {
    const m = compileMethod(
      oneCat([
        cf('Foo', 2, 'air', '(unspecified)', 'g'),
        cf('Rn', 3, 'air', '(unspecified)', 'kBq'),
      ]),
      units,
    );
    expect(m.factorsFor(flow('Foo'))![0]).toBeCloseTo(2000);
    expect(m.factorsFor(flow('Rn', 'air', '(unspecified)', 'Bq'))![0]).toBeCloseTo(0.003);
  });

  it('does not apply a CF whose reference unit differs from the flow unit', () => {
    const m = compileMethod(
      oneCat([cf('Foo', 2, 'air', 'lake', 'm3'), cf('Foo', 3, 'air', '(unspecified)', 'kg')]),
      units,
    );
    expect([...m.factorsFor(flow('Foo', 'air', 'lake'))!]).toEqual([3]);
    expect(m.factorsFor(flow('Foo', 'air', '(unspecified)', 'm3'))).toBeUndefined();
  });

  it('keeps the first of duplicate rows', () => {
    const m = compileMethod(oneCat([cf('Foo', 2), cf('Foo', 9)]), units);
    expect([...m.factorsFor(flow('Foo'))!]).toEqual([2]);
  });

  it('returns a fresh array each call', () => {
    const m = compileMethod(oneCat([cf('Foo', 2)]), units);
    m.factorsFor(flow('Foo'))![0] = 99;
    expect(m.factorsFor(flow('Foo'))![0]).toBe(2);
  });
});

describe('characterizationMatrix', () => {
  const m = compileMethod(
    method({
      impactCategories: [
        { name: 'A', unit: 'a', factors: [cf('Foo', 2), cf('Bar', 4, 'water')] },
        { name: 'B', unit: 'b', factors: [cf('Foo', 3)] },
      ],
    }),
    units,
  );
  const flows = [flow('Foo'), flow('Nope'), flow('Bar', 'water', 'river')];

  it('reports flows without any CF as missing', () => {
    expect(characterizationMatrix(m, flows).missing).toEqual([1]);
  });

  it('times a flow vector equals summing factorsFor', () => {
    const { matrix } = characterizationMatrix(m, flows);
    const x = [1.5, 10, 2];
    const expected = new Float64Array(2);
    flows.forEach((f, j) => {
      const fac = m.factorsFor(f);
      fac?.forEach((v, i) => (expected[i]! += v * x[j]!));
    });
    expect([...cscMulVec(matrix, x)]).toEqual([...expected]);
  });
});

describe('damage, normalisation, weighting', () => {
  const full = (over: Partial<Method> = {}): Method =>
    method({
      useDamage: true,
      useNormalization: true,
      useWeighting: true,
      useAddition: true,
      weightingUnit: 'Pt',
      impactCategories: [
        { name: 'Warming', unit: 'kg Zz', factors: [] },
        { name: 'Acid', unit: 'kg Yy', factors: [] },
        { name: 'Orphan', unit: 'kg Xx', factors: [] },
      ],
      damageCategories: [
        {
          name: 'Health',
          unit: 'DALY',
          factors: [
            { impactCategory: 'warming', factor: 2 },
            { impactCategory: ' Acid ', factor: 0.5 },
          ],
        },
        { name: 'Eco', unit: 'PDF', factors: [{ impactCategory: 'Acid', factor: 10 }] },
      ],
      nwSets: [
        {
          name: 'Set One',
          level: 'damage',
          normalization: [{ category: 'Health', value: 0.1 }],
          weighting: [
            { category: 'Health', value: 100 },
            { category: 'Eco', value: 50 },
          ],
        },
      ],
      ...over,
    });

  it('groups impact categories into damage, normalises, weights and sums', () => {
    const m = compileMethod(full(), units, ' set one ');
    expect(m.damageCategories.map((d) => d.name)).toEqual(['Health', 'Eco']);
    expect(m.nwCategories.map((d) => d.name)).toEqual(['Health', 'Eco']);
    expect(m.weightingUnit).toBe('Pt');
    const r = m.assess(Float64Array.of(3, 4, 1000));
    // Health = 2 × 3; Acid is listed under Health too, but counts only in Eco.
    expect([...r.damage!]).toEqual([6, 40]);
    expect(r.normalization![0]).toBeCloseTo(0.6);
    expect(r.normalization![1]).toBe(0); // blank = 0
    expect(r.weighting![0]).toBeCloseTo(60);
    expect(r.weighting![1]).toBe(0);
    expect(r.singleScore).toBeCloseTo(60);
  });

  it('counts an impact category in the last damage category listed, whatever the factors', () => {
    const swapped = full({ damageCategories: [...full().damageCategories].reverse() });
    const r = compileMethod(swapped, units).assess(Float64Array.of(3, 4, 0));
    expect([...r.damage!]).toEqual([0, 8]); // Eco nothing; Health 2 × 3 + 0.5 × 4
  });

  it('adds both factors when one damage category lists an impact category twice', () => {
    const twice = full({
      damageCategories: [
        {
          name: 'Health',
          unit: 'DALY',
          factors: [
            { impactCategory: 'Warming', factor: 2 },
            { impactCategory: 'Warming', factor: 1 },
          ],
        },
      ],
    });
    expect([...compileMethod(twice, units).assess(Float64Array.of(3, 0, 0)).damage!]).toEqual([9]);
  });

  it('gives each impact category the unit of the damage category that counts it', () => {
    const m = compileMethod(full(), units, 'Set One');
    const s = perImpactCategorySteps(m, Float64Array.of(3, 4, 1000));
    expect(s.indicators).toEqual([
      { name: 'Warming', unit: 'DALY' },
      { name: 'Acid', unit: 'PDF' },
    ]);
    expect([...s.damage!]).toEqual([6, 40]);
  });

  it('weights without normalisation when the method does not use it', () => {
    const m = compileMethod(full({ useNormalization: false }), units, 'Set One');
    const r = m.assess(Float64Array.of(3, 4, 0));
    expect(r.normalization).toBeUndefined();
    expect([...r.weighting!]).toEqual([600, 2000]);
    expect(r.singleScore).toBe(2600);
  });

  it('gives no single score without addition', () => {
    const r = compileMethod(full({ useAddition: false }), units, 'Set One').assess(
      Float64Array.of(1, 1, 1),
    );
    expect(r.weighting).toBeDefined();
    expect(r.singleScore).toBeUndefined();
  });

  it('gives a single score of 0 for all-zero weights', () => {
    const set = { name: 'Zero', level: 'damage' as const, normalization: [], weighting: [] };
    const r = compileMethod(full({ nwSets: [set] }), units, 'Zero').assess(
      Float64Array.of(1, 1, 1),
    );
    expect(r.singleScore).toBe(0);
  });

  it('skips normalisation and weighting without an NW set', () => {
    const r = compileMethod(full(), units).assess(Float64Array.of(1, 1, 1));
    expect(r.damage).toBeDefined();
    expect(r.normalization).toBeUndefined();
    expect(r.weighting).toBeUndefined();
    expect(r.singleScore).toBeUndefined();
  });

  it('throws on an unknown NW set, listing the available ones', () => {
    expect(() => compileMethod(full(), units, 'Missing')).toThrow(/"Set One"/);
  });

  it('throws when a damage factor names an unknown impact category', () => {
    const bad = full({
      damageCategories: [
        { name: 'Health', unit: 'DALY', factors: [{ impactCategory: 'Nope', factor: 1 }] },
      ],
    });
    expect(() => compileMethod(bad, units)).toThrow(/Nope/);
  });

  it('works at impact level for methods without damage', () => {
    const m = compileMethod(
      method({
        useNormalization: true,
        useWeighting: true,
        useAddition: true,
        weightingUnit: 'Pt',
        impactCategories: [
          { name: 'Warming', unit: 'kg Zz', factors: [] },
          { name: 'Acid', unit: 'kg Yy', factors: [] },
        ],
        nwSets: [
          {
            name: 'S',
            level: 'impact',
            normalization: [
              { category: 'Warming', value: 0.5 },
              { category: 'Acid', value: 2 },
            ],
            weighting: [
              { category: 'Warming', value: 10 },
              { category: 'Acid', value: 1 },
            ],
          },
        ],
      }),
      units,
      'S',
    );
    expect(m.damageCategories).toEqual([]);
    expect(m.nwCategories.map((c) => c.name)).toEqual(['Warming', 'Acid']);
    const r = m.assess(Float64Array.of(4, 3));
    expect(r.damage).toBeUndefined();
    expect([...r.normalization!]).toEqual([2, 6]);
    expect([...r.weighting!]).toEqual([20, 6]);
    expect(r.singleScore).toBe(26);
  });
});
