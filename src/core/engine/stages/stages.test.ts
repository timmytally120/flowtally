/** Product stages and waste scenarios compiled into A, synthetic data. */
import { describe, expect, it } from 'vitest';
import {
  createUnitTable,
  type CalculationSetup,
  type ElementaryExchange,
  type Method,
  type Parameter,
  type Process,
  type ProductStage,
  type StageLine,
  type StageSection,
  type StageType,
  type TechnosphereExchange,
  type Unit,
  type WasteFraction,
} from '../../model';
import { calculate } from '../calculate';
import { buildSystem } from '../matrix/build';
import type { LcaModel } from '../model';
import { EngineError } from '../types';
import { compileStages } from './compile';
import type { Demand, StageCompileOutput } from './types';

const unit = (name: string, factor: number, referenceUnit: string, quantity: string): Unit => ({
  name,
  factor,
  referenceUnit,
  quantity,
  metric: true,
  calculate: true,
  edit: false,
});
const units = createUnitTable([
  unit('kg', 1, 'kg', 'Mass'),
  unit('g', 0.001, 'kg', 'Mass'),
  unit('MJ', 1, 'MJ', 'Energy'),
  unit('p', 1, 'p', 'Amount'),
  unit('%', 1, '%', 'Amount'),
]);

const process = (name: string, p: Partial<Process>): Process => ({
  kind: 'unit',
  categoryType: 'Material',
  name,
  infrastructure: false,
  metadata: {},
  externalDocuments: [],
  literatureReferences: [],
  products: [],
  technosphere: [],
  elementary: [],
  wasteFractions: [],
  parameters: [],
  ...p,
});
const co2 = (amount: number): ElementaryExchange => ({
  section: 'emissionsToAir',
  substance: 'CO2',
  subCompartment: '(unspecified)',
  amount,
  unit: 'kg',
});
/** A product with `co2` kg CO2 per reference unit. */
const material = (
  name: string,
  emission: number,
  wasteType = 'not defined',
  u = 'kg',
  extra: Partial<Process> = {},
): Process =>
  process(name, {
    products: [{ name, amount: 1, unit: u, allocation: 100, wasteType, category: '' }],
    elementary: [co2(emission)],
    ...extra,
  });
const treatment = (name: string, emission: number): Process =>
  process(name, {
    categoryType: 'Waste treatment',
    wasteOutput: {
      kind: 'treatment',
      name,
      amount: 1,
      unit: 'kg',
      wasteType: 'All waste types',
      category: '',
    },
    elementary: [co2(emission)],
  });
const row = (
  section: WasteFraction['section'],
  destination: string,
  percentage: number | string,
  wasteType?: string,
): WasteFraction => ({
  section,
  destination,
  percentage,
  ...(wasteType !== undefined && { wasteType }),
});
const separated = (destination: string, wasteType: string, percentage: number | string) =>
  row('separatedWaste', destination, percentage, wasteType);
const remaining = (destination: string, percentage: number | string) =>
  row('remainingWaste', destination, percentage);
const scenario = (
  name: string,
  fractions: WasteFraction[],
  extra: Partial<Process> = {},
  spec: { amount?: number | string; wasteType?: string } = {},
): Process =>
  process(`${name} process`, {
    categoryType: 'Waste scenario',
    wasteOutput: {
      kind: 'scenario',
      name,
      amount: spec.amount ?? 1,
      unit: 'kg',
      wasteType: spec.wasteType ?? 'All waste types',
      category: '',
    },
    wasteFractions: fractions,
    ...extra,
  });
const technosphere = (
  name: string,
  amount: number | string,
  u: string,
  section: TechnosphereExchange['section'] = 'materialsFuels',
): TechnosphereExchange => ({ section, name, amount, unit: u });

const sline = (
  section: StageSection,
  name: string,
  amount: number | string,
  u = 'p',
): StageLine => ({
  section,
  name,
  amount,
  unit: u,
});
const stage = (
  stageType: StageType,
  name: string,
  lines: StageLine[],
  extra: { amount?: number | string; parameters?: Parameter[]; unit?: string } = {},
): ProductStage => ({
  stageType,
  products: [{ name, amount: extra.amount ?? 1, unit: extra.unit ?? 'p', category: '' }],
  lines,
  parameters: extra.parameters ?? [],
  unverified: false,
});

/**
 * One library with steel (Metals, 2 CO2/kg), PVC (Plastics, 3), power (0.1/MJ), treatments
 * Recycle (0.2), Landfill (0.1) and Incineration (0.5), plus the given processes and stages.
 * Wheel (2 p) = 4 kg steel + 10 MJ power; Car (1 p) = 4 Wheel + 2 kg PVC.
 */
function model(processes: Process[], stages: ProductStage[] = [], withParts = true): LcaModel {
  return {
    units,
    libraries: [
      {
        name: 'FG',
        parameters: [],
        processes: [
          material('Steel', 2, 'Metals'),
          material('PVC', 3, 'Plastics'),
          material('Power', 0.1, 'not defined', 'MJ'),
          treatment('Recycle', 0.2),
          treatment('Landfill', 0.1),
          treatment('Incineration', 0.5),
          ...processes,
        ],
        stages: [
          ...(withParts
            ? [
                stage(
                  'assembly',
                  'Wheel',
                  [
                    sline('materialsAssemblies', 'Steel', 4, 'kg'),
                    sline('processes', 'Power', 10, 'MJ'),
                  ],
                  { amount: 2 },
                ),
                stage('assembly', 'Car', [
                  sline('materialsAssemblies', 'Wheel', 4),
                  sline('materialsAssemblies', 'PVC', 2, 'kg'),
                ]),
              ]
            : []),
          ...stages,
        ],
      },
    ],
  };
}

