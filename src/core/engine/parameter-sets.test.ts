/** Parameter sets on small made-up models; reference numbers: `parameter-sets.golden.test.ts`. */
import { describe, expect, it } from 'vitest';
import {
  createUnitTable,
  firstParameterSetProblem,
  parameterRefText,
  parameterSetProblems,
  readParameterSets,
  type CalculationSetup,
  type Method,
  type Parameter,
  type ParameterRef,
  type ParameterSets,
  type Process,
  type ProductStage,
  type Unit,
} from '../model';
import { calculate } from './calculate';
import type { LcaModel } from './model';
import { buildNetwork } from './network';
import { usedParameters } from './parameter-scan';
import { calculateSetup } from './parameter-sets';
import { checksTable, inventoryTable, processContributionTable, resultTables } from './results';
import { EngineError } from './types';

const unit = (name: string, quantity: string): Unit => ({
  name,
  factor: 1,
  referenceUnit: name,
  quantity,
  metric: true,
  calculate: true,
  edit: false,
});
const units = createUnitTable([unit('kg', 'Mass'), unit('p', 'Amount'), unit('Pt', 'Indicator')]);
const input = (name: string, value: number, scope: Parameter['scope'] = 'process'): Parameter => ({
  kind: 'input',
  scope,
  name,
  value,
  hidden: false,
});
const calculated = (
  name: string,
  expression: string,
  scope: Parameter['scope'] = 'process',
): Parameter => ({ kind: 'calculated', scope, name, expression });

/** `name`: 1 kg, with inputs `{ product: amount }` and emissions `{ substance: amount }`. */
const process = (
  name: string,
  inputs: Record<string, number | string>,
  emissions: Record<string, number | string>,
  extra: Partial<Process> = {},
): Process => ({
  kind: 'unit',
  categoryType: 'Material',
  name: `${name}, process`,
  infrastructure: false,
  metadata: {},
  externalDocuments: [],
  literatureReferences: [],
  products: [
    { name, amount: 1, unit: 'kg', allocation: 100, wasteType: 'not defined', category: '' },
  ],
  technosphere: Object.entries(inputs).map(([product, amount]) => ({
    section: 'materialsFuels',
    name: product,
    amount,
    unit: 'kg',
  })),
  elementary: Object.entries(emissions).map(([substance, amount]) => ({
    section: 'emissionsToAir',
    substance,
    subCompartment: '(unspecified)',
    amount,
    unit: 'kg',
  })),
  wasteFractions: [],
  parameters: [],
  ...extra,
});
const waste = (
  name: string,
  kind: 'treatment' | 'scenario',
  extra: Partial<Process> = {},
): Process =>
  process(
    name,
    {},
    {},
    {
      categoryType: kind === 'treatment' ? 'Waste treatment' : 'Waste scenario',
      products: [],
      wasteOutput: {
        kind,
        name,
        amount: 1,
        unit: 'kg',
        wasteType: 'All waste types',
        category: '',
      },
      ...extra,
    },
  );
const stage = (
  stageType: ProductStage['stageType'],
  name: string,
  lines: ProductStage['lines'],
  parameters: Parameter[] = [],
): ProductStage => ({
  stageType,
  products: [{ name, amount: 1, unit: 'p', category: '' }],
  lines,
  parameters,
  unverified: false,
});

