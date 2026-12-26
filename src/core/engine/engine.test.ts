/** The engine end to end on small synthetic models. */
import { describe, expect, it } from 'vitest';
import {
  createUnitTable,
  type CalculationSetup,
  type ElementaryExchange,
  type Method,
  type Process,
  type ProductOutput,
  type TechnosphereExchange,
  type Unit,
} from '../model';
import { calculate } from './calculate';
import {
  defaultIndicator,
  hasIndicatorStep,
  INDICATOR_STEPS,
  indicatorCategories,
  type ImpactSteps,
} from './lcia';
import { buildSystem } from './matrix/build';
import type { LcaModel } from './model';
import { runMonteCarlo } from './montecarlo';
import { buildNetwork, expandTree } from './network';
import {
  checksTable,
  inventoryTable,
  processContributionTable,
  resultTables,
  substanceContributionTable,
} from './results';
import { EngineError } from './types';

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
  unit('kWh', 3.6, 'MJ', 'Energy'),
  unit('p', 1, 'p', 'Amount'),
  unit('Pt', 1, 'Pt', 'Indicator'),
  unit('mPt', 0.001, 'Pt', 'Indicator'),
]);

const product = (
  name: string,
  amount: number | string,
  u = 'kg',
  allocation: number | string = 100,
): ProductOutput => ({
  name,
  amount,
  unit: u,
  allocation,
  wasteType: 'not defined',
  category: '',
});
const input = (
  name: string,
  amount: number | string,
  u = 'kg',
  section: TechnosphereExchange['section'] = 'materialsFuels',
): TechnosphereExchange => ({ section, name, amount, unit: u });
const air = (
  substance: string,
  amount: number | string,
  sub = '(unspecified)',
  u = 'kg',
): ElementaryExchange => ({
  section: 'emissionsToAir',
  substance,
  subCompartment: sub,
  amount,
  unit: u,
});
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

/** The header's switches of a setup with both "exclude" switches off. */
const SWITCHES_OFF = {
  'Exclude infrastructure processes': 'No',
  'Exclude long-term emissions': 'No',
};

/** GW (CO2 1, CH4 30) → damage HH (×0.01) → normalisation ×10 → weighting ×100 Pt. */
const method: Method = {
  name: 'Test method',
  useDamage: true,
  useNormalization: true,
  useWeighting: true,
  useAddition: true,
  weightingUnit: 'Pt',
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
        {
          compartment: 'air',
          subCompartment: '(unspecified)',
          substance: 'CH4',
          value: 30,
          unit: 'kg',
        },
      ],
    },
  ],
  damageCategories: [
    { name: 'HH', unit: 'DALY', factors: [{ impactCategory: 'GW', factor: 0.01 }] },
  ],
  nwSets: [
    {
      name: 'Set',
      level: 'damage',
      normalization: [{ category: 'HH', value: 10 }],
      weighting: [{ category: 'HH', value: 100 }],
    },
  ],
};

const setup = (
  products: CalculationSetup['products'],
  p: Partial<CalculationSetup> = {},
): CalculationSetup => ({
  name: 'S',
  calculation: 'analyze',
  method: { method: 'Test method', nwSet: 'Set' },
  products,
  perSubCompartment: false,
  excludeInfrastructure: false,
  excludeLongTerm: false,
  chartOptions: {},
  ...p,
});
const line = (product: string, amount: number, u = 'kg', project = 'FG') => ({
  amount,
  unit: u,
  product,
  project,
});

/**
 * FG: Final (2 kg) ← Mid 4 kg + Power 1.6 kWh, emits 1 kg CO2; Mid (1 kg) ← Steam 2 kg, avoided
 * Steam 0.5 kg, emits 0.1 kg CH4. BG: system processes Steam (per kg) and Power (per MJ).
 */
function chainModel(extra: Partial<Record<'fg' | 'bg', Process[]>> = {}): LcaModel {
  return {
    units,
    libraries: [
      {
        name: 'FG',
        parameters: [],
        stages: [],
        processes: [
          process('Final process', {
            products: [product('Final', 2)],
            technosphere: [input('Mid', 4), input('Power', 1.6, 'kWh', 'electricityHeat')],
            elementary: [air('CO2', 1)],
          }),
          process('Mid process', {
            products: [product('Mid', 1)],
            technosphere: [input('Steam', 2), input('Steam', 0.5, 'kg', 'avoidedProducts')],
            elementary: [air('CH4', 0.1)],
          }),
          ...(extra.fg ?? []),
        ],
      },
      {
        name: 'BG',
        parameters: [],
        stages: [],
        processes: [
          process('Steam', {
            kind: 'system',
            products: [product('Steam', 1)],
            elementary: [air('CO2', 0.2)],
          }),
          process('Power', {
            kind: 'system',
            products: [product('Power', 1, 'MJ')],
            elementary: [air('CO2', 0.1), air('CH4', 0.001)],
          }),
          ...(extra.bg ?? []),
        ],
      },
    ],
  };
}

// Hand calculation for 1 kg Final (scale 0.5 of the Final process): Mid 2 kg → Steam net 2·(2−0.5)
// = 3 kg → CO2 0.6; Mid CH4 0.2; Power 0.8 kWh = 2.88 MJ → CO2 0.288, CH4 0.00288; Final CO2 0.5.
// CO2 = 1.388, CH4 = 0.20288 → GW = 1.388 + 6.0864 = 7.4744.
const GW = 7.4744;