/** Runs the compiler through the real build; errors are in the output, not thrown. */
const compiled = (m: LcaModel): StageCompileOutput => {
  let out: StageCompileOutput | undefined;
  try {
    buildSystem(m, { compileStages: (input) => (out = compileStages(input)) });
  } catch (e) {
    if (!(e instanceof EngineError)) throw e;
  }
  return out!;
};
/** Adds up demands by product, following the part columns they reach. */
const flatten = (
  out: StageCompileOutput,
  demands: readonly Demand[],
  follow: (key: string) => boolean,
  sum: Record<string, number> = {},
  k = 1,
): Record<string, number> => {
  for (const d of demands) {
    if (d.column === undefined || !follow(d.column)) {
      sum[d.product] = (sum[d.product] ?? 0) + k * d.amount;
      continue;
    }
    const col = out.columns.find((c) => c.key === d.column);
    if (!col) throw new Error(`No column ${d.column}`);
    flatten(out, col.demands, follow, sum, k * d.amount);
  }
  return sum;
};
/** A linkable column's demands by product, summed through its part columns. */
const demandsOf = (out: StageCompileOutput, product: string): Record<string, number> => {
  const col = out.columns.find((c) => c.product === product && c.linkable !== false);
  if (!col) throw new Error(`No column ${product}`);
  return flatten(out, col.demands, (key) => key.startsWith('part:'));
};
/** A column's direct demands: product, amount and the type of a part column. */
const linesOf = (out: StageCompileOutput, key: string) =>
  out.columns
    .find((c) => c.key === key)!
    .demands.map((d) => [
      d.product,
      d.amount,
      d.column === undefined
        ? undefined
        : out.columns.find((c) => c.key === d.column)!.categoryType,
    ]);
/** A life cycle's own demands plus those of its end-of-life and part columns: what one unit of it demands. */
const lifeCycleDemands = (out: StageCompileOutput, product: string): Record<string, number> => {
  const lc = out.columns.find((c) => c.product === product && c.categoryType === 'Life cycle');
  if (!lc) throw new Error(`No life cycle ${product}`);
  return flatten(out, lc.demands, () => true);
};
const messages = (out: StageCompileOutput, severity: 'error' | 'warning') =>
  out.diagnostics.filter((d) => d.severity === severity).map((d) => d.message);

const method: Method = {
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
          unit: 'kg',
        },
      ],
    },
  ],
  damageCategories: [],
  nwSets: [],
};
const setupOf = (product: string, amount = 1, u = 'p'): CalculationSetup => ({
  name: 'S',
  calculation: 'analyze',
  method: { method: 'M' },
  products: [{ amount, unit: u, product, project: 'FG' }],
  perSubCompartment: false,
  excludeInfrastructure: false,
  excludeLongTerm: false,
  chartOptions: {},
});
const gw = (m: LcaModel, product: string, amount = 1, u = 'p'): number => {
  const r = calculate(m, setupOf(product, amount, u), method, { compileStages });
  return r.columns[0]!.impacts!.characterization[0]!;
};

/** Metals to recycling, everything else to landfill. */
const std = () =>
  scenario('Std', [separated('Recycle', 'Metals', 100), remaining('Landfill', 100)]);