const factor = (substance: string, value: number) => ({
  compartment: 'air' as const,
  subCompartment: '(unspecified)',
  substance,
  value,
  unit: 'kg',
});
const method: Method = {
  name: 'M',
  useDamage: false,
  useNormalization: false,
  useWeighting: false,
  useAddition: false,
  impactCategories: [
    { name: 'GW', unit: 'kg CO2 eq', factors: [factor('CO2', 1), factor('CH4', 10)] },
  ],
  damageCategories: [],
  nwSets: [],
};
const setupFor = (
  products: readonly string[],
  parameterSets?: ParameterSets,
  extra: Partial<CalculationSetup> = {},
): CalculationSetup => ({
  name: 'S',
  calculation: products.length > 1 ? 'compare' : 'analyze',
  method: { method: 'M' },
  products: products.map((product) => ({
    amount: 1,
    unit: product.startsWith('Stage') ? 'p' : 'kg',
    product,
    project: 'FG',
  })),
  perSubCompartment: false,
  excludeInfrastructure: false,
  excludeLongTerm: false,
  chartOptions: {},
  ...(parameterSets && { parameterSets }),
  ...extra,
});
const sets = (parameters: ParameterRef[], values: Record<string, number[]>): ParameterSets => ({
  parameters,
  sets: Object.entries(values).map(([name, v]) => ({ name, values: v })),
});
const own = (owner: string, name: string): ParameterRef => ({
  level: 'process',
  library: 'FG',
  owner,
  name,
});
const model = (
  fg: { processes?: Process[]; stages?: ProductStage[]; parameters?: Parameter[] },
  bg: Process[] = [],
  databaseParameters?: Parameter[],
): LcaModel => ({
  units,
  ...(databaseParameters && { databaseParameters }),
  libraries: [
    { name: 'FG', processes: [], stages: [], parameters: [], ...fg },
    { name: 'BG', processes: bg, stages: [], parameters: [] },
  ],
});
const rowsOf = (t: { rows: readonly { key: readonly string[]; values: readonly number[] }[] }) =>
  Object.fromEntries(t.rows.map((r) => [r.key[0]!, r.values])) as Record<string, readonly number[]>;
const failure = (fn: () => unknown): EngineError => {
  try {
    fn();
  } catch (e) {
    if (e instanceof EngineError) return e;
    throw e;
  }
  throw new Error('Expected an EngineError');
};

describe('calculateSetup without sets', () => {
  it('is the plain calculation, with itself as the only run', () => {
    const m = model({ processes: [process('P', { G: 2 }, { CO2: 1 })] }, [
      process('G', {}, { CH4: 1 }),
    ]);
    const plain = calculate(m, setupFor(['P']), method);
    for (const s of [setupFor(['P']), setupFor(['P'], { parameters: [], sets: [] })]) {
      const r = calculateSetup(m, s, method);
      expect(resultTables(r)).toEqual(resultTables(plain));
      expect(r.columns.map((c) => c.name)).toEqual(['Total', 'P', 'G']);
      expect(r.origin).toEqual([0, 1, 2].map((column) => ({ run: 0, column })));
      expect(r.runs).toHaveLength(1);
    }
  });
});

