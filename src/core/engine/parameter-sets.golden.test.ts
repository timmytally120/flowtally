/**
 * Parameter sets against the reference results for made-up models
 * (`test/fixtures/golden-synthetic/`).
 *
 * B32: one life cycle calculated three times, each time with other stored parameter values.
 * One calculation with three sets must give the three results side by side. It also pins that an
 * input with the amount 0 gets no Analyze column, and comparisons with `and`.
 *
 * B23: a set changes only the parameter it names: the life cycle's own `dist`, not the project's.
 *
 * For every fixture with parameters: a set with the stored values gives the calculation without
 * sets, in every table and network.
 */
import { describe, expect, it } from 'vitest';
import type { CalculationSetup, Method, ParameterRef, ParameterSets } from '../model';
import { toReference } from '../model';
import {
  expectInventory,
  loadFixture,
  loadModel,
  roundingOf,
  setupOf,
  type ExpectedCase,
} from '../../../test/helpers/golden-synthetic';
import { calculate } from './calculate';
import type { LcaModel } from './model';
import { buildNetwork } from './network';
import { calculateSetup, type SetupResult } from './parameter-sets';
import { checksTable, inventoryTable, processContributionTable, resultTables } from './results';

const dist: ParameterRef = {
  level: 'stage',
  library: 'EXAMPLE',
  owner: 'B32 LC',
  name: 'dist',
};
const grade: ParameterRef = { level: 'project', library: 'EXAMPLE', name: 'grade' };

/** Each column of the result equals the Total of its reference case, substance by substance. */
function expectTotals(r: SetupResult, model: LcaModel, cases: readonly ExpectedCase[]): void {
  const table = inventoryTable(r);
  const seen = new Set<string>();
  cases.forEach((c, column) => {
    for (const e of c.rows) {
      const row = table.rows.find((x) => x.key[0] === e.substance);
      const want = toReference(e.values[0]!, e.unit, model.units);
      const got = row ? toReference(row.values[column]!, row.unit, model.units).value : 0;
      expect(Math.abs(got - want.value), `${c.experiment}: ${e.substance}`).toBeLessThanOrEqual(
        want.value === 0 ? 0 : 1e-9 * want.value + roundingOf(e.values[0]!, e.unit, model.units),
      );
      seen.add(e.substance);
    }
  });
  expect(table.rows.filter((x) => !seen.has(x.key[0]!))).toEqual([]);
}

describe('Synthetic golden: fixture B32', () => {
  const { cases } = loadFixture('b32');
  const files = ['model.json', 'model-2.json', 'model-3.json'];

  it.each(cases.map((c, i) => [c.experiment, c, files[i]!] as const))(
    '%s: an input with the amount 0 has no column',
    (_name, c, file) => {
      const model = loadModel('b32', file);
      expectInventory(model, c, model.units);
    },
  );

  const parameterSets: ParameterSets = {
    parameters: [dist, grade],
    sets: [
      { name: 'Regional', values: [500, 3] },
      { name: 'Local', values: [100, 3] },
      { name: 'Abroad', values: [1500, 4] },
    ],
  };

  it.each(files)(
    'one calculation with three sets gives the three reference results (%s)',
    (file) => {
      // Whatever is stored: the sets' values count.
      const model = loadModel('b32', file);
      const before = structuredClone(model.libraries);
      const r = calculateSetup(
        model,
        { ...setupOf(cases[0]!, 'EXAMPLE'), parameterSets },
        undefined,
      );
      expect(r.columns.map((c) => c.name)).toEqual(['Regional', 'Local', 'Abroad']);
      expectTotals(r, model, cases);
      expect(model.libraries).toEqual(before);
    },
  );
});

describe('Synthetic golden: fixture B23 with sets', () => {
  it('a set for the life cycle’s own parameter leaves the project’s one of that name alone', () => {
    const { model, cases } = loadFixture('b23');
    const lc = cases.find((c) => c.product === 'B23 LC')!;
    const own: ParameterRef = {
      level: 'stage',
      library: 'EXAMPLE',
      owner: 'B23 LC',
      name: 'dist',
    };
    const project: ParameterRef = { level: 'project', library: 'EXAMPLE', name: 'dist' };
    const run = (ref: ParameterRef, value: number) =>
      calculateSetup(
        model,
        {
          ...setupOf(lc, 'EXAMPLE'),
          parameterSets: { parameters: [ref], sets: [{ name: 'Set', values: [value] }] },
        },
        undefined,
      );
    // The 450 g of methane is linear in the life cycle's `dist` (450), its 100 g of carbon
    // dioxide in the project's `dist` (100).
    const grams = (r: SetupResult) =>
      Object.fromEntries(
        inventoryTable(r).rows.map((x) => [x.key[0]!, x.values[0]! * 1000] as const),
      ) as Record<string, number>;
    const ownSet = grams(run(own, 225));
    expect(ownSet['Methane, fossil']).toBeCloseTo(225, 9);
    expect(ownSet['Carbon dioxide, fossil']).toBeCloseTo(100, 9);
    const projectSet = grams(run(project, 40));
    expect(projectSet['Methane, fossil']).toBeCloseTo(450, 9);
    expect(projectSet['Carbon dioxide, fossil']).toBeCloseTo(40, 9);
  });
});