describe('assembly', () => {
  it('demands sub-assemblies, materials and processes per reference unit', () => {
    const out = compiled(model([]));
    expect(demandsOf(out, 'Wheel')).toEqual({ Steel: 2, Power: 5 });
    expect(demandsOf(out, 'Car')).toEqual({ Wheel: 4, PVC: 2 });
    expect(out.columns.map((c) => c.key)).toEqual(['stage:FG:Wheel', 'stage:FG:Car']);
    expect(out.columns.find((c) => c.product === 'Car')?.categoryType).toBe('Assembly');
    expect(out.diagnostics).toEqual([]);
  });

  it('keeps every line a demand of its own, materials before processes (B11)', () => {
    const twice = stage('assembly', 'Twice', [
      sline('processes', 'Power', 1, 'MJ'),
      sline('materialsAssemblies', 'Steel', 1, 'kg'),
      sline('materialsAssemblies', 'Steel', 2, 'kg'),
    ]);
    const out = compiled(model([], [twice]));
    const col = out.columns.find((c) => c.product === 'Twice')!;
    expect(col.demands.map((d) => [d.product, d.amount])).toEqual([
      ['Steel', 1],
      ['Steel', 2],
      ['Power', 1],
    ]);
  });

  it('converts line units to the provider reference unit', () => {
    const m = model(
      [],
      [stage('assembly', 'Gram', [sline('materialsAssemblies', 'Steel', 500, 'g')])],
    );
    expect(demandsOf(compiled(m), 'Gram')).toEqual({ Steel: 0.5 });
  });

  it('evaluates expressions in stage amounts with the stage parameters', () => {
    const params: Parameter[] = [
      { kind: 'input', scope: 'process', name: 'n', value: 3, hidden: false },
      { kind: 'calculated', scope: 'process', name: 'm', expression: 'n * 2' },
    ];
    const m = model(
      [],
      [
        stage('assembly', 'Param', [sline('materialsAssemblies', 'Steel', 'm + 1', 'kg')], {
          parameters: params,
        }),
      ],
    );
    expect(demandsOf(compiled(m), 'Param')).toEqual({ Steel: 7 });
  });

  it('reports a bad expression as an error without throwing', () => {
    const m = model(
      [],
      [stage('assembly', 'Bad', [sline('materialsAssemblies', 'Steel', 'nope * 2', 'kg')])],
    );
    const out = compiled(m);
    expect(out.columns.map((c) => c.product)).toContain('Bad');
    expect(messages(out, 'error')).toHaveLength(1);
  });

  it('reports an unresolved name but still returns the column', () => {
    const m = model(
      [],
      [stage('assembly', 'Lost', [sline('materialsAssemblies', 'Ghost', 1, 'kg')])],
    );
    const out = compiled(m);
    expect(demandsOf(out, 'Lost')).toEqual({});
    expect(messages(out, 'error')[0]).toContain('Ghost');
  });

  it('reports a cycle between assemblies', () => {
    const m = model(
      [],
      [
        stage('assembly', 'A', [sline('materialsAssemblies', 'B', 1)]),
        stage('assembly', 'B', [sline('materialsAssemblies', 'A', 1)]),
      ],
      false,
    );
    const out = compiled(m);
    expect(messages(out, 'error').some((e) => e.includes('cycle'))).toBe(true);
    expect(buildSystem(m, { compileStages }).columnErrors.size).toBeGreaterThan(0);
  });

  it('applies sampling to uncertain lines', () => {
    const m = model(
      [],
      [
        {
          ...stage('assembly', 'U', []),
          lines: [
            {
              ...sline('materialsAssemblies', 'Steel', 2, 'kg'),
              uncertainty: { distribution: 'normal', sd2: 1 },
            },
          ],
        },
      ],
    );
    let out: StageCompileOutput | undefined;
    buildSystem(m, {
      sample: (v) => v * 10,
      compileStages: (input) => (out = compileStages(input)),
    });
    expect(demandsOf(out!, 'U')).toEqual({ Steel: 20 });
  });

  it('samples each uncertain line once, so a seed keeps giving the same numbers', () => {
    const uncertain = {
      ...sline('materialsAssemblies', 'Bare', 2, 'kg'),
      uncertainty: { distribution: 'normal', sd2: 1 } as const,
    };
    const m = model([material('Bare', 1)], [{ ...stage('assembly', 'U', []), lines: [uncertain] }]);
    let draws = 0;
    buildSystem(m, { sample: (v) => (draws++, v), compileStages });
    expect(draws).toBe(1);
  });
});

describe('materials without a waste type', () => {
  const bare = material('Bare', 1);
  const part = stage('assembly', 'Part', [
    sline('materialsAssemblies', 'Bare', 2, 'kg'),
    sline('materialsAssemblies', 'Steel', 1, 'kg'),
  ]);
  const listed = (stages: ProductStage[], product: string, u = 'p') =>
    calculate(model([std(), bare], [part, ...stages]), setupOf(product, 1, u), method)
      .untypedMaterials;
  const BARE_IN_PART = [{ material: 'Bare', library: 'FG', usedIn: 'Part' }];

  it('are listed once, for the assembly and whatever is made of it', () => {
    const whole = stage('assembly', 'Whole', [
      sline('materialsAssemblies', 'Part', 3),
      sline('materialsAssemblies', 'Part', 1),
    ]);
    const life = stage('life cycle', 'Life', [
      sline('assembly', 'Whole', 1),
      sline('wasteOrDisposalScenario', 'Std', 1),
    ]);
    expect(listed([], 'Part')).toEqual(BARE_IN_PART);
    expect(listed([whole], 'Whole')).toEqual(BARE_IN_PART);
    expect(listed([whole, life], 'Life')).toEqual(BARE_IN_PART);
    expect(listed([], 'Car')).toEqual([]);
  });

  it('are listed for a disposal scenario and a disassembly calculated on their own', () => {
    const disposal = stage('disposal scenario', 'Dispose', [
      sline('referenceAssembly', 'Part', 1),
      sline('wasteScenarios', 'Std', 100, '%'),
    ]);
    const disassembly = stage('disassembly', 'Take apart', [
      sline('referenceAssembly', 'Part', 1),
      sline('wasteScenarios', 'Std', 100, '%'),
    ]);
    expect(listed([disposal], 'Dispose')).toEqual(BARE_IN_PART);
    expect(listed([disassembly], 'Take apart')).toEqual(BARE_IN_PART);
  });

  it('leave out a material that is used 0 times', () => {
    const none = stage('assembly', 'None', [sline('materialsAssemblies', 'Bare', 0, 'kg')]);
    expect(listed([none], 'None')).toEqual([]);
  });
});