describe('calculateSetup with sets', () => {
  const m = model(
    {
      processes: [
        process(
          'P',
          { G: 'a', H: 'b' },
          { CO2: 'a' },
          { parameters: [input('a', 1), input('b', 0)] },
        ),
        process('Q', { P: 2 }, {}),
      ],
    },
    [process('G', {}, { CO2: 1, SF6: 1 }), process('H', {}, { CH4: 1, N2: 3 })],
  );
  const ab = sets([own('P', 'a'), own('P', 'b')], { One: [1, 0], Two: [0, 5], Three: [2, 1] });

  it('gives one column per set, over the substances and processes of all of them', () => {
    const r = calculateSetup(m, setupFor(['P'], ab), method);
    expect(rowsOf(inventoryTable(r))).toEqual({
      CH4: [0, 5, 1],
      CO2: [2, 0, 4],
      N2: [0, 15, 3],
      SF6: [1, 0, 2],
    });
    expect(rowsOf(resultTables(r).characterization!)).toEqual({ GW: [2, 50, 14] });
    expect(rowsOf(processContributionTable(r))).toEqual({
      'Total of all processes': [2, 50, 14],
      P: [1, 0, 2],
      G: [1, 0, 2],
      H: [0, 50, 10],
    });
    // Substances without a factor count over all columns, once.
    expect(rowsOf(checksTable(r))).toEqual({ SF6: [1, 0, 2], N2: [0, 15, 3] });
    expect(r.diagnostics.filter((d) => d.code === 'missing-cf').map((d) => d.message)).toEqual([
      '2 substances in this result have no characterisation factor; see the Checks tab',
    ]);
  });

  it('gives each column the network of its own set', () => {
    const r = calculateSetup(m, setupFor(['P'], ab), method);
    const total = (column: number) => {
      const at = r.origin[column]!;
      return buildNetwork(r.runs[at.run]!.result, at.column).total[0];
    };
    expect([0, 1, 2].map(total)).toEqual([2, 50, 14]);
  });

  it('Compare: each product with all sets, then the next product', () => {
    const r = calculateSetup(m, setupFor(['P', 'Q'], ab), method);
    expect(r.columns.map((c) => c.name)).toEqual([
      'P · One',
      'P · Two',
      'P · Three',
      'Q · One',
      'Q · Two',
      'Q · Three',
    ]);
    expect(rowsOf(resultTables(r).characterization!)).toEqual({
      GW: [2, 50, 14, 4, 100, 28],
    });
    expect(r.origin[4]).toEqual({ run: 1, column: 1 });
  });

  it('a waste percentage and a line of a life cycle can change what a set reaches', () => {
    const lines = (
      l: [ProductStage['lines'][number]['section'], string, number | string, string][],
    ) => l.map(([section, name, amount, u]) => ({ section, name, amount, unit: u }));
    const w = model({
      parameters: [input('burn', 100, 'project')],
      processes: [
        process('M', {}, { CO2: 1 }),
        waste('Burn', 'treatment', { elementary: process('x', {}, { CO2: 7 }).elementary }),
        waste('Bury', 'treatment', { elementary: process('x', {}, { CH4: 1 }).elementary }),
        waste('Town', 'scenario', {
          wasteFractions: [
            { section: 'remainingWaste', destination: 'Burn', percentage: 'burn' },
            { section: 'remainingWaste', destination: 'Bury', percentage: '100-burn' },
          ],
        }),
      ],
      stages: [
        stage('assembly', 'Stage A', lines([['materialsAssemblies', 'M', 3, 'kg']])),
        stage(
          'life cycle',
          'Stage LC',
          lines([
            ['assembly', 'Stage A', 1, 'p'],
            ['wasteOrDisposalScenario', 'Town', 1, 'kg'],
          ]),
        ),
      ],
    });
    const r = calculateSetup(
      w,
      setupFor(
        ['Stage LC'],
        sets([{ level: 'project', library: 'FG', name: 'BURN' }], {
          All: [100],
          Half: [50],
          None: [0],
        }),
      ),
      method,
    );
    expect(rowsOf(resultTables(r).characterization!)).toEqual({
      GW: [3 + 21, 3 + 10.5 + 15, 3 + 30],
    });
    // The material without a waste type is listed once, not once per set.
    expect(r.untypedMaterials).toEqual([{ material: 'M', library: 'FG', usedIn: 'Stage A' }]);
  });

  it('changes only the level it names, and never the model', () => {
    const levels = model(
      {
        parameters: [input('x', 10, 'project')],
        processes: [
          process('P', { R: 1, S: 1 }, { CO2: 'x' }, { parameters: [input('X', 1)] }),
          process('R', {}, { CO2: 'x' }),
          process('S', {}, { CO2: 'd' }),
        ],
      },
      [],
      [input('x', 1000, 'database'), input('d', 100, 'database')],
    );
    const before = structuredClone(levels.libraries);
    const total = (ref: ParameterRef, value: number) =>
      rowsOf(
        inventoryTable(
          calculateSetup(levels, setupFor(['P'], sets([ref], { S: [value] })), method),
        ),
      )['CO2'];
    expect(total(own('P', 'x'), 2)).toEqual([112]);
    expect(total({ level: 'project', library: 'FG', name: 'x' }, 20)).toEqual([121]);
    expect(total({ level: 'database', name: 'x' }, 5)).toEqual([111]);
    expect(total({ level: 'database', name: 'D' }, 200)).toEqual([211]);
    expect(levels.libraries).toEqual(before);
  });

  it('refuses parameters that are gone, calculated or in a library the calculation leaves out', () => {
    const bad = model({
      processes: [
        process('P', {}, { CO2: 'c' }, { parameters: [input('a', 1), calculated('c', 'a*2')] }),
        process('T', {}, {}, { parameters: [input('t', 1)] }),
        process('t', {}, {}, { parameters: [input('t', 1)] }),
      ],
    });
    const e = failure(() =>
      calculateSetup(
        bad,
        setupFor(
          ['P'],
          sets(
            [
              own('P', 'gone'),
              own('P', 'c'),
              { level: 'project', library: 'Other', name: 'z' },
              own('T', 't'),
              own('P', 'a'),
            ],
            { S: [1, 2, 3, 4, 5] },
          ),
        ),
        method,
      ),
    );
    expect(e.diagnostics.map((d) => [d.code, d.severity, d.message])).toEqual([
      [
        'parameter-set',
        'error',
        "Parameter gone (P) doesn't exist any more. Remove it from the parameter sets, or choose it again",
      ],
      [
        'parameter-set',
        'error',
        "Parameter c (P) is calculated now, so it can't be given a value. Remove it from the parameter sets, or choose it again",
      ],
      [
        'parameter-set',
        'error',
        'Parameter z (project Other): this calculation doesn\'t use the library "Other". Remove it from the parameter sets, or choose it again',
      ],
      [
        'parameter-set',
        'error',
        'Parameter t (T): several items named "T" have it. Remove it from the parameter sets, or choose it again',
      ],
    ]);
  });

  it('names the set in a problem only that set has', () => {
    const div = model({
      processes: [
        process(
          'P',
          { P: 'self' },
          { CO2: '1/a' },
          { parameters: [input('a', 1), input('self', 0)] },
        ),
      ],
    });
    const run = (values: Record<string, number[]>) =>
      calculateSetup(div, setupFor(['P'], sets([own('P', 'a'), own('P', 'self')], values)), method);
    expect(failure(() => run({ Fine: [1, 0], Zero: [0, 0] })).message).toMatch(
      /^Parameter set "Zero": /,
    );
    const warnings = run({ Fine: [1, 0], Loop: [1, 1.5], More: [1, 2] }).diagnostics;
    expect(warnings.map((d) => d.message)).toEqual([
      'With "Loop", "More": "P" uses more of its own product than it makes, so its results are negative',
    ]);
  });

  it('reports the steps of every run', () => {
    const seen: string[] = [];
    calculateSetup(m, setupFor(['P'], ab), method, {
      onProgress: (step, run, runs) => seen.push(`${run + 1}/${runs} ${step}`),
    });
    expect(seen).toHaveLength(9);
    expect(seen.slice(0, 4)).toEqual([
      '1/3 building',
      '1/3 solving',
      '1/3 impacts',
      '2/3 building',
    ]);
  });
});

