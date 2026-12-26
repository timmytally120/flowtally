import { describe, expect, it } from 'vitest';
import type { Parameter, Process } from '../../../core/model';
import {
  blankCalculatedParameter,
  blankInputParameter,
  blankProcess,
  blankTechnosphere,
  moveWithin,
  nextMetadataKey,
  withCategoryType,
} from './sections';
import { checkAmount, nameSet, validateParameterList, validateProcess } from './validate';

const none = new Set<string>();
const process = (patch: Partial<Process> = {}): Process => ({
  ...blankProcess(),
  name: 'P',
  products: [{ ...blankProcess().products[0]!, name: 'Out' }],
  ...patch,
});
const paths = (e: { path: string }[]) => e.map((x) => x.path);

describe('checkAmount', () => {
  it('accepts numbers, numeric text and known expressions', () => {
    expect(checkAmount(2, none)).toBeUndefined();
    expect(checkAmount('1.5e-3', none)).toBeUndefined();
    expect(checkAmount('Steel_mass*2', new Set(['steel_mass']))).toBeUndefined();
  });
  it('rejects syntax errors, unknown names and non-finite numbers', () => {
    expect(checkAmount('steel_mass*', new Set(['steel_mass']))).toBeTruthy();
    expect(checkAmount('foo+1', none)).toMatch(/Unknown parameter 'foo'/);
    expect(checkAmount(Number.NaN, none)).toBeTruthy();
    expect(checkAmount('  ', none)).toBeTruthy();
  });
});

describe('validateProcess', () => {
  it('accepts a minimal process', () => {
    expect(validateProcess(process(), none)).toEqual([]);
  });

  it('requires names and units', () => {
    const e = validateProcess(
      process({ name: '', technosphere: [{ ...blankTechnosphere('materialsFuels'), unit: '' }] }),
      none,
    );
    expect(paths(e)).toEqual(['name', 'technosphere.0.name', 'technosphere.0.unit']);
  });

  it('marks a unit the Units table lacks, once the table is known', () => {
    const p = process({
      products: [{ ...process().products[0]!, unit: 'Kg' }],
      technosphere: [{ ...blankTechnosphere('materialsFuels'), name: 'Steel', unit: 'kg' }],
    });
    const knownUnit = (u: string) => u === 'kg';
    const e = validateProcess(p, none, { knownUnit });
    expect(e).toEqual([
      { path: 'products.0.unit', message: 'Unknown unit; pick one from the list' },
    ]);
    // Before the table has loaded nothing is marked; a blank unit stays "required".
    expect(validateProcess(p, none)).toEqual([]);
    const blank = process({ products: [{ ...process().products[0]!, unit: '' }] });
    expect(validateProcess(blank, none, { knownUnit })[0]?.message).toBe('Unit is required');
  });

  it('checks expressions against process and file-level parameters', () => {
    const p = process({
      technosphere: [
        { ...blankTechnosphere('materialsFuels'), name: 'Steel', amount: 'mass*k' },
        { ...blankTechnosphere('materialsFuels'), name: 'Steel', amount: 'mass*zz' },
      ],
      parameters: [{ ...blankInputParameter('process'), name: 'K', value: 2 }],
    });
    const e = validateProcess(p, new Set(['mass']));
    expect(paths(e)).toEqual(['technosphere.1.amount']);
  });

  it('flags allocation that does not add up with several products', () => {
    const prod = process().products[0]!;
    const two = process({
      products: [
        { ...prod, allocation: 60 },
        { ...prod, name: 'B', allocation: 30 },
      ],
    });
    expect(validateProcess(two, none)[0]?.message).toMatch(/90 %/);
    const ok = process({
      products: [
        { ...prod, allocation: 60 },
        { ...prod, name: 'B', allocation: 40 },
      ],
    });
    expect(validateProcess(ok, none)).toEqual([]);
  });

  it('flags a single product that is not at 100 %, e.g. after deleting a co-product (B16)', () => {
    const prod = process().products[0]!;
    const left = process({ products: [{ ...prod, allocation: 60 }] });
    expect(validateProcess(left, none).map((e) => [e.path, e.message])).toEqual([
      ['products.sum', 'Allocation adds up to 60 %, not 100 %'],
    ]);
    expect(
      validateProcess(process({ products: [{ ...prod, allocation: 0 }] }), none)[0]?.message,
    ).toMatch(/0 %, not 100 %/);
    expect(validateProcess(process({ products: [{ ...prod, allocation: 100 }] }), none)).toEqual(
      [],
    );
  });

  it('checks remaining waste adds up to 100 for waste scenarios', () => {
    const base = withCategoryType(process(), 'Waste scenario');
    const named = { ...base, wasteOutput: { ...base.wasteOutput!, name: 'Scenario' } };
    const frac = (percentage: number) => ({
      section: 'remainingWaste' as const,
      destination: 'Landfill',
      percentage,
    });
    expect(
      validateProcess({ ...named, wasteFractions: [frac(60), frac(30)] }, none).map((e) => [
        e.path,
        e.message,
      ]),
    ).toEqual([['wasteFractions.sum', 'Remaining waste adds up to 90 %, not 100 %']]);
    expect(validateProcess({ ...named, wasteFractions: [frac(60), frac(40)] }, none)).toEqual([]);
    // A separated row treats nothing without a waste type or material.
    const separated = (wasteType?: string) => ({
      ...frac(50),
      section: 'separatedWaste' as const,
      ...(wasteType !== undefined && { wasteType }),
    });
    const rows = [frac(100), separated(), separated(' '), separated('Glass')];
    expect(validateProcess({ ...named, wasteFractions: rows }, none).map((e) => e.path)).toEqual([
      'wasteFractions.1.wasteType',
      'wasteFractions.2.wasteType',
    ]);
  });

  it('validates uncertainty per distribution', () => {
    const t = (uncertainty: NonNullable<Process['technosphere'][number]['uncertainty']>) =>
      process({
        technosphere: [{ ...blankTechnosphere('materialsFuels'), name: 'S', uncertainty }],
      });
    expect(validateProcess(t({ distribution: 'lognormal', sd2: 0.5 }), none)).toHaveLength(1);
    expect(validateProcess(t({ distribution: 'lognormal', sd2: 1.5 }), none)).toEqual([]);
    expect(validateProcess(t({ distribution: 'normal', sd2: -1 }), none)).toHaveLength(1);
    expect(validateProcess(t({ distribution: 'triangle', min: 3, max: 1 }), none)).toHaveLength(1);
    expect(validateProcess(t({ distribution: 'uniform', min: 1 }), none)).toHaveLength(1);
    expect(validateProcess(t({ distribution: 'uniform', min: 1, max: 2 }), none)).toEqual([]);
  });
});