describe('life cycle and waste scenario', () => {
  const lifeCycle = (eol: string, amount = 1) =>
    stage(
      'life cycle',
      'Car life',
      [
        sline('assembly', 'Car', 1),
        sline('processes', 'Power', 100, 'MJ'),
        sline('wasteOrDisposalScenario', eol, 1),
      ],
      { amount },
    );

  it('multiplies the composition out and applies the scenario to it', () => {
    const out = compiled(model([std()], [lifeCycle('Std')]));
    // Steel 4 wheels × 2 kg = 8 kg to recycling; PVC 2 kg to landfill.
    expect(lifeCycleDemands(out, 'Car life')).toEqual({
      Car: 1,
      Power: 100,
      Recycle: 8,
      Landfill: 2,
    });
    expect(out.columns.find((c) => c.product === 'Car life')?.categoryType).toBe('Life cycle');
    expect(out.diagnostics).toEqual([]);
  });

  it('makes the end of life a column of its own, named after the scenario (B11)', () => {
    const out = compiled(model([std()], [lifeCycle('Std')]));
    const lc = out.columns.find((c) => c.key === 'stage:FG:Car life')!;
    expect(lc.demands).toEqual([
      { product: 'Car', library: 'FG', amount: 1 },
      { product: 'Power', library: 'FG', amount: 100 },
      { product: 'Std', library: 'FG', amount: 1, column: 'eol:FG:Car life' },
    ]);
    const eol = out.columns.find((c) => c.key === 'eol:FG:Car life')!;
    // The end of life column is the waste scenario applied (a process contribution row, B11).
    expect(eol).toMatchObject({
      product: 'Std',
      categoryType: 'Waste scenario',
      unit: 'p',
      linkable: false,
      productStage: false,
    });
    expect(eol.demands.map((d) => [d.product, d.amount])).toEqual([
      ['Recycle', 8],
      ['Landfill', 2],
    ]);
  });

  it('ignores the end of life amount and unit (B10)', () => {
    const odd = stage('life cycle', 'Car life', [
      sline('assembly', 'Car', 1),
      sline('processes', 'Power', 100, 'MJ'),
      sline('wasteOrDisposalScenario', 'Std', 0.5, 'kg'),
    ]);
    const out = compiled(model([std()], [odd]));
    expect(lifeCycleDemands(out, 'Car life')).toEqual({
      Car: 1,
      Power: 100,
      Recycle: 8,
      Landfill: 2,
    });
  });

  it('divides by the life cycle product amount', () => {
    const out = compiled(model([std()], [lifeCycle('Std', 2)]));
    expect(lifeCycleDemands(out, 'Car life')).toEqual({
      Car: 0.5,
      Power: 50,
      Recycle: 4,
      Landfill: 1,
    });
  });

  it('runs end to end with an additional life cycle', () => {
    const extra = stage('life cycle', 'Two cars', [sline('additionalLifeCycles', 'Car life', 2)]);
    const m = model([std()], [lifeCycle('Std'), extra]);
    // Car 24 (4×(2·2+0.5) + 6) + use 10 + recycle 1.6 + landfill 0.2
    expect(gw(m, 'Car life')).toBeCloseTo(35.8, 12);
    expect(gw(m, 'Two cars')).toBeCloseTo(71.6, 12);
  });

  it('applies the material row first, then the waste-type row to what is left (B6-XP)', () => {
    const s = scenario('Pick', [
      separated('Recycle', 'Metals', 100),
      separated('Incineration', 'Steel', 50),
      remaining('Landfill', 100),
    ]);
    const out = compiled(model([s], [lifeCycle('Pick')]));
    // Steel 8 kg: the Steel row takes 4 kg to incineration, the Metals row the other 4 kg to
    // recycling; only the PVC (2 kg) reaches the remaining row.
    expect(lifeCycleDemands(out, 'Car life')).toEqual({
      Car: 1,
      Power: 100,
      Incineration: 4,
      Recycle: 4,
      Landfill: 2,
    });
  });

  it('applies All waste types rows to what the material and waste-type rows left', () => {
    const s = scenario('Cascade', [
      separated('Incineration', 'Steel', 50),
      separated('Recycle', 'Metals', 50),
      separated('Landfill', 'All waste types', 50),
      remaining('Incineration', 100),
    ]);
    const out = compiled(model([s], [lifeCycle('Cascade')]));
    // Steel 8: 4 incinerated, 2 recycled, 1 landfilled, 1 to the remaining row (incineration).
    // PVC 2: 1 landfilled, 1 incinerated.
    const d = lifeCycleDemands(out, 'Car life');
    expect(d.Incineration).toBeCloseTo(6, 12);
    expect(d.Recycle).toBeCloseTo(2, 12);
    expect(d.Landfill).toBeCloseTo(2, 12);
  });

  it('applies All waste types rows to every material', () => {
    const s = scenario('Every', [
      separated('Incineration', 'All waste types', 25),
      remaining('Landfill', 100),
    ]);
    const out = compiled(model([s], [lifeCycle('Every')]));
    expect(lifeCycleDemands(out, 'Car life')).toMatchObject({ Incineration: 2.5, Landfill: 7.5 });
  });

  it('splits the remainder over the remaining rows and warns when they do not sum to 100', () => {
    const s = scenario('Split', [remaining('Landfill', 60), remaining('Incineration', 30)]);
    const out = compiled(model([s], [lifeCycle('Split')]));
    expect(lifeCycleDemands(out, 'Car life')).toMatchObject({ Landfill: 6, Incineration: 3 });
    expect(messages(out, 'warning').some((w) => w.includes('sum to 90'))).toBe(true);
    expect(messages(out, 'error')).toEqual([]);
  });

  it('warns when a scenario has no remaining row for waste left over', () => {
    const s = scenario('Short', [separated('Recycle', 'Metals', 100)]);
    const out = compiled(model([s], [lifeCycle('Short')]));
    expect(lifeCycleDemands(out, 'Car life')).toMatchObject({ Recycle: 8 });
    expect(messages(out, 'warning').some((w) => w.includes('not treated'))).toBe(true);
  });

  it('recurses into a waste scenario used as a destination', () => {
    const outer = scenario('Outer', [remaining('Inner', 100)]);
    const inner = scenario('Inner', [
      separated('Recycle', 'Metals', 100),
      remaining('Incineration', 100),
    ]);
    const out = compiled(model([outer, inner], [lifeCycle('Outer')]));
    expect(lifeCycleDemands(out, 'Car life')).toMatchObject({ Recycle: 8, Incineration: 2 });
  });

  it('reports a cycle between waste scenarios', () => {
    const a = scenario('A', [remaining('B', 100)]);
    const b = scenario('B', [remaining('A', 100)]);
    const out = compiled(model([a, b], [lifeCycle('A')]));
    expect(messages(out, 'error').some((e) => e.includes('cycle'))).toBe(true);
    expect(out.columns.map((c) => c.product)).toEqual(
      expect.arrayContaining(['Car life', 'A', 'B']),
    );
  });

  it('scales handling inputs with waste mass over the waste specification', () => {
    const s = scenario(
      'Handled',
      [remaining('Landfill', 100)],
      {
        technosphere: [
          technosphere('Power', 4, 'MJ'),
          technosphere('Power', 1, 'MJ', 'avoidedProducts'),
        ],
      },
      { amount: 2 },
    );
    const out = compiled(model([s], [lifeCycle('Handled')]));
    // 10 kg of waste / 2 kg specification × (4 − 1) MJ = 15 MJ on top of the 100 MJ use phase.
    expect(lifeCycleDemands(out, 'Car life')).toMatchObject({ Power: 115, Landfill: 10 });
  });

  it('warns about elementary flows on a waste scenario', () => {
    const s = scenario('Flows', [remaining('Landfill', 100)], { elementary: [co2(1)] });
    const out = compiled(model([s], [lifeCycle('Flows')]));
    expect(messages(out, 'warning').some((w) => w.includes('elementary'))).toBe(true);
  });

  it('leaves a material that isn’t measured by mass out of the end of life, with a warning (B28)', () => {
    const parts = [stage('assembly', 'Box', [sline('materialsAssemblies', 'Power', 3, 'MJ')])];
    const noEol = stage('life cycle', 'Box plain', [sline('assembly', 'Box', 1)]);
    const withEol = stage('life cycle', 'Box eol', [
      sline('assembly', 'Box', 1),
      sline('wasteOrDisposalScenario', 'Std', 1),
    ]);
    for (const life of [noEol, withEol]) {
      const m = model([std()], [...parts, life]);
      const out = compiled(m);
      expect(messages(out, 'error')).toEqual([]);
      expect(messages(out, 'warning').every((w) => w.includes('not a mass unit'))).toBe(true);
      // Nothing else is in the box: its end of life treats nothing, and its power still counts.
      expect(lifeCycleDemands(out, life.products[0]!.name)).not.toHaveProperty('Landfill');
      expect(gw(m, life.products[0]!.name)).toBe(gw(m, 'Box'));
    }
  });

  it('says so only to calculations that use the part, sub-assemblies included', () => {
    const m = model(
      [std()],
      [
        stage('assembly', 'Box', [sline('materialsAssemblies', 'Power', 3, 'MJ')]),
        stage('assembly', 'Crate', [sline('materialsAssemblies', 'Box', 2)]),
        stage('life cycle', 'Crate eol', [
          sline('assembly', 'Crate', 1),
          sline('wasteOrDisposalScenario', 'Std', 1),
        ]),
        lifeCycle('Std'),
      ],
    );
    const warnings = (product: string) =>
      calculate(m, setupOf(product), method)
        .diagnostics.filter((d) => d.message.includes('not a mass unit'))
        .map((d) => d.item);
    expect(warnings('Crate eol')).toEqual(['Box']);
    expect(warnings('Crate')).toEqual(['Box']);
    expect(warnings('Car life')).toEqual([]);
  });
});