describe('usedParameters', () => {
  it('lists what the product’s tree uses, also behind an amount that is 0 now', () => {
    const m = model(
      {
        parameters: [input('grade', 3, 'project'), input('unused', 1, 'project')],
        processes: [
          process(
            'P',
            { Off: 'on*2', Pump: 1 },
            { CO2: 'half' },
            {
              parameters: [
                input('on', 0),
                input('idle', 9),
                calculated('half', 'whole/2'),
                input('Whole', 8),
              ],
            },
          ),
          process('Off', {}, { CO2: 'grade*share' }, { parameters: [input('on', 5)] }),
          process('Other', {}, { CO2: 'on' }, { parameters: [input('on', 6)] }),
        ],
      },
      [
        process(
          'Pump',
          {},
          { CO2: 'pumpage' },
          { infrastructure: true, parameters: [input('pumpage', 4)] },
        ),
      ],
      [input('share', 0.5, 'database'), input('alone', 2, 'database')],
    );
    const names = (extra: Partial<CalculationSetup> = {}) =>
      usedParameters(m, setupFor(['P'], undefined, extra)).map((u) => [u.ref, u.value]);
    const pump = [{ level: 'process', library: 'BG', owner: 'Pump', name: 'pumpage' }, 4];
    const rest = [
      [{ level: 'project', library: 'FG', name: 'grade' }, 3],
      [{ level: 'database', name: 'share' }, 0.5],
    ];
    const first = [
      [own('P', 'on'), 0],
      [own('P', 'Whole'), 8],
    ];
    expect(names()).toEqual([...first, pump, ...rest]);
    expect(names({ excludeInfrastructure: true })).toEqual([...first, ...rest]);
  });

  it('follows a waste scenario’s percentages and destinations, and survives broken links', () => {
    const m = model({
      processes: [
        waste('Burn', 'treatment', {
          elementary: process('x', {}, { CO2: 'ash' }).elementary,
          parameters: [input('ash', 1)],
        }),
        waste('Town', 'scenario', {
          parameters: [input('pct', 100)],
          wasteFractions: [
            { section: 'remainingWaste', destination: 'Burn', percentage: 'pct' },
            { section: 'remainingWaste', destination: 'Nowhere', percentage: '1 +' },
          ],
        }),
      ],
      stages: [
        stage(
          'life cycle',
          'Stage LC',
          [
            { section: 'wasteOrDisposalScenario', name: 'Town', amount: 'ignored', unit: 'kg' },
            { section: 'processes', name: 'Gone', amount: 'km', unit: 'kg' },
          ],
          [input('ignored', 1), input('km', 7)],
        ),
      ],
    });
    expect(usedParameters(m, setupFor(['Stage LC'])).map((u) => u.ref)).toEqual([
      { level: 'stage', library: 'FG', owner: 'Stage LC', name: 'km' },
      own('Town', 'pct'),
      own('Burn', 'ash'),
    ]);
  });
});

