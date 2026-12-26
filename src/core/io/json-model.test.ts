import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { expectInventory, loadFixture } from '../../../test/helpers/golden-synthetic';
import { calculateSetup, resultTables } from '../engine';
import type { CalculationSetup } from '../model';
import { readJsonMethod, readJsonModel } from './json-model';

const file = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const read = (path: string): unknown => JSON.parse(fs.readFileSync(file(path), 'utf8'));

const kg = { name: 'kg', factor: 1, referenceUnit: 'kg', quantity: 'Mass' };
const withProcess = (process: object) => ({
  units: [kg],
  libraries: [{ name: 'L', processes: [process] }],
});

describe('the JSON model of the examples', () => {
  it('gives the numbers of the README', () => {
    const model = readJsonModel(read('examples/bracket.json'));
    const method = readJsonMethod(read('examples/method.json'));
    const setup: CalculationSetup = {
      name: 'Bracket',
      calculation: 'analyze',
      products: [{ amount: 1, unit: 'p', product: 'Bracket', project: 'Example' }],
      method: { method: method.name, nwSet: 'Example weights' },
      perSubCompartment: false,
      excludeInfrastructure: false,
      excludeLongTerm: false,
      chartOptions: {},
    };
    const r = calculateSetup(model, setup, method);
    const tables = resultTables(r);
    expect(r.diagnostics).toEqual([]);
    expect(tables.characterization!.valueColumns).toEqual([
      'Total',
      'Bracket',
      'Steel',
      'Electricity',
    ]);
    const near = (values: readonly number[], expected: number[]) =>
      expected.forEach((e, i) => expect(values[i]).toBeCloseTo(e, 12));
    near(tables.characterization!.rows[0]!.values, [1.83, 0.28, 1.15, 0.4]);
    near(tables.characterization!.rows[1]!.values, [0.002, 0, 0.001, 0.001]);
    near(tables.weighting!.rows[0]!.values, [11.78, 1.68, 7.3, 2.8]);
  });
});

describe('readJsonModel', () => {
  it('reads every reference model unchanged', () => {
    const root = file('test/fixtures/golden-synthetic');
    const folders = fs.readdirSync(root).filter((f) => !f.endsWith('.md'));
    expect(folders.length).toBeGreaterThan(10);
    for (const folder of folders) {
      const { model, cases, method } = loadFixture(folder);
      const own = readJsonModel(read(`test/fixtures/golden-synthetic/${folder}/model.json`));
      expect(own, folder).toEqual(model);
      const [first] = cases.filter((c) => !c.indicator);
      if (first) expectInventory(own, first, own.units);
      if (method) {
        const json = read(`test/fixtures/golden-synthetic/${folder}/method.json`);
        expect(readJsonMethod(json), folder).toEqual(method);
      }
    }
  });

  it('fills in what a calculation can do without', () => {
    const model = readJsonModel(
      withProcess({
        name: 'P',
        products: [{ name: 'P', amount: 1, unit: 'kg' }],
        elementary: [{ section: 'emissionsToAir', substance: 'X', amount: 1, unit: 'kg' }],
      }),
    );
    const [p] = model.libraries[0]!.processes;
    expect(p).toMatchObject({ kind: 'unit', infrastructure: false, technosphere: [] });
    expect(p!.products[0]!.allocation).toBe(100);
    expect(p!.elementary[0]!.subCompartment).toBe('(unspecified)');
  });

  it('refuses a misspelt field or section and names its place', () => {
    expect(() => readJsonModel(withProcess({ name: 'P', emissions: [] }))).toThrow(
      'libraries[0], processes[0]: unknown field "emissions"',
    );
    const bad = { section: 'emissionToAir', substance: 'X', amount: 1, unit: 'kg' };
    expect(() => readJsonModel(withProcess({ name: 'P', elementary: [bad] }))).toThrow(
      'libraries[0], processes[0] "P", elementary[0]: "section" is "emissionToAir"',
    );
  });

  it('refuses a missing field, a wrong shape and a parameter without a value', () => {
    expect(() => readJsonModel({ libraries: [] })).toThrow('model: "units" is missing');
    expect(() => readJsonModel(withProcess({ name: 'P', products: {} }))).toThrow(
      'products: expected a list',
    );
    expect(() => readJsonModel([])).toThrow('model: expected an object');
    expect(() =>
      readJsonModel({ units: [kg], libraries: [{ name: 'L', parameters: [{ name: 'a' }] }] }),
    ).toThrow('a parameter needs a "value" or an "expression"');
  });
});