describe('disposal scenario', () => {
  const reuse = stage('reuse', 'Refurbish', [sline('processes', 'Power', 2, 'MJ')]);
  const dis = stage('disassembly', 'Dismantle', [
    sline('referenceAssembly', 'Car', 1),
    sline('disposalScenarios', 'Wheel off', 100, '%'),
    sline('wasteScenarios', 'Std', 100, '%'),
  ]);
  const wheelOff = stage('disposal scenario', 'Wheel off', [
    sline('referenceAssembly', 'Wheel', 1),
    sline('wasteScenarios', 'Std', 100, '%'),
  ]);
  const disposal = (a: number, b: number, c: number) =>
    stage('disposal scenario', 'Disp', [
      sline('referenceAssembly', 'Car', 1),
      sline('wasteScenarios', 'Std', a, '%'),
      sline('disassemblies', 'Dismantle', b, '%'),
      sline('reuses', 'Refurbish', c, '%'),
    ]);
  const lc = stage('life cycle', 'Car life', [
    sline('assembly', 'Car', 1),
    sline('wasteOrDisposalScenario', 'Disp', 1),
  ]);

  it('splits to waste scenarios, disassemblies and reuses with a production credit', () => {
    const out = compiled(model([std()], [reuse, dis, wheelOff, disposal(50, 20, 30), lc]));
    // Car 1 − 0.3 reused; waste scenario takes 50 %: 4 kg steel recycled, 1 kg PVC landfilled.
    const d = lifeCycleDemands(out, 'Car life');
    expect(d.Car).toBeCloseTo(0.7, 12);
    expect(d.Refurbish).toBeCloseTo(0.3, 12);
    expect(d.Dismantle).toBeCloseTo(0.2, 12);
    expect(d.Recycle).toBeCloseTo(4, 12);
    expect(d.Landfill).toBeCloseTo(1, 12);
    expect(messages(out, 'warning')).toEqual([]);
    expect(messages(out, 'error')).toEqual([]);
  });

  it('warns when the three shares do not sum to 100', () => {
    const out = compiled(model([std()], [reuse, dis, wheelOff, disposal(50, 20, 20), lc]));
    expect(messages(out, 'warning').some((w) => w.includes('sum to 90'))).toBe(true);
  });

  it('is also a column of its own, per unit of its product', () => {
    const out = compiled(model([std()], [reuse, dis, wheelOff, disposal(100, 0, 0)]));
    expect(demandsOf(out, 'Disp')).toMatchObject({ Recycle: 8, Landfill: 2 });
    expect(out.columns.find((c) => c.product === 'Disp')?.categoryType).toBe('Disposal scenario');
  });

  it('has one demand per line and so one Analyze column per line (B7-XP)', () => {
    const out = compiled(model([std()], [reuse, dis, wheelOff, disposal(50, 20, 30)]));
    // The waste scenario applied to 50 % of the car (5 kg), the disassembly, and the reuse
    // (credit and refurbishing together, per reused car).
    expect(linesOf(out, 'stage:FG:Disp')).toEqual([
      ['Std', 5, 'Waste scenario'],
      ['Dismantle', 0.2, undefined],
      ['Refurbish', 0.3, 'Reuse'],
    ]);
    expect(linesOf(out, 'part:stage:FG:Disp#1')).toEqual([
      ['Car', -1, undefined],
      ['Refurbish', 1, undefined],
    ]);
    const parts = out.columns.filter((c) => c.key.startsWith('part:stage:FG:Disp#'));
    expect(parts.map((c) => [c.product, c.linkable, c.productStage])).toEqual([
      ['Std', false, false],
      ['Refurbish', false, true],
    ]);
  });

  it('nets a reuse credit against the production demand end to end', () => {
    const m = model([std()], [reuse, dis, wheelOff, disposal(0, 0, 100), lc]);
    // Everything reused: no car production left, only the refurbishing power (2 MJ × 0.1).
    expect(gw(m, 'Car life')).toBeCloseTo(0.2, 12);
  });
});