// Open databases often have several processes for one product, and links that name the process.
describe('processes of one library with the same product name', () => {
  const loss = (value: number) => ({ parameters: [input('loss', value)] });
  const from = (provider: string): Process['technosphere'] => [
    { section: 'materialsFuels', name: 'Power', amount: 1, unit: 'kg', provider },
  ];
  const m = model({
    processes: [
      process('P', {}, {}, { technosphere: [...from('id-a'), ...from('id-b')] }),
      process('Power', {}, { CO2: 'loss' }, { name: 'Power, A', identifier: 'id-a', ...loss(1) }),
      process('power', {}, { CO2: 'loss' }, { name: 'Power, B', identifier: 'id-b', ...loss(2) }),
    ],
  });
  const a = { ...own('Power', 'loss'), process: { identifier: 'id-a', name: 'Power, A' } };
  const b = { ...own('power', 'loss'), process: { identifier: 'id-b', name: 'Power, B' } };

  it('are listed one by one, and a set changes only the one it names', () => {
    expect(usedParameters(m, setupFor(['P']))).toEqual([
      { ref: a, value: 1 },
      { ref: b, value: 2 },
    ]);
    const r = calculateSetup(m, setupFor(['P'], sets([a, b], { S: [1, 2], B: [1, 7] })), method);
    expect(r.columns.map((c) => c.impacts!.characterization[0])).toEqual([3, 8]);
    const s = sets([a, b], { S: [1, 2] });
    expect(readParameterSets(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(parameterRefText(b)).toBe('loss (power · Power, B)');
  });

  it('stop the calculation when the named process is gone', () => {
    const gone = { ...a, process: { identifier: 'id-c', name: 'Power, C' } };
    const e = failure(() => calculateSetup(m, setupFor(['P'], sets([gone], { S: [1] })), method));
    expect(e.diagnostics.map((d) => d.message)).toEqual([
      "Parameter loss (Power · Power, C) doesn't exist any more. Remove it from the parameter sets, or choose it again",
    ]);
  });
});

describe('the sets themselves', () => {
  const a = own('P', 'a');
  it('need names of their own, a number per parameter, and at least one parameter', () => {
    expect(firstParameterSetProblem(undefined)).toBeUndefined();
    expect(firstParameterSetProblem(sets([a], { One: [1], Two: [2] }))).toBeUndefined();
    expect(firstParameterSetProblem({ parameters: [], sets: [] })).toBeUndefined();
    expect(firstParameterSetProblem(sets([], { One: [] }))).toMatch(/at least one parameter/);
    const s: ParameterSets = {
      parameters: [a],
      sets: [
        { name: 'One', values: [1] },
        { name: ' one ', values: [Number.NaN] },
        { name: ' ', values: [2] },
      ],
    };
    expect(parameterSetProblems(s)).toEqual({
      names: { 1: 'Another set has this name', 2: 'Enter a name' },
      values: { '1:0': 'Enter a number' },
    });
  });

  it('are read from untrusted data strictly', () => {
    const good = sets([a, { level: 'database', name: 'd' }], { One: [1, 2] });
    expect(readParameterSets(JSON.parse(JSON.stringify(good)))).toEqual(good);
    const bad: unknown[] = [
      null,
      { parameters: [] },
      { parameters: [{ level: 'other', name: 'x' }], sets: [] },
      { parameters: [{ level: 'process', library: 'FG', name: 'x' }], sets: [] },
      { parameters: [a, { ...a, name: 'A ' }], sets: [] },
      { parameters: [a], sets: [{ name: 'S', values: [] }] },
      { parameters: [a], sets: [{ name: 'S', values: ['1'] }] },
    ];
    for (const b of bad) expect(() => readParameterSets(b)).toThrow(/Invalid parameter sets/);
  });
});