describe('engine on a synthetic chain', () => {
  it('builds a square A with own outputs on the diagonal and links by product name', () => {
    const sys = buildSystem(chainModel());
    expect(sys.activities.map((a) => a.product)).toEqual(['Final', 'Mid', 'Steam', 'Power']);
    expect(sys.a.rows).toBe(4);
    expect(sys.flows.map((f) => f.substance).sort()).toEqual(['CH4', 'CO2']);
    // Final's links per kg output: Mid −2, Power −0.8·3.6 MJ.
    expect(sys.links[0]!.map((l) => l.provider)).toEqual([1, 3]);
    expect(sys.links[0]![0]!.amount).toBe(-2);
    expect(sys.links[0]![1]!.amount).toBeCloseTo(-2.88, 14);
    // Mid: input −2 and avoided +0.5 on the same Steam row.
    expect(sys.links[1]!.map((l) => l.amount)).toEqual([-2, 0.5]);
  });

  it('reproduces the hand calculation through every impact step', () => {
    const r = calculate(chainModel(), setup([line('Final', 1)]), method);
    const total = r.columns[0]!;
    expect(total.name).toBe('Total');
    const s = total.impacts!;
    expect(s.characterization[0]).toBeCloseTo(GW, 12);
    expect(s.damage![0]).toBeCloseTo(GW * 0.01, 12);
    expect(s.normalization![0]).toBeCloseTo(GW * 0.1, 12);
    expect(s.weighting![0]).toBeCloseTo(GW * 10, 12);
    expect(s.singleScore).toBeCloseTo(GW * 10, 12);
  });

  it('links kWh inputs to a per-MJ system process (×3.6)', () => {
    const r = calculate(chainModel(), setup([line('Final', 2)]), method);
    const power = r.system.activities.findIndex((a) => a.product === 'Power');
    expect(r.columns[0]!.scaling[power]).toBeCloseTo(1.6 * 3.6, 12);
  });

  it('gives Analyze columns for the product and each direct input that sum to Total', () => {
    const r = calculate(chainModel(), setup([line('Final', 1)]), method);
    expect(r.columns.map((c) => c.name)).toEqual(['Total', 'Final', 'Mid', 'Power']);
    const scores = r.columns.map((c) => c.impacts!.singleScore!);
    expect(scores[1]! + scores[2]! + scores[3]!).toBeCloseTo(scores[0]!, 12);
    expect(r.columns[1]!.impacts!.characterization[0]).toBeCloseTo(0.5, 12);
  });

  it('runs Compare as one column per product line', () => {
    const r = calculate(
      chainModel(),
      setup([line('Final', 1), line('Mid', 1)], { calculation: 'compare' }),
      method,
    );
    expect(r.columns.map((c) => c.name)).toEqual(['Final', 'Mid']);
    // Mid alone: Steam 1.5 kg → CO2 0.3, CH4 0.1 → GW 3.3.
    expect(r.columns[1]!.impacts!.characterization[0]).toBeCloseTo(3.3, 12);
  });

  it('allocates by percentage and gives 0 % co-products zero burdens', () => {
    const model = chainModel({
      fg: [
        process('Split', {
          products: [
            product('A', 1, 'kg', 75),
            product('B', 3, 'kg', 25),
            product('Z', 1, 'kg', 0),
          ],
          technosphere: [input('Steam', 4)],
          elementary: [air('CO2', 2)],
        }),
      ],
    });
    const r = calculate(
      model,
      setup([line('A', 1), line('B', 1), line('Z', 1)], { calculation: 'compare' }),
      method,
    );
    const gw = r.columns.map((c) => c.impacts!.characterization[0]!);
    // A: 0.75·(2 + 4·0.2) = 2.1 per kg; B: 0.25·2.8/3; Z: 0.
    expect(gw[0]).toBeCloseTo(2.1, 12);
    expect(gw[1]).toBeCloseTo((0.25 * 2.8) / 3, 12);
    expect(gw[2]).toBe(0);
  });

  it('rejects allocation percentages that do not sum to 100', () => {
    const model = chainModel({
      fg: [
        process('Split', {
          products: [product('A', 1, 'kg', 60), product('B', 1, 'kg', 30)],
          elementary: [air('CO2', 1)],
        }),
      ],
    });
    for (const product of ['A', 'B']) {
      try {
        calculate(model, setup([line(product, 1)]), method);
        expect.unreachable();
      } catch (e) {
        expect((e as EngineError).diagnostics.map((d) => d.code)).toContain('allocation-sum');
      }
    }
    // The process doesn't block setups that don't use it.
    const other = calculate(model, setup([line('Final', 1)]), method);
    expect(other.diagnostics.some((d) => d.code === 'allocation-sum')).toBe(true);
  });

  it('rejects a single product at anything but 100 %, 0 % included (B16)', () => {
    for (const alloc of [60, 0]) {
      const model = chainModel({
        fg: [
          process('Single', {
            products: [product('Single', 1, 'kg', alloc)],
            elementary: [air('CO2', 1)],
          }),
        ],
      });
      try {
        calculate(model, setup([line('Single', 1)]), method);
        expect.unreachable();
      } catch (e) {
        const d = (e as EngineError).diagnostics.find((x) => x.code === 'allocation-sum');
        expect(d?.message).toBe(`The only product's allocation is ${alloc} %, not 100 %`);
      }
    }
  });

  it('evaluates expressions over database, project and process parameters', () => {
    const model = chainModel({
      fg: [
        process('Param', {
          products: [product('P', 'out')],
          elementary: [air('CO2', 'rate * 2')],
          parameters: [{ kind: 'input', scope: 'process', name: 'out', value: 4, hidden: false }],
        }),
      ],
    });
    const lib = model.libraries[0]!;
    const withParams: LcaModel = {
      ...model,
      libraries: [
        {
          ...lib,
          parameters: [
            { kind: 'input', scope: 'database', name: 'base', value: 3 },
            { kind: 'calculated', scope: 'project', name: 'Rate', expression: 'BASE + 1' },
          ].map((p) => ({ hidden: false, ...p }) as never),
        },
        model.libraries[1]!,
      ],
    };
    const r = calculate(withParams, setup([line('P', 1)]), method);
    // CO2 = rate·2 = 8 per 4 kg output → 2 per kg.
    expect(r.columns[0]!.impacts!.characterization[0]).toBeCloseTo(2, 12);
  });

  it('handles loops', () => {
    // U needs 0.5 V; V needs 0.2 U. Each emits 1 kg CO2 per kg.
    const model = chainModel({
      fg: [
        process('U', {
          products: [product('U', 1)],
          technosphere: [input('V', 0.5)],
          elementary: [air('CO2', 1)],
        }),
        process('V', {
          products: [product('V', 1)],
          technosphere: [input('U', 0.2)],
          elementary: [air('CO2', 1)],
        }),
      ],
    });
    const r = calculate(model, setup([line('U', 1)]), method);
    // s_U = 1/(1 − 0.1), s_V = 0.5·s_U.
    expect(r.columns[0]!.impacts!.characterization[0]).toBeCloseTo(1.5 / 0.9, 12);
    expect(r.diagnostics.some((d) => d.code === 'loop-not-converging')).toBe(false);
  });

  it('refuses loops of processes that use up more than they make (B17)', () => {
    // XM-U uses 0.5 XM-V, XM-V uses 2.5 XM-U: a direct solve gives −4 and −2, but
    // every turn of the loop needs 1.25 times as much, so there is no result.
    const model = chainModel({
      fg: [
        process('U', {
          products: [product('U', 1)],
          technosphere: [input('V', 0.5)],
          elementary: [air('CO2', 1)],
        }),
        process('V', {
          products: [product('V', 1)],
          technosphere: [input('U', 2.5)],
          elementary: [air('CO2', 1)],
        }),
        // XM-S uses 1.1 kg of its own product per kg: a direct solve gives −10.
        process('S', {
          products: [product('S', 1)],
          technosphere: [input('S', 1.1)],
          elementary: [air('CO2', 1)],
        }),
      ],
    });
    try {
      calculate(model, setup([line('U', 1)]), method);
      expect.unreachable();
    } catch (e) {
      const errors = (e as EngineError).diagnostics.filter(
        (x) => x.code === 'loop-not-converging' && x.severity === 'error',
      );
      expect(errors).toHaveLength(1);
      expect(errors[0]!.message).toContain('"U", "V"');
    }
    // A self-loop is netted, which gives −10 kg CO2 (B17 XM-S), with a warning.
    const s = calculate(model, setup([line('S', 1)]), method);
    expect(s.columns[0]!.inventory.reduce((x, y) => x + y, 0)).toBeCloseTo(-10, 9);
    expect(s.diagnostics.filter((d) => d.code === 'self-use').map((d) => d.item)).toEqual(['S']);
    // The U/V loop isn't reached: a warning only.
    expect(
      s.diagnostics.filter((d) => d.code === 'loop-not-converging').map((d) => d.severity),
    ).toEqual(['warning']);
    // A setup that doesn't reach the loops gets a warning only, and no self-use warning.
    const other = calculate(model, setup([line('Final', 1)]), method);
    expect(
      other.diagnostics.filter((d) => d.code === 'loop-not-converging').map((d) => d.severity),
    ).toEqual(['warning']);
    expect(other.diagnostics.some((d) => d.code === 'self-use')).toBe(false);
  });

  it('gives a product inside a loop one Analyze column named after it (B17)', () => {
    const model = chainModel({
      fg: [
        process('U', {
          products: [product('U', 1)],
          technosphere: [input('V', 0.5)],
          elementary: [air('CO2', 1)],
        }),
        process('V', {
          products: [product('V', 1)],
          technosphere: [input('U', 0.2)],
          elementary: [air('CO2', 1)],
        }),
        process('P', { products: [product('P', 1)], technosphere: [input('U', 1)] }),
      ],
    });
    const u = calculate(model, setup([line('U', 1)]), method);
    expect(u.columns.map((c) => c.name)).toEqual(['U']);
    expect(u.columns[0]!.impacts!.characterization[0]).toBeCloseTo(1.5 / 0.9, 12);
    // A product that only uses the loop keeps the usual columns.
    const p = calculate(model, setup([line('P', 1)]), method);
    expect(p.columns.map((c) => c.name)).toEqual(['Total', 'P', 'U']);
  });

  it('excludes infrastructure providers and their upstream when asked', () => {
    const model = chainModel({
      fg: [
        process('Infra', {
          infrastructure: true,
          products: [product('Machine', 1, 'p')],
          technosphere: [input('Steam', 10)],
          elementary: [air('CH4', 1)],
        }),
        process('User', {
          products: [product('Used', 1)],
          technosphere: [input('Machine', 0.1, 'p')],
          elementary: [air('CO2', 1)],
        }),
      ],
    });
    const gw = (exclude: boolean) =>
      calculate(model, setup([line('Used', 1)], { excludeInfrastructure: exclude }), method)
        .columns[0]!.impacts!.characterization[0]!;
    expect(gw(false)).toBeCloseTo(1 + 0.1 * (30 + 2), 12);
    expect(gw(true)).toBeCloseTo(1, 12);
  });

  it('drops long-term emissions when asked, and uses the (unspecified) CF otherwise', () => {
    const model = chainModel({
      fg: [
        process('LT', {
          products: [product('LT', 1)],
          elementary: [air('CO2', 1, 'low. pop., long-term'), air('CH4', 1)],
        }),
      ],
    });
    const gw = (exclude: boolean) =>
      calculate(model, setup([line('LT', 1)], { excludeLongTerm: exclude }), method).columns[0]!
        .impacts!.characterization[0]!;
    expect(gw(false)).toBeCloseTo(31, 12);
    expect(gw(true)).toBeCloseTo(30, 12);
  });

  it('reports missing and ambiguous providers, unit mismatches and singular systems', () => {
    const expectCode = (model: LcaModel, s: CalculationSetup, code: string) => {
      try {
        calculate(model, s, method);
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(EngineError);
        expect((e as EngineError).diagnostics.map((d) => d.code)).toContain(code);
      }
    };
    const missing = chainModel({
      fg: [process('M', { products: [product('M', 1)], technosphere: [input('Nowhere', 1)] })],
    });
    expectCode(missing, setup([line('M', 1)]), 'missing-provider');
    const mismatch = chainModel({
      fg: [process('M', { products: [product('M', 1)], technosphere: [input('Steam', 1, 'MJ')] })],
    });
    expectCode(mismatch, setup([line('M', 1)]), 'unit-mismatch');
    const twice = chainModel({
      fg: [process('S2', { products: [product('Steam2', 1)] })],
      bg: [
        process('Steam2 bg', { products: [product('Steam2', 1)] }),
        process('Steam2 other', { products: [product('Steam2', 1)] }),
      ],
    });
    // From FG the own library wins; from another library BG's two providers are ambiguous.
    expect(
      calculate(twice, setup([line('Steam2', 1)]), method).columns[0]!.scaling.some((v) => v === 1),
    ).toBe(true);
    expectCode(twice, setup([line('Steam2', 1, 'kg', 'BG')]), 'ambiguous-provider');
    const singular = chainModel({
      fg: [process('Self', { products: [product('Self', 1)], technosphere: [input('Self', 1)] })],
    });
    expectCode(singular, setup([line('Self', 1)]), 'singular');
  });

  it("writes the switches into every table's header", () => {
    const r = calculate(
      chainModel(),
      setup([line('Final', 1)], { excludeInfrastructure: true, perSubCompartment: true }),
      method,
    );
    const switches = { ...SWITCHES_OFF, 'Exclude infrastructure processes': 'Yes' };
    const t = resultTables(r);
    expect(t.inventory.header.fields).toEqual({ 'Per sub-compartment': 'Yes', ...switches });
    expect(inventoryTable(r, false).header.fields['Per sub-compartment']).toBe('No');
    for (const x of [t.characterization, t.damage, t.normalization, t.weighting, checksTable(r)]) {
      expect(x!.header.fields).toEqual(switches);
    }
    expect(resultTables(r, { perImpactCategory: true }).damage!.header.fields).toEqual({
      'Per impact category': 'Yes',
      ...switches,
    });
  });

  // Heat A gives 1 and Heat B 10; one row "Heat" of 11 hid which of them matters.
  it('keeps processes apart that supply the same product name', () => {
    const heat = (name: string, co2: number) =>
      process(name, {
        identifier: name,
        products: [product('Heat', 1)],
        elementary: [air('CO2', co2)],
      });
    const result = (names: string[]) =>
      calculate(
        chainModel({
          fg: [
            process('User', {
              products: [product('Used', 1)],
              technosphere: names.map((provider) => ({ ...input('Heat', 1), provider })),
            }),
          ],
          bg: [heat('Heat A', 1), heat('Heat B', 10)],
        }),
        setup([line('Used', 1)]),
        method,
      );
    const gw = { step: 'Characterization', category: 'GW' } as const;
    const both = result(['Heat A', 'Heat B']);
    const rows = (r: typeof both) =>
      processContributionTable(r, gw).rows.map((x) => [...x.key, x.values[0]]);
    expect(rows(both)).toEqual([
      ['Total of all processes', '', 11],
      ['Used', 'FG', 0],
      ['Heat · Heat A', 'BG', 1],
      ['Heat · Heat B', 'BG', 10],
    ]);
    const nodes = [...buildNetwork(both, 0, [gw]).nodes.values()];
    expect(nodes.map((n) => n.label)).toEqual(['Used', 'Heat · Heat A', 'Heat · Heat B']);
    // Alone in the result, the product's name is enough.
    expect(rows(result(['Heat B']))[2]).toEqual(['Heat', 'BG', 10]);
  });

  it('links to a named provider process first, then falls back to the name rules', () => {
    // Two BG providers of "Heat" make the name ambiguous; the provider identifier decides.
    const heatUser = (provider?: string) =>
      process('User', {
        products: [product('Used', 1)],
        technosphere: [{ ...input('Heat', 1), ...(provider !== undefined && { provider }) }],
      });
    const model = (provider?: string) =>
      chainModel({
        fg: [heatUser(provider)],
        bg: [
          process('Heat A', {
            identifier: 'uuid-a',
            products: [product('Heat', 1)],
            elementary: [air('CO2', 1)],
          }),
          process('Heat B', {
            identifier: 'uuid-b',
            products: [product('Heat', 1)],
            elementary: [air('CO2', 2)],
          }),
        ],
      });
    const gw = (m: LcaModel) =>
      calculate(m, setup([line('Used', 1)]), method).columns[0]!.impacts!.characterization[0]!;
    expect(gw(model('uuid-b'))).toBeCloseTo(2, 12);
    expect(gw(model('uuid-a'))).toBeCloseTo(1, 12);
    // An unknown provider falls back to the name rules, which find two candidates.
    expect(() => gw(model('uuid-x'))).toThrow(EngineError);
    expect(() => gw(model())).toThrow(EngineError);
  });

  it('ignores errors in processes the demand does not reach, as warnings', () => {
    const model = chainModel({
      fg: [
        process('Draft', { products: [product('Draft', 1)], technosphere: [input('Nowhere', 1)] }),
        process('Bad amount', { products: [product('Bad', -1)] }),
      ],
    });
    const r = calculate(model, setup([line('Final', 1)]), method);
    expect(r.columns[0]!.impacts!.characterization[0]).toBeCloseTo(GW, 12);
    const notUsed = r.diagnostics.filter((d) => d.message.startsWith('Not used by this setup'));
    expect(notUsed.map((d) => d.code).sort()).toEqual(['missing-provider', 'zero-product-amount']);
    expect(() => calculate(model, setup([line('Draft', 1)]), method)).toThrow(EngineError);
  });

  it('a loop that uses exactly what it makes stops only the setups that reach it', () => {
    const selfUser = process('Self', {
      products: [product('Self', 1)],
      technosphere: [input('Self', 1)],
      elementary: [air('CO2', 5)],
    });
    const model = chainModel({
      fg: [
        selfUser,
        process('Self user', { products: [product('User', 1)], technosphere: [input('Self', 1)] }),
        process('Half', { products: [product('Half', 1)], technosphere: [input('Double', 2)] }),
        process('Double', { products: [product('Double', 1)], technosphere: [input('Half', 0.5)] }),
      ],
    });
    const warnings = (s: CalculationSetup) =>
      calculate(model, s, method)
        .diagnostics.filter((d) => d.code === 'singular')
        .map((d) => [d.severity, d.message]);
    const both = [
      ['warning', 'Not used by this setup: "Self" uses all it makes, so it has no result'],
      [
        'warning',
        'Not used by this setup: The loop of "Half", "Double" uses all it makes, so it has no result',
      ],
    ];
    const byMessage = (x: readonly string[], y: readonly string[]) => x[1]!.localeCompare(y[1]!);

    // Analyze: the numbers, network and tree of the same model without the loops.
    const analyze = setup([line('Final', 1)]);
    expect(warnings(analyze).sort(byMessage)).toEqual(both.sort(byMessage));
    const r = calculate(model, analyze, method);
    const plain = calculate(chainModel(), analyze, method);
    expect(resultTables(r)).toEqual(resultTables(plain));
    r.columns.forEach((_, i) => {
      const [net, want] = [buildNetwork(r, i), buildNetwork(plain, i)];
      expect(net.total).toEqual(want.total);
      expect([...net.nodes.values()].map((x) => [x.product, x.amount, x.cumulative])).toEqual(
        [...want.nodes.values()].map((x) => [x.product, x.amount, x.cumulative]),
      );
    });

    // Compare.
    const compare = setup([line('Final', 1), line('Mid', 1)], { calculation: 'compare' });
    expect(warnings(compare)).toHaveLength(2);
    expect(resultTables(calculate(model, compare, method))).toEqual(
      resultTables(calculate(chainModel(), compare, method)),
    );

    // The setups that reach one still stop, also when only one of their products does.
    for (const s of [
      setup([line('Self', 1)]),
      setup([line('User', 1)]),
      setup([line('Half', 1)]),
      setup([line('Final', 1), line('User', 1)], { calculation: 'compare' }),
    ]) {
      try {
        calculate(model, s, method);
        expect.unreachable();
      } catch (e) {
        const errors = (e as EngineError).diagnostics.filter((d) => d.severity === 'error');
        expect(errors.map((d) => d.code)).toEqual(['singular']);
        expect(['Self', 'Half', 'Double']).toContain(errors[0]!.item);
      }
    }
  });

  it('a Monte Carlo run is not stopped by an unused loop either', async () => {
    const model = chainModel({
      fg: [process('Self', { products: [product('Self', 1)], technosphere: [input('Self', 1)] })],
    });
    const mc = await runMonteCarlo(
      { model, setup: setup([line('Final', 1)]), method },
      { runs: 3, seed: 1 },
    );
    expect(mc.indicators[0]!.stats.mean).toBeCloseTo(GW, 12);
  });

  it('rejects a setup without product lines', () => {
    expect(() => calculate(chainModel(), setup([]), method)).toThrow(/no product lines/);
  });

  it('gives 0 % co-products with amount 0 an empty column instead of an error', () => {
    const model = chainModel({
      fg: [
        process('Split', {
          products: [product('A', 1, 'kg', 100), product('Nil', 0, 'kg', 0)],
          elementary: [air('CO2', 1)],
        }),
      ],
    });
    expect(
      calculate(model, setup([line('A', 1)]), method).columns[0]!.impacts!.characterization[0],
    ).toBeCloseTo(1, 12);
  });

  it('makes tables and contributions that sum to the total', () => {
    const r = calculate(chainModel(), setup([line('Final', 1)]), method);
    const t = resultTables(r);
    expect(t.inventory.keyColumns).toEqual(['Substance', 'Compartment']);
    expect(t.inventory.rows.map((x) => x.key)).toEqual([
      ['CH4', 'Air'],
      ['CO2', 'Air'],
    ]);
    expect(t.weighting!.rows[0]!.key).toEqual(['Total']);
    expect(t.normalization!.rows[0]!.unit).toBe('');
    const pc = processContributionTable(r);
    const [totalRow, ...rows] = pc.rows;
    expect(totalRow!.key[0]).toBe('Total of all processes');
    expect(totalRow!.values[0]).toBeCloseTo(r.columns[0]!.impacts!.singleScore!, 12);
    expect(rows.reduce((sum, x) => sum + x.values[0]!, 0)).toBeCloseTo(totalRow!.values[0]!, 12);
    expect(rows.map((x) => x.key)).toEqual([
      ['Final', 'FG'],
      ['Mid', 'FG'],
      ['Steam', 'BG'],
      ['Power', 'BG'],
    ]);
    const perSub = inventoryTable(r, true);
    expect(perSub.keyColumns).toHaveLength(3);
  });

  it('builds a network whose root cumulative equals the total and whose edges match the Analyze columns', () => {
    const r = calculate(chainModel(), setup([line('Final', 1)]), method);
    const net = buildNetwork(r);
    expect(net.indicators.at(-1)!.name).toBe('Single score');
    const root = net.nodes.get(net.root)!;
    expect(root.cumulative[0]).toBeCloseTo(GW, 12);
    const midEdge = net.edges.find(
      (e) => e.to === net.root && r.system.activities[e.from]!.product === 'Mid',
    )!;
    expect(midEdge.cumulative[0]).toBeCloseTo(r.columns[2]!.impacts!.characterization[0]!, 12);
    const tree = expandTree(net, { maxDepth: 5 });
    expect(tree.children.map((c) => c.product)).toEqual(['Mid', 'Power']);
    expect(tree.children[0]!.children.map((c) => c.product)).toEqual(['Steam', 'Steam']);

    // A node budget stops the expansion and marks where children were left out.
    const small = expandTree(net, { maxDepth: 5, maxNodes: 3 });
    const count = (t: typeof small): number => 1 + t.children.reduce((n, c) => n + count(c), 0);
    expect(count(small)).toBe(3);
    expect(small.children[0]!.truncated).toBe(true);
    expect(expandTree(net, { maxDepth: 5, maxNodes: 100 })).toEqual(tree);
  });
});