describe('disassembly', () => {
  it('sends separated sub-assemblies to their disposal scenario and the rest to the remainder', () => {
    const wheelOff = stage('disposal scenario', 'Wheel off', [
      sline('referenceAssembly', 'Wheel', 1),
      sline('wasteScenarios', 'Std', 100, '%'),
    ]);
    const dis = stage('disassembly', 'Dismantle', [
      sline('referenceAssembly', 'Car', 1),
      sline('disposalScenarios', 'Wheel off', 50, '%'),
      sline('wasteScenarios', 'Burn', 100, '%'),
    ]);
    const burn = scenario('Burn', [remaining('Incineration', 100)]);
    const out = compiled(model([std(), burn], [wheelOff, dis]));
    // Half of the 4 wheels (4 kg steel) is recycled; the other 4 kg steel and the PVC are burnt.
    const d = demandsOf(out, 'Dismantle');
    expect(Object.keys(d).sort()).toEqual(['Incineration', 'Recycle']);
    expect(d.Recycle).toBeCloseTo(4, 12);
    expect(d.Incineration).toBeCloseTo(6, 12);
    expect(out.columns.find((c) => c.product === 'Dismantle')?.categoryType).toBe('Disassembly');
    expect(messages(out, 'warning')).toEqual([]);
    // One part column per line: 2 wheels to "Wheel off", 6 kg to "Burn".
    const lines = linesOf(out, 'stage:FG:Dismantle');
    expect(lines.map(([p, , type]) => [p, type])).toEqual([
      ['Wheel off', 'Disposal scenario'],
      ['Burn', 'Waste scenario'],
    ]);
    expect(lines[0]![1]).toBeCloseTo(2, 12);
    expect(lines[1]![1]).toBeCloseTo(6, 12);
    // The disposal scenario applied inside the disassembly has its own waste scenario part.
    expect(linesOf(out, 'part:stage:FG:Dismantle#0').map(([p, , t]) => [p, t])).toEqual([
      ['Std', 'Waste scenario'],
    ]);
  });

  it('warns when the remainder waste scenarios do not sum to 100', () => {
    const dis = stage('disassembly', 'Dismantle', [
      sline('referenceAssembly', 'Car', 1),
      sline('wasteScenarios', 'Std', 80, '%'),
    ]);
    const out = compiled(model([std()], [dis]));
    expect(messages(out, 'warning').some((w) => w.includes('sum to 80'))).toBe(true);
  });
});