describe('readJsonModel checks what the engine would leave out', () => {
  const parameter = (p: object) => () =>
    readJsonModel({ units: [kg], libraries: [{ name: 'L', parameters: [p] }] });

  it('refuses a parameter whose kind or scope does not fit', () => {
    expect(parameter({ name: 'a', kind: 'calculated', value: 3 })).toThrow(
      '"kind" is "calculated"',
    );
    expect(parameter({ name: 'a', kind: 'input', expression: '2' })).toThrow('"kind" is "input"');
    expect(parameter({ name: 'a', value: '1,5' })).toThrow('"value" is "1,5". It must be a number');
    expect(parameter({ name: 'a', scope: 'projct', value: 1 })).toThrow('"scope" is "projct"');
    expect(parameter({ name: 'a', scope: 'process', value: 1 })).toThrow(
      'a parameter here has the scope project or database',
    );
  });

  it('refuses a flag in quotes and an empty amount', () => {
    expect(() => readJsonModel(withProcess({ name: 'P', infrastructure: 'No' }))).toThrow(
      '"infrastructure" is "No". It must be true or false',
    );
    const products = [{ name: 'P', amount: null, unit: 'kg' }];
    expect(() => readJsonModel(withProcess({ name: 'P', products }))).toThrow(
      '"amount" is null. It must be a number or an expression in quotes',
    );
  });

  it('refuses an uncertainty that could not be drawn from', () => {
    const line = (uncertainty: object) => () =>
      readJsonModel(
        withProcess({
          name: 'P',
          technosphere: [
            { section: 'materialsFuels', name: 'Q', amount: 1, unit: 'kg', uncertainty },
          ],
        }),
      );
    expect(line({ distribution: 'log-normal', sd2: 1.5 })).toThrow(
      '"distribution" is "log-normal"',
    );
    expect(line({ distribution: 'lognormal' })).toThrow('uncertainty: "sd2" is missing');
    expect(line({ distribution: 'uniform', min: 1 })).toThrow('uncertainty: "max" is missing');
    expect(line({ distribution: 'normal', sd2: 0.1 })).not.toThrow();
  });

  it('knows a waste scenario by its output, and refuses a category type that contradicts it', () => {
    const wasteOutput = { kind: 'scenario', name: 'W', amount: 1, unit: 'kg' };
    const type = (p: object) => readJsonModel(withProcess(p)).libraries[0]!.processes[0]!;
    expect(type({ name: 'W', wasteOutput }).categoryType).toBe('Waste scenario');
    const treatment = { ...wasteOutput, kind: 'treatment' };
    expect(type({ name: 'W', wasteOutput: treatment }).categoryType).toBe('Waste treatment');
    expect(() => type({ name: 'W', categoryType: 'Material', wasteOutput })).toThrow('go together');
    expect(() => type({ name: 'W', categoryType: 'Waste scenario' })).toThrow('go together');
  });
});

describe('readJsonMethod', () => {
  const category = (name: string) => ({ name, unit: 'kg', factors: [] });
  const withSet = (set: object, more: object = {}) =>
    readJsonMethod({
      name: 'M',
      impactCategories: [category('C')],
      nwSets: [{ name: 'S', level: 'impact', ...set }],
      ...more,
    });

  it('uses only the steps of a set that have values', () => {
    const values = [{ category: 'c', value: 2 }];
    expect(withSet({ weighting: values })).toMatchObject({
      useNormalization: false,
      useWeighting: true,
      useAddition: true,
    });
    expect(withSet({ normalization: values })).toMatchObject({
      useNormalization: true,
      useWeighting: false,
      useAddition: false,
    });
  });

  it('refuses a set that would count as 0', () => {
    expect(() => withSet({ weighting: [{ category: 'Climat', value: 1 }] })).toThrow(
      '"Climat" is not an impact category of this method. Choose: C',
    );
    const damageCategories = [category('D')];
    expect(() => withSet({}, { damageCategories })).toThrow('"level" must be "damage"');
    expect(() => withSet({}, { useDamage: true })).toThrow('has no damage categories');
    expect(() => withSet({}, { useDamage: 'false' })).toThrow('It must be true or false');
  });

  it('refuses a factor that is not a number', () => {
    const factors = [{ compartment: 'air', substance: 'X', value: null, unit: 'kg' }];
    expect(() =>
      readJsonMethod({ name: 'M', impactCategories: [{ ...category('C'), factors }] }),
    ).toThrow('impactCategories[0] "C", factors[0]: "value" is null. It must be a number');
  });

  it('uses a step when the method has data for it', () => {
    const category = { name: 'C', unit: 'kg', factors: [] };
    expect(readJsonMethod({ name: 'M', impactCategories: [category] })).toMatchObject({
      useDamage: false,
      useNormalization: false,
      useWeighting: false,
    });
  });

  it('refuses a factor in an unknown compartment', () => {
    const factor = { compartment: 'sky', substance: 'X', value: 1, unit: 'kg' };
    const category = { name: 'C', unit: 'kg', factors: [factor] };
    expect(() => readJsonMethod({ name: 'M', impactCategories: [category] })).toThrow(
      '"compartment" is "sky"',
    );
  });
});