describe('Parameter sets with the stored values', () => {
  /** Every stored input parameter, with its value. */
  function stored(model: LcaModel): { ref: ParameterRef; value: number }[] {
    return model.libraries.flatMap((l) => {
      const of = (ref: Omit<ParameterRef, 'name'>, list: (typeof l)['parameters']) =>
        list.flatMap((p) =>
          p.kind === 'input' ? [{ ref: { ...ref, name: p.name }, value: p.value }] : [],
        );
      return [
        ...of(
          { level: 'database' },
          l.parameters.filter((p) => p.scope === 'database'),
        ),
        ...of(
          { level: 'project', library: l.name },
          l.parameters.filter((p) => p.scope === 'project'),
        ),
        ...l.processes.flatMap((p) =>
          of({ level: 'process', library: l.name, owner: p.products[0]?.name ?? '' }, p.parameters),
        ),
        ...l.stages.flatMap((s) =>
          of({ level: 'stage', library: l.name, owner: s.products[0]!.name }, s.parameters),
        ),
      ];
    });
  }

  /** A made-up method with damage, normalisation and weighting over the model's substances. */
  function madeUpMethod(model: LcaModel): Method {
    const substances = [
      ...new Set(
        model.libraries.flatMap((l) =>
          l.processes.flatMap((p) => p.elementary.map((e) => e.substance)),
        ),
      ),
    ].slice(0, -1); // the last one has no factor, for the Checks table
    const nw = (f: number) => [
      { category: 'Damage A', value: f },
      { category: 'Damage B', value: 2 * f },
    ];
    return {
      name: 'Made up',
      useDamage: true,
      useNormalization: true,
      useWeighting: true,
      useAddition: true,
      weightingUnit: 'Pt',
      impactCategories: ['Odd', 'Even'].map((name, k) => ({
        name,
        unit: 'pt',
        factors: substances.map((substance, i) => ({
          compartment: 'air' as const,
          subCompartment: '(unspecified)',
          substance,
          value: (i + 1) * (k + 1),
          unit: 'kg',
        })),
      })),
      damageCategories: [
        { name: 'Damage A', unit: 'd', factors: [{ impactCategory: 'Odd', factor: 3 }] },
        { name: 'Damage B', unit: 'd', factors: [{ impactCategory: 'Even', factor: 5 }] },
      ],
      nwSets: [{ name: 'NW', level: 'damage', normalization: nw(0.5), weighting: nw(4) }],
    };
  }

  const fixtures = [
    ['b14', 'model.json'],
    ['b23', 'model.json'],
    ['b24', 'model.json'],
    ['b24', 'model-2.json'],
    ['b32', 'model.json'],
    ['b32', 'model-2.json'],
    ['b32', 'model-3.json'],
  ] as const;
  const products = (model: LcaModel) =>
    model.libraries.flatMap((l) => [
      ...l.processes.flatMap((p) =>
        p.products.map((x) => ({ product: x.name, unit: x.unit, project: l.name })),
      ),
      ...l.stages.map((s) => ({
        product: s.products[0]!.name,
        unit: s.products[0]!.unit,
        project: l.name,
      })),
    ]);
  const cases = fixtures.flatMap(([folder, file]) =>
    products(loadModel(folder, file)).map((p) => [folder, file, p.product, p] as const),
  );

  it.each(cases)('%s/%s, %s: every table and network is the same', (folder, file, _name, p) => {
    const model = loadModel(folder, file);
    const method = madeUpMethod(model);
    const setup: CalculationSetup = {
      name: p.product,
      calculation: 'analyze',
      method: { method: method.name, nwSet: 'NW' },
      products: [{ ...p, amount: 2 }],
      perSubCompartment: false,
      excludeInfrastructure: false,
      excludeLongTerm: false,
      chartOptions: {},
    };
    const values = stored(model);
    expect(values.length).toBeGreaterThan(0);
    const plain = calculate(model, setup, method);
    const sets = calculateSetup(
      model,
      {
        ...setup,
        parameterSets: {
          parameters: values.map((v) => v.ref),
          sets: [{ name: 'Stored', values: values.map((v) => v.value) }],
        },
      },
      method,
    );
    const [total] = plain.columns;
    const only = { ...plain, columns: [{ ...total!, name: 'Stored' }] };
    const body = (t: ReturnType<typeof inventoryTable> | undefined) =>
      t && { keys: t.keyColumns, columns: t.valueColumns, rows: t.rows };
    const every = (r: Parameters<typeof resultTables>[0]) => [
      ...Object.values(resultTables(r)).map(body),
      ...Object.values(resultTables(r, { perImpactCategory: true })).map(body),
      body(checksTable(r)),
      body(processContributionTable(r)),
      body(processContributionTable(r, { step: 'Characterization', category: 'Even' })),
    ];
    // Rows only the plain calculation's other columns need are at 0 in the Total.
    expect(every(sets)).toEqual(every(only));
    const at = sets.origin[0]!;
    const network = buildNetwork(sets.runs[at.run]!.result, at.column);
    const reference = buildNetwork(plain, 0);
    expect([...network.nodes]).toEqual([...reference.nodes]);
    expect(network.edges).toEqual(reference.edges);
    expect(network.total).toEqual(reference.total);
  });
});