describe('waste scenario column', () => {
  const factory = (name: string, wasteTo: string) =>
    process(name, {
      products: [
        { name, amount: 1, unit: 'p', allocation: 100, wasteType: 'not defined', category: '' },
      ],
      technosphere: [technosphere(wasteTo, 3, 'kg', 'wasteToTreatment')],
    });

  it('treats the waste as one material of the scenario waste type', () => {
    const s = scenario(
      'Plastic waste',
      [separated('Incineration', 'Plastics', 100), remaining('Landfill', 100)],
      {},
      { wasteType: 'Plastics' },
    );
    const m = model([s, factory('Maker', 'Plastic waste')], [], false);
    const out = compiled(m);
    expect(demandsOf(out, 'Plastic waste')).toEqual({ Incineration: 1 });
    expect(out.columns.find((c) => c.product === 'Plastic waste')?.categoryType).toBe(
      'Waste scenario',
    );
    // 3 kg end to end: incineration 3 × 0.5.
    expect(gw(m, 'Maker')).toBeCloseTo(1.5, 12);
  });

  it('uses Others when the scenario has no specific waste type', () => {
    const s = scenario('Mixed waste', [
      separated('Incineration', 'Others', 100),
      remaining('Landfill', 100),
    ]);
    const m = model([s, factory('Maker', 'Mixed waste')], [], false);
    expect(demandsOf(compiled(m), 'Mixed waste')).toEqual({ Incineration: 1 });
    const t = scenario(
      'Typed waste',
      [separated('Incineration', 'Others', 100), remaining('Landfill', 100)],
      {},
      {
        wasteType: 'not defined',
      },
    );
    expect(demandsOf(compiled(model([t], [], false)), 'Typed waste')).toEqual({ Incineration: 1 });
  });

  it('scales handling inputs per kg of waste', () => {
    const s = scenario(
      'Handled waste',
      [remaining('Landfill', 100)],
      { technosphere: [technosphere('Power', 4, 'MJ')] },
      { amount: 2 },
    );
    expect(demandsOf(compiled(model([s], [], false)), 'Handled waste')).toEqual({
      Power: 2,
      Landfill: 1,
    });
  });
});