/**
 * Checks: X (1 kg) ← 0.5 kg Y, emits 2 kg CO2, 0.4 kg "Unrated A" and 0.1 kg "Unrated L"
 * (long-term); Y (1 kg) emits 0.2 kg Unrated A; Z (not reached) emits 3 kg "Unrated B". Analyze 2
 * kg X: columns Total, X, Y. Unrated A = 0.8 (X) + 0.2 (Y) = 1.0; Unrated L = 0.2 (X); GW = 4 (X).
 */
describe('Checks: substances without a characterisation factor', () => {
  const LONG = 'low. pop., long-term';
  const model: LcaModel = {
    units,
    libraries: [
      {
        name: 'FG',
        parameters: [],
        stages: [],
        processes: [
          process('X process', {
            products: [product('X', 1)],
            technosphere: [input('Y', 0.5)],
            elementary: [air('CO2', 2), air('Unrated A', 0.4), air('Unrated L', 0.1, LONG)],
          }),
          process('Y process', {
            products: [product('Y', 1)],
            elementary: [air('Unrated A', 0.2)],
          }),
          process('Z process', {
            products: [product('Z', 1)],
            elementary: [air('Unrated B', 3)],
          }),
        ],
      },
    ],
  };
  const run = (excludeLongTerm: boolean) =>
    calculate(model, setup([line('X', 2)], { excludeLongTerm }), method);
  const names = (r: ReturnType<typeof run>) =>
    r.missingCf.map((i) => r.system.flows[i]!.substance).sort();

  it('lists only the unrated flows that are in this result, and leaves long-term ones out when asked', () => {
    const r = run(true);
    expect(r.columns.map((c) => c.name)).toEqual(['Total', 'X', 'Y']);
    expect(names(r)).toEqual(['Unrated A']);
    expect(names(run(false))).toEqual(['Unrated A', 'Unrated L']);
    // Impacts are unchanged by the check.
    expect(r.columns.map((c) => c.impacts!.characterization[0]!)).toEqual([4, 4, 0]);
    // One summary diagnostic instead of one per flow.
    const missing = r.diagnostics.filter((d) => d.code === 'missing-cf');
    expect(missing).toHaveLength(1);
    expect(missing[0]!.message).toBe(
      '1 substance in this result has no characterisation factor; see the Checks tab',
    );
    expect(run(false).diagnostics.find((d) => d.code === 'missing-cf')!.message).toMatch(
      /^2 substances/,
    );
  });

  it('gives each unrated substance its amount per column, largest Total first', () => {
    const t = checksTable(run(false));
    expect(t.header.results).toBe('Checks');
    expect(t.keyColumns).toEqual(['Substance', 'Compartment', 'Subcompartment']);
    expect(t.valueColumns).toEqual(['Total', 'X', 'Y']);
    expect(t.rows.map((row) => [...row.key, row.unit])).toEqual([
      ['Unrated A', 'Air', '', 'kg'],
      ['Unrated L', 'Air', LONG, 'kg'],
    ]);
    const close = (a: readonly number[], b: number[]) =>
      a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 12));
    close(t.rows[0]!.values, [1, 0.8, 0.2]);
    close(t.rows[1]!.values, [0.2, 0.2, 0]);
    expect(checksTable(run(true)).rows).toHaveLength(1);
  });

  it('has no rows and no diagnostic when every flow is rated', () => {
    const r = calculate(chainModel(), setup([line('Final', 1)]), method);
    expect(r.missingCf).toEqual([]);
    expect(r.diagnostics.some((d) => d.code === 'missing-cf')).toBe(false);
    expect(checksTable(r).rows).toEqual([]);
  });
});