describe('validateParameterList', () => {
  const input = (name: string, scope: Parameter['scope'] = 'process'): Parameter => ({
    ...blankInputParameter(scope),
    name,
  });
  const calc = (name: string, expression: string, scope: Parameter['scope'] = 'process') => ({
    ...blankCalculatedParameter(scope),
    name,
    expression,
  });

  it('rejects duplicate names case-insensitively, bad and reserved names', () => {
    const e = validateParameterList([input('a'), input('A'), input('1x'), input('min')], 'p', none);
    expect(paths(e)).toEqual(['p.1.name', 'p.2.name', 'p.3.name']);
  });

  it('refuses names an expression cannot read, naming the character', () => {
    const e = validateParameterList(
      [input('co₂_share'), input('area_m²'), input('面积'), input('co2_share'), input('é_rate')],
      'p',
      none,
    );
    expect(e).toEqual([
      { path: 'p.0.name', message: "'₂' can't be used in a name. Use letters, digits 0–9 and _" },
      { path: 'p.1.name', message: "'²' can't be used in a name. Use letters, digits 0–9 and _" },
      { path: 'p.2.name', message: "'面' can't be used in a name. Use letters, digits 0–9 and _" },
    ]);
    expect(validateParameterList([input('1x')], 'p', none)).toEqual([
      { path: 'p.0.name', message: 'Start with a letter or _' },
    ]);
  });

  it('allows forward references but flags unknown names and cycles', () => {
    expect(validateParameterList([calc('a', 'b*2'), input('b')], 'p', none)).toEqual([]);
    expect(paths(validateParameterList([calc('a', 'zz')], 'p', none))).toEqual(['p.0.expression']);
    const cyc = validateParameterList([calc('a', 'b'), calc('b', 'a')], 'p', none);
    expect(cyc).toHaveLength(1);
    expect(cyc[0]?.message).toMatch(/Cycle/);
  });

  it('lets project parameters use database parameters but not the reverse', () => {
    const database = [input('d', 'database'), calc('q', 'p', 'database')];
    const project = [calc('p', 'd+1', 'project')];
    expect(paths(validateParameterList(project, 'p', nameSet(database)))).toEqual([]);
    expect(paths(validateParameterList(database, 'p', none))).toEqual(['p.1.expression']);
  });
});

describe('row helpers', () => {
  it('moves a row within its group only', () => {
    const rows = [
      { section: 'a', n: 1 },
      { section: 'b', n: 2 },
      { section: 'a', n: 3 },
    ];
    const moved = moveWithin(rows, 2, -1, (r) => r.section === 'a');
    expect(moved.map((r) => r.n)).toEqual([3, 2, 1]);
    expect(moveWithin(rows, 0, -1, (r) => r.section === 'a').map((r) => r.n)).toEqual([1, 2, 3]);
  });

  it('suggests the next free documentation label', () => {
    expect(nextMetadataKey({ Status: 'x' })).toBe('Time period');
  });

  it('converts between product and waste output when the category type changes', () => {
    const w = withCategoryType(process(), 'Waste treatment');
    expect(w.products).toEqual([]);
    expect(w.wasteOutput?.name).toBe('Out');
    const back = withCategoryType(w, 'Material');
    expect(back.wasteOutput).toBeUndefined();
    expect(back.products[0]?.name).toBe('Out');
  });
});