describe('errors stop the calculations that reach them, and no others', () => {
  const carLife = (eol: string, name = 'Car life') =>
    stage('life cycle', name, [
      sline('assembly', 'Car', 1),
      sline('wasteOrDisposalScenario', eol, 1),
    ]);
  const disposal = (lines: StageLine[], extra: { parameters?: Parameter[] } = {}) =>
    stage('disposal scenario', 'Mix', [sline('referenceAssembly', 'Car', 1), ...lines], extra);
  const wrongWay = () => scenario('Std', [remaining('Nowhere', 100)]);

  /** Analyze 1 of `product`: the messages of its errors when it stops, else those of its warnings. */
  const run = (m: LcaModel, product: string, project = 'FG', u = 'p') => {
    const setup: CalculationSetup = {
      name: 'S',
      calculation: 'analyze',
      products: [{ amount: 1, unit: u, product, project }],
      perSubCompartment: false,
      excludeInfrastructure: false,
      excludeLongTerm: false,
      chartOptions: {},
    };
    try {
      return { ok: true, list: calculate(m, setup, undefined).diagnostics };
    } catch (e) {
      if (!(e instanceof EngineError)) throw e;
      return { ok: false, list: e.diagnostics };
    }
  };
  const stops = (m: LcaModel, product: string, project?: string) => {
    const r = run(m, product, project);
    expect(r.ok, `${product} should stop`).toBe(false);
    return r.list.filter((d) => d.severity === 'error').map((d) => d.message);
  };
  const calculates = (m: LcaModel, product: string, project?: string, u?: string) => {
    const r = run(m, product, project, u);
    expect(r.list.filter((d) => d.severity === 'error')).toEqual([]);
    expect(r.ok, `${product} should calculate`).toBe(true);
    return r.list.map((d) => d.message);
  };

  it('a life cycle stops on a broken line of its disposal scenario', () => {
    const m = model(
      [std()],
      [
        disposal([sline('wasteScenarios', 'Std', 75, '%'), sline('reuses', 'Gone', 25, '%')]),
        carLife('Mix'),
      ],
    );
    expect(stops(m, 'Car life')).toEqual(['No reuse stage "Gone"']);
    expect(stops(m, 'Mix')).toEqual(['No reuse stage "Gone"']);
    expect(calculates(m, 'Car')).toEqual(['Not used by this setup: No reuse stage "Gone"']);
  });

  it('a life cycle stops on a bad percentage or bad parameters of its disposal scenario', () => {
    const typo = model(
      [std()],
      [disposal([sline('wasteScenarios', 'Std', 'typo', '%')]), carLife('Mix')],
    );
    expect(stops(typo, 'Car life')).toEqual([expect.stringContaining("Unknown parameter 'typo'")]);

    // The parameters fail once, for the first column that needs them; the others must stop as well.
    const loop: Parameter[] = [
      { kind: 'calculated', scope: 'process', name: 'a', expression: 'b' },
      { kind: 'calculated', scope: 'process', name: 'b', expression: 'a' },
    ];
    const cyclic = model(
      [std()],
      [
        carLife('Mix'),
        carLife('Mix', 'Second life'),
        disposal([sline('wasteScenarios', 'Std', 100, '%')], { parameters: loop }),
      ],
    );
    for (const p of ['Car life', 'Second life', 'Mix']) expect(stops(cyclic, p)).toHaveLength(1);
    calculates(cyclic, 'Car');
  });

  it('a life cycle stops on a missing destination, whatever the waste scenario is called', () => {
    for (const name of ['Std process', 'Std']) {
      const m = model([{ ...wrongWay(), name }], [carLife('Std')]);
      expect(stops(m, 'Car life')).toEqual([
        'No waste treatment or waste scenario provides "Nowhere"',
      ]);
      calculates(m, 'Car');
      calculates(m, 'Steel', 'FG', 'kg');
    }
  });

  it('names the missing product, for the hint about the library that has it', () => {
    const m = model([wrongWay()], [carLife('Std')]);
    expect(run(m, 'Car life').list.find((d) => d.severity === 'error')).toMatchObject({
      code: 'missing-provider',
      product: 'Nowhere',
      item: 'Std process',
    });
    const twice = model(
      [wrongWay(), treatment('Nowhere', 1), treatment('Nowhere', 2)],
      [carLife('Std')],
    );
    const e = run(twice, 'Car life').list.find((d) => d.severity === 'error')!;
    expect(e).toMatchObject({ code: 'ambiguous-provider' });
    expect(e.message).toMatch(/^Several items in "FG" provide "Nowhere": the process "Nowhere/);
    expect(e.product).toBeUndefined();
  });

  it('keeps two projects apart that use the same stage names', () => {
    const good = model([std()], [disposal([sline('wasteScenarios', 'Std', 100, '%')])]);
    const bad = model([std()], [disposal([sline('wasteScenarios', 'Gone', 100, '%')])]);
    const libs = [
      { ...good.libraries[0]!, name: 'Good' },
      { ...bad.libraries[0]!, name: 'Bad' },
    ];
    for (const libraries of [libs, [...libs].reverse()]) {
      const m = { ...good, libraries };
      calculates(m, 'Mix', 'Good');
      expect(stops(m, 'Mix', 'Bad')).toHaveLength(1);
    }
  });

  it('stops every user of an assembly whose composition has an error', () => {
    const line = (l: StageLine) => {
      const m = model(
        [std()],
        [
          stage('assembly', 'Bike', [sline('materialsAssemblies', 'Steel', 1, 'kg'), l]),
          ...['Mix', 'Mix 2'].map((name) =>
            stage('disposal scenario', name, [
              sline('referenceAssembly', 'Bike', 1),
              sline('wasteScenarios', 'Std', 100, '%'),
            ]),
          ),
        ],
      );
      // Neither scenario demands the assembly itself: they only send its materials to waste.
      expect(stops(m, 'Mix')).toHaveLength(1);
      expect(stops(m, 'Mix 2')).toHaveLength(1);
      expect(stops(m, 'Bike')).toHaveLength(1);
      calculates(m, 'Car');
    };
    line(sline('materialsAssemblies', 'PVC', 'typo', 'kg'));
    line(sline('materialsAssemblies', 'Wheel', 4, 'kg')); // Wheel is in p
    line(sline('materialsAssemblies', 'Gone', 1, 'kg'));
  });

  it('a part that isn’t measured by mass stops nothing, and every user of it is told (B28)', () => {
    const m = model(
      [std()],
      [
        stage('assembly', 'Box', [sline('materialsAssemblies', 'Power', 3, 'MJ')]),
        stage('life cycle', 'Box life', [
          sline('assembly', 'Box', 1),
          sline('wasteOrDisposalScenario', 'Std', 1),
        ]),
        // These send the assembly's materials to waste without demanding the assembly itself.
        ...['Mix', 'Mix 2'].map((name) =>
          stage('disposal scenario', name, [
            sline('referenceAssembly', 'Box', 1),
            sline('wasteScenarios', 'Std', 100, '%'),
          ]),
        ),
      ],
    );
    for (const p of ['Box', 'Box life', 'Mix', 'Mix 2'])
      expect(calculates(m, p)).toEqual([expect.stringContaining('not a mass unit')]);
    expect(calculates(m, 'Car')).toEqual([]);
    // With nothing to treat, a waste scenario that doesn't exist is still told.
    const typo = {
      ...m,
      libraries: m.libraries.map((l) => ({
        ...l,
        stages: l.stages.map((s) => ({
          ...s,
          lines: s.lines.map((x) =>
            x.section === 'wasteOrDisposalScenario' ? { ...x, name: 'Nowhere' } : x,
          ),
        })),
      })),
    };
    expect(calculates(typo, 'Box life')).toContainEqual(
      'No waste treatment or waste scenario provides "Nowhere"',
    );
  });

  it('a cycle stops the stages that reach it', () => {
    const m = model(
      [],
      [
        stage('assembly', 'A', [sline('materialsAssemblies', 'B', 1)]),
        stage('assembly', 'B', [sline('materialsAssemblies', 'A', 1)]),
        stage('assembly', 'C', [sline('materialsAssemblies', 'A', 1)]),
      ],
    );
    for (const p of ['A', 'B', 'C'])
      expect(stops(m, p)).toEqual([expect.stringContaining('cycle')]);
    calculates(m, 'Car');
  });

  it('lists an error once, however many columns have it', () => {
    const m = model(
      [wrongWay()],
      [
        disposal([sline('wasteScenarios', 'Std', 100, '%')]),
        carLife('Std'),
        carLife('Mix', 'Second life'),
      ],
    );
    const message = 'No waste treatment or waste scenario provides "Nowhere"';
    expect(run(m, 'Car life').list.map((d) => d.message)).toEqual([message]);
    expect(calculates(m, 'Car')).toEqual([`Not used by this setup: ${message}`]);
  });
});