/**
 * Substance contribution (the layout of B22 is pinned in
 * golden-synthetic.test.ts): the Checks model plus 1 g CH4 in Y; Analyze 2 kg X. GW: CO2 4 (X), CH4
 * 0.03 (Y), Unrated A and Unrated L 0; Total 4.03.
 */
describe('Inventory by indicator (substance contribution)', () => {
  const LONG = 'low. pop., long-term';
  const model: LcaModel = {
    units,
    libraries: [
      {
        name: 'FG',
        parameters: [],
        stages: [],
        processes: [
          process('X process', {
            products: [product('X', 1)],
            technosphere: [input('Y', 0.5)],
            elementary: [air('CO2', 2), air('Unrated A', 0.4), air('Unrated L', 0.1, LONG)],
          }),
          process('Y process', {
            products: [product('Y', 1)],
            elementary: [air('Unrated A', 0.2), air('CH4', 0.001)],
          }),
        ],
      },
    ],
  };
  const run = (excludeLongTerm = false) =>
    calculate(model, setup([line('X', 2)], { excludeLongTerm }), method);

  it('lists Total of all compartments first, then every substance A-Z, unrated ones at 0', () => {
    const t = substanceContributionTable(run(), { step: 'Characterization' });
    expect(t.header.results).toBe('Inventory');
    expect(t.header.indicator).toBe('Characterization');
    expect(t.header.fields).toEqual({
      Category: 'GW',
      'Per sub-compartment': 'No',
      'Cut-off': '0 %',
      ...SWITCHES_OFF,
    });
    expect(t.valueColumns).toEqual(['Total', 'X', 'Y']);
    expect(t.rows.map((x) => [...x.key, x.unit])).toEqual([
      ['Total of all compartments', '', 'kg CO2 eq'],
      ['CH4', 'Air', 'kg CO2 eq'],
      ['CO2', 'Air', 'kg CO2 eq'],
      ['Unrated A', 'Air', 'kg CO2 eq'],
      ['Unrated L', 'Air', 'kg CO2 eq'],
    ]);
    const [total, ch4, co2, a, l] = t.rows;
    expect(co2!.values).toEqual([4, 4, 0]);
    ch4!.values.forEach((v, j) => expect(v).toBeCloseTo([0.03, 0, 0.03][j]!, 12));
    expect(a!.values).toEqual([0, 0, 0]);
    expect(l!.values).toEqual([0, 0, 0]);
    total!.values.forEach((v, j) => expect(v).toBeCloseTo([4.03, 4, 0.03][j]!, 12));
    // The rows add up to the Total, and the Total matches the Characterization table.
    expect(total!.values[0]).toBeCloseTo(run().columns[0]!.impacts!.characterization[0]!, 12);
  });

  it('follows the method chain for each step, with its unit', () => {
    const r = run();
    const totalOf = (step: Parameters<typeof substanceContributionTable>[1]['step']) =>
      substanceContributionTable(r, { step }).rows[0]!;
    const steps = r.columns[0]!.impacts!;
    expect(totalOf('Damage assessment').values[0]).toBeCloseTo(steps.damage![0]!, 12);
    expect(totalOf('Damage assessment').unit).toBe('DALY');
    expect(totalOf('Normalization').values[0]).toBeCloseTo(steps.normalization![0]!, 12);
    expect(totalOf('Normalization').unit).toBe('');
    expect(totalOf('Weighting').values[0]).toBeCloseTo(steps.weighting![0]!, 12);
    expect(totalOf('Single score').values[0]).toBeCloseTo(steps.singleScore!, 12);
    expect(totalOf('Single score').unit).toBe('Pt');
    expect(substanceContributionTable(r, { step: 'Single score' }).header.fields).toEqual({
      'Per sub-compartment': 'No',
      'Cut-off': '0 %',
      ...SWITCHES_OFF,
    });
    expect(hasIndicatorStep(r.method!, 'Single score')).toBe(true);
  });

  it('sums the rows below the cut-off into Remaining substances, after the Total', () => {
    const t = substanceContributionTable(run(), { step: 'Characterization', cutoff: 0.05 });
    expect(t.header.fields['Cut-off']).toBe('5 %');
    expect(t.rows.map((x) => x.key[0])).toEqual([
      'Total of all compartments',
      'Remaining substances',
      'CO2',
    ]);
    t.rows[1]!.values.forEach((v, j) => expect(v).toBeCloseTo([0.03, 0, 0.03][j]!, 12));
    // Measured on another column: in Y, CH4 is all of it and CO2 nothing.
    const y = substanceContributionTable(run(), {
      step: 'Characterization',
      cutoff: 0.05,
      column: 2,
    });
    expect(y.rows.map((x) => x.key[0])).toEqual([
      'Total of all compartments',
      'Remaining substances',
      'CH4',
    ]);
    expect(y.rows[1]!.values).toEqual([4, 4, 0]);
  });

  it('keeps sub-compartments apart when asked and leaves excluded long-term flows out', () => {
    const t = substanceContributionTable(run(true), { step: 'Characterization' }, true);
    expect(t.keyColumns).toEqual(['Substance', 'Compartment', 'Subcompartment']);
    expect(t.rows[0]!.key).toEqual(['Total of all compartments', '', '']);
    expect(t.rows.map((x) => x.key[0])).not.toContain('Unrated L');
  });

  // A damage category and its normalised and weighted values share a name, so the step
  // decides; every process's part adds up to the column's own result, in Analyze and Compare.
  it.each(['analyze', 'compare'] as const)(
    'gives processes and the network every step (%s)',
    (c) => {
      const r = calculate(model, setup([line('X', 2), line('Y', 1)], { calculation: c }), method);
      const m = r.method!;
      const of = (s: ImpactSteps, step: string, i: number) =>
        step === 'Characterization'
          ? s.characterization[i]!
          : step === 'Damage assessment'
            ? s.damage![i]!
            : step === 'Normalization'
              ? s.normalization![i]!
              : step === 'Weighting'
                ? s.weighting![i]!
                : s.singleScore!;
      let views = 0;
      for (const step of INDICATOR_STEPS) {
        const names = step === 'Single score' ? [undefined] : indicatorCategories(m, step);
        names.forEach((cat, i) => {
          const choice = { step, ...(cat && { category: cat.name }) };
          const t = processContributionTable(r, choice);
          expect(t.header.indicator).toBe(step);
          expect(t.header.fields).toEqual({
            ...(cat && { Category: cat.name }),
            ...SWITCHES_OFF,
          });
          r.columns.forEach((col, j) => {
            const want = of(col.impacts!, step, i);
            const sum = t.rows.slice(1).reduce((s, x) => s + x.values[j]!, 0);
            expect(t.rows[0]!.values[j]).toBeCloseTo(want, 12);
            expect(sum).toBeCloseTo(want, 12);
            const net = buildNetwork(r, j, [choice]);
            expect(net.indicators).toMatchObject([{ step, name: cat?.name ?? step }]);
            expect(expandTree(net).cumulative[0]).toBeCloseTo(want, 12);
          });
          views++;
        });
      }
      expect(views).toBeGreaterThanOrEqual(5);
      expect(processContributionTable(r)).toEqual(
        processContributionTable(r, { step: 'Single score' }),
      );
    },
  );

  it('lists each category with the unit its values have at that step', () => {
    const r = calculate(model, setup([line('X', 2)]), method);
    const unitsAt = (step: (typeof INDICATOR_STEPS)[number]) =>
      new Set(indicatorCategories(r.method!, step).map((c) => c.unit));
    expect(unitsAt('Damage assessment')).toContain('DALY');
    expect(unitsAt('Normalization')).toEqual(new Set(['']));
    expect(unitsAt('Weighting')).toEqual(new Set(['Pt']));
  });

  it('tells categories with the same name apart', () => {
    const [first] = method.impactCategories;
    const repeated: Method = {
      ...method,
      useDamage: false,
      damageCategories: [],
      nwSets: [],
      impactCategories: [
        first!,
        {
          ...first!,
          unit: 'other eq',
          factors: first!.factors.map((f) => ({ ...f, value: f.value * 10 })),
        },
      ],
    };
    const r = calculate(
      model,
      setup([line('X', 2)], { method: { method: 'Test method' } }),
      repeated,
    );
    const names = indicatorCategories(r.method!, 'Characterization').map((c) => c.name);
    expect(names).toEqual([first!.name, `${first!.name} (2)`]);
    const totals = names.map((category) => {
      const choice = { step: 'Characterization', category } as const;
      const total = processContributionTable(r, choice).rows[0]!;
      expect(expandTree(buildNetwork(r, 0, [choice])).cumulative[0]).toBeCloseTo(
        total.values[0]!,
        12,
      );
      return total;
    });
    expect(totals[1]!.unit).toBe('other eq');
    expect(totals[1]!.values[0]).toBeCloseTo(totals[0]!.values[0]! * 10, 9);
    expect(totals[0]!.values[0]).not.toBe(0);
    const all = expandTree(buildNetwork(r)).cumulative;
    expect(all[1]).toBeCloseTo(all[0]! * 10, 9);
  });

  it('starts at the first impact category without a single score, and refuses other steps', () => {
    const plain: Method = { ...method, useDamage: false, damageCategories: [], nwSets: [] };
    const r = calculate(model, setup([line('X', 2)], { method: { method: 'Test method' } }), plain);
    expect(defaultIndicator(r.method!)).toEqual({ step: 'Characterization' });
    expect(processContributionTable(r).header.fields).toEqual({
      Category: method.impactCategories[0]!.name,
      ...SWITCHES_OFF,
    });
    for (const ask of [
      (step: (typeof INDICATOR_STEPS)[number]) => processContributionTable(r, { step }),
      (step: (typeof INDICATOR_STEPS)[number]) => buildNetwork(r, 0, [{ step }]),
    ]) {
      expect(() => ask('Damage assessment')).toThrow(/no damage assessment/);
      expect(() => ask('Single score')).toThrow(/no single score/);
    }
    expect(() =>
      processContributionTable(r, { step: 'Characterization', category: 'Nope' }),
    ).toThrow(/Unknown characterization category "Nope"/);
  });

  it('refuses a missing method, step or category', () => {
    const noMethod = calculate(model, { ...setup([line('X', 2)]), method: undefined }, undefined);
    expect(() => substanceContributionTable(noMethod, { step: 'Characterization' })).toThrow(
      /needs a method/,
    );
    expect(() =>
      substanceContributionTable(run(), { step: 'Characterization', category: 'Nope' }),
    ).toThrow(/Unknown characterization category "Nope"/);
    const plain: Method = { ...method, useDamage: false, damageCategories: [], nwSets: [] };
    const r = calculate(model, setup([line('X', 2)], { method: { method: 'Test method' } }), plain);
    expect(hasIndicatorStep(r.method!, 'Damage assessment')).toBe(false);
    expect(() => substanceContributionTable(r, { step: 'Damage assessment' })).toThrow(
      /no damage assessment/,
    );
    expect(() => substanceContributionTable(r, { step: 'Single score' })).toThrow(
      /no single score/,
    );
  });
});
