import { describe, expect, it } from 'vitest';
import { calculate } from '../engine/calculate';
import type { LcaModel } from '../engine/model';
import {
  createUnitTable,
  type CalculationSetup,
  type ElementaryExchange,
  type Method,
  type Process,
  type Unit,
} from '../model';
import {
  applyMapping,
  coverageReport,
  createMappingSession,
  createMatcher,
  createRuleIndex,
  normalizeCas,
  parseFedeflMapping,
  proposalToRule,
  toFedeflCsv,
  FEDEFL_MAPPING_COLUMNS,
  type FlowDescriptor,
  type MappingRule,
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
const units = createUnitTable([
  unit('kg', 1, 'kg', 'Mass'),
  unit('g', 0.001, 'kg', 'Mass'),
  unit('m3', 1, 'm3', 'Volume'),
]);

const fd = (
  p: Partial<FlowDescriptor> & Pick<FlowDescriptor, 'list' | 'name'>,
): FlowDescriptor => ({
  context: '',
  compartment: 'air',
  subCompartment: '(unspecified)',
  unit: 'kg',
  ...p,
});

describe('CAS numbers', () => {
  it('normalises leading zeros and rejects non-CAS text', () => {
    expect(normalizeCas('000124-38-9')).toBe('124-38-9');
    expect(normalizeCas('CAS 124-38-9')).toBe('124-38-9');
    expect(normalizeCas('124389')).toBeUndefined();
    expect(normalizeCas(undefined)).toBeUndefined();
  });
});

describe('matcher', () => {
  const targets: FlowDescriptor[] = [
    fd({
      list: 'Flowtally',
      name: 'Carbon dioxide, fossil',
      cas: '000124-38-9',
      context: 'Air/(unspecified)',
    }),
    fd({
      list: 'Flowtally',
      name: 'Carbon dioxide, biogenic',
      cas: '000124-38-9',
      context: 'Air/(unspecified)',
    }),
    fd({
      list: 'Flowtally',
      name: 'Methane, fossil',
      subCompartment: 'low. pop.',
      context: 'Air/low. pop.',
      synonyms: ['marsh gas'],
    }),
    fd({
      list: 'Flowtally',
      name: 'Water',
      compartment: 'water',
      unit: 'm3',
      context: 'Water/(unspecified)',
    }),
    fd({ list: 'openLCA', name: 'Lead', uuid: 'u-lead', context: 'Emission to air/unspecified' }),
  ];
  const m = createMatcher(targets, units);

  it('tries UUID, then name, then CAS, then synonyms', () => {
    expect(m.match(fd({ list: 'X', name: 'Plumbum', uuid: 'u-lead' })).proposal).toMatchObject({
      step: 'uuid',
      confidence: 1,
    });
    expect(m.match(fd({ list: 'FEDEFL', name: 'carbon dioxide, FOSSIL' })).proposal).toMatchObject({
      step: 'name',
      confidence: 0.95,
    });
    expect(m.match(fd({ list: 'FEDEFL', name: 'Carbon dioxide fossil' })).proposal?.step).toBe(
      'name',
    );
    // Two names share the CAS; the one containing the source name wins.
    const cas = m.match(
      fd({ list: 'FEDEFL', name: 'Carbon dioxide, biogenic (short cycle)', cas: '124-38-9' }),
    );
    expect(cas.proposal).toMatchObject({
      step: 'cas',
      target: { name: 'Carbon dioxide, biogenic' },
    });
    // With no name to prefer, two CO2 names sharing the CAS are ambiguous.
    expect(
      m.match(fd({ list: 'FEDEFL', name: 'Carbon dioxide', cas: '124-38-9' })).ambiguous,
    ).toHaveLength(2);
    expect(
      m.match(fd({ list: 'FEDEFL', name: 'marsh gas', subCompartment: 'low population density' }))
        .proposal,
    ).toMatchObject({ step: 'synonym', confidence: 0.75 });
  });

  it('requires compatible sub-compartments and convertible units', () => {
    // Target sub-compartment (unspecified) works as a fallback, with lower confidence.
    expect(
      m.match(
        fd({ list: 'FEDEFL', name: 'Carbon dioxide, fossil', subCompartment: 'troposphere/rural' }),
      ).proposal?.confidence,
    ).toBe(0.85);
    // A specific target sub-compartment doesn't take a different source one.
    expect(m.match(fd({ list: 'FEDEFL', name: 'Methane, fossil' })).proposal).toBeUndefined();
    expect(
      m.match(fd({ list: 'FEDEFL', name: 'Carbon dioxide, fossil', unit: 'g' })).proposal
        ?.conversionFactor,
    ).toBe(0.001);
    expect(
      m.match(fd({ list: 'FEDEFL', name: 'Water', compartment: 'water', unit: 'kg' })).proposal,
    ).toBeUndefined();
  });

  it('turns proposals into proposed rules', () => {
    const src = fd({
      list: 'FEDEFL',
      name: 'Carbon dioxide',
      uuid: 'f-co2',
      context: 'emission/air',
      unit: 'g',
    });
    const p = m.match({ ...src, name: 'Carbon dioxide, fossil' }).proposal!;
    expect(proposalToRule(src, p, '2026-10-13')).toMatchObject({
      sourceListName: 'FEDEFL',
      sourceFlowUuid: 'f-co2',
      targetListName: 'Flowtally',
      targetFlowName: 'Carbon dioxide, fossil',
      conversionFactor: 0.001,
      status: 'proposed',
      origin: 'auto:name',
      lastUpdated: '2026-10-13',
    });
  });
});

const rule = (p: Partial<MappingRule>): MappingRule => ({
  sourceListName: 'X',
  sourceFlowName: 'x',
  sourceFlowContext: '',
  matchCondition: '=',
  conversionFactor: 1,
  targetFlowName: 'y',
  targetFlowContext: '',
  targetListName: 'FEDEFL',
  status: 'accepted',
  origin: 'user',
  ...p,
});

describe('rule index', () => {
  const rules = [
    // openLCA → FEDEFL (as in FEDEFL's openLCA.csv)
    rule({
      id: 1,
      sourceListName: 'openLCA',
      sourceFlowName: 'Lead',
      sourceFlowUuid: 'o-pb',
      targetFlowName: 'Lead',
      targetFlowUuid: 'f-pb',
    }),
    rule({
      id: 2,
      sourceListName: 'openLCA',
      sourceFlowName: 'Lead (II)',
      sourceFlowUuid: 'o-pb2',
      targetFlowName: 'Lead',
      targetFlowUuid: 'f-pb',
      confidence: 0.5,
    }),
    // Flowtally → FEDEFL, in grams per kg
    rule({
      id: 3,
      sourceListName: 'Flowtally',
      sourceFlowName: 'Lead',
      sourceFlowContext: 'Air/(unspecified)',
      sourceUnit: 'g',
      targetFlowName: 'Lead',
      targetFlowUuid: 'f-pb',
      targetUnit: 'kg',
      conversionFactor: 0.001,
    }),
    rule({
      id: 4,
      sourceListName: 'Flowtally',
      sourceFlowName: 'Zinc',
      sourceFlowContext: 'Air/(unspecified)',
      targetFlowName: 'Zinc',
      targetFlowUuid: 'f-zn',
      status: 'proposed',
    }),
    rule({
      id: 5,
      sourceListName: 'Flowtally',
      sourceFlowName: 'Tin',
      sourceFlowContext: 'Air/(unspecified)',
      targetFlowName: 'Tin',
      targetFlowUuid: 'f-sn',
      status: 'rejected',
    }),
    rule({
      id: 6,
      sourceListName: 'ecoinvent',
      sourceFlowName: 'Lead',
      targetListName: 'openLCA',
      targetFlowName: 'Lead',
      targetFlowUuid: 'o-pb',
      matchCondition: '~',
    }),
  ];

  it('resolves backwards from FEDEFL, preferring the better of several candidates', () => {
    const idx = createRuleIndex(rules);
    const r = idx.resolve(fd({ list: 'FEDEFL', name: 'Lead', uuid: 'f-pb' }), 'openLCA');
    expect(r).toMatchObject({
      name: 'Lead',
      uuid: 'o-pb',
      via: 'direct',
      factor: 1,
      alternatives: 1,
    });
  });

  it('chains through the hub and multiplies factors', () => {
    const idx = createRuleIndex(rules);
    const r = idx.resolve(
      fd({ list: 'Flowtally', name: 'lead', context: 'air/(UNSPECIFIED)' }),
      'openLCA',
    );
    expect(r).toMatchObject({
      uuid: 'o-pb',
      via: 'hub',
      factor: 0.001,
      sourceUnit: 'g',
      status: 'accepted',
    });
    expect(r!.rules.map((x) => x.id)).toEqual([3, 1]);
  });

  it('applies proposed rules only when asked, and never rejected ones; ~ rules only forwards', () => {
    const src = fd({ list: 'Flowtally', name: 'Zinc', context: 'Air/(unspecified)' });
    expect(createRuleIndex(rules).resolve(src, 'FEDEFL')).toBeUndefined();
    expect(createRuleIndex(rules, { includeProposed: true }).resolve(src, 'FEDEFL')?.status).toBe(
      'proposed',
    );
    expect(
      createRuleIndex(rules, { includeProposed: true }).resolve(
        fd({ list: 'Flowtally', name: 'Tin', context: 'Air/(unspecified)' }),
        'FEDEFL',
      ),
    ).toBeUndefined();
    expect(
      createRuleIndex(rules).resolve(fd({ list: 'ecoinvent', name: 'Lead' }), 'openLCA'),
    ).toMatchObject({ uuid: 'o-pb' });
    expect(
      createRuleIndex(rules).resolve(
        fd({ list: 'openLCA', name: 'Lead', uuid: 'o-pb' }),
        'ecoinvent',
      ),
    ).toBeUndefined();
  });
});

// A USLCI-like process in FEDEFL flows, a method in the app's own flows, and rules between them.
const air = (substance: string, amount: number, u: string, uuid?: string): ElementaryExchange => ({
  section: 'emissionsToAir',
  substance,
  subCompartment: '(unspecified)',
  amount,
  unit: u,
  ...(uuid !== undefined && { flow: { uuid, context: 'Elementary flows/emission/air' } }),
});
const proc: Process = {
  kind: 'unit',
  categoryType: 'Material',
  identifier: 'p1',
  name: 'Widget production',
  infrastructure: false,
  metadata: {},
  externalDocuments: [],
  literatureReferences: [],
  products: [
    {
      name: 'Widget',
      amount: 1,
      unit: 'kg',
      allocation: 100,
      wasteType: 'not defined',
      category: '',
    },
  ],
  technosphere: [],
  elementary: [
    air('Carbon dioxide', 2, 'kg', 'f-co2'),
    air('Methane', 100, 'g', 'f-ch4'),
    air('Dinitrogen monoxide', 1, 'kg', 'f-n2o'),
    air('Mystery gas', 5, 'kg', 'f-x'),
    air('Methane', 50, 'g', 'f-ch4'),
  ],
  wasteFractions: [],
  parameters: [],
};
const model: LcaModel = {
  units,
  libraries: [{ name: 'USLCI', processes: [proc], stages: [], parameters: [] }],
};
const cf = (substance: string, value: number) => ({
  compartment: 'air' as const,
  subCompartment: '(unspecified)',
  substance,
  value,
  unit: 'kg',
});
const method: Method = {
  name: 'GWP',
  useDamage: false,
  useNormalization: false,
  useWeighting: false,
  useAddition: false,
  impactCategories: [
    {
      name: 'GW',
      unit: 'kg CO2 eq',
      factors: [
        cf('Carbon dioxide, fossil', 1),
        cf('Methane, fossil', 30),
        cf('Dinitrogen monoxide', 265),
      ],
    },
  ],
  damageCategories: [],
  nwSets: [],
};
const fedeflToNative = [
  rule({
    sourceListName: 'FEDEFL',
    sourceFlowName: 'Carbon dioxide',
    sourceFlowUuid: 'f-co2',
    sourceFlowContext: 'Elementary flows/emission/air',
    targetListName: 'Flowtally',
    targetFlowName: 'Carbon dioxide, fossil',
    targetFlowContext: 'Air/(unspecified)',
  }),
  rule({
    sourceListName: 'FEDEFL',
    sourceFlowName: 'Methane',
    sourceFlowUuid: 'f-ch4',
    sourceUnit: 'kg',
    targetListName: 'Flowtally',
    targetFlowName: 'Methane, fossil',
    targetFlowContext: 'Air/(unspecified)',
    targetUnit: 'kg',
    status: 'proposed',
  }),
];
const setup: CalculationSetup = {
  name: 'S',
  calculation: 'analyze',
  method: { method: 'GWP' },
  products: [{ amount: 1, unit: 'kg', product: 'Widget', project: 'USLCI' }],
  perSubCompartment: false,
  excludeInfrastructure: false,
  excludeLongTerm: false,
  chartOptions: {},
};

describe('mapping at calculation', () => {
  const gw = (m: LcaModel) => calculate(m, setup, method).columns[0]!.impacts!.characterization[0]!;

  it('translates exchanges through rules, converting units, and leaves the engine unchanged', () => {
    const session = createMappingSession(method, {
      rules: createRuleIndex(fedeflToNative, { includeProposed: true }),
      units,
    });
    expect(session.methodLists).toEqual([{ list: 'Flowtally', cfs: 3 }]);
    // Without mapping only N2O (same name) is characterised.
    expect(gw(model)).toBeCloseTo(265, 9);
    const accepted = applyMapping(model, session);
    expect(gw(accepted.model)).toBeCloseTo(265 + 2, 9);
    expect(accepted.counts).toEqual({
      direct: 1,
      uuid: 0,
      accepted: 1,
      proposed: 2,
      'no-cf': 0,
      unmapped: 1,
    });
    // Methane 150 g = 0.15 kg × 30 once proposed rules are applied too.
    expect(gw(applyMapping(model, session, { includeProposed: true }).model)).toBeCloseTo(
      267 + 4.5,
      9,
    );
    // The original model is untouched.
    expect(proc.elementary[0]!.substance).toBe('Carbon dioxide');
  });

  it('reports coverage by flow and by exchange, with the uncovered flows', () => {
    const session = createMappingSession(method, {
      rules: createRuleIndex(fedeflToNative, { includeProposed: true }),
      units,
    });
    const r = coverageReport(model, session);
    expect(r.total).toEqual({ flows: 4, exchanges: 5 });
    expect(r.byOutcome.proposed).toEqual({ flows: 1, exchanges: 2 });
    expect(r.covered.flows).toBeCloseTo(2 / 4, 12);
    expect(r.coveredWithProposed.exchanges).toBeCloseTo(4 / 5, 12);
    expect(r.uncovered).toEqual([
      {
        list: 'FEDEFL',
        name: 'Mystery gas',
        uuid: 'f-x',
        context: 'Elementary flows/emission/air',
        unit: 'kg',
        descriptor: {
          list: 'FEDEFL',
          name: 'Mystery gas',
          uuid: 'f-x',
          context: 'Elementary flows/emission/air',
          compartment: 'air',
          subCompartment: '(unspecified)',
          unit: 'kg',
        },
        outcome: 'unmapped',
        occurrences: 1,
      },
    ]);
    expect(r.sourceLists).toEqual([{ list: 'FEDEFL', flows: 4 }]);
  });

  it('uses a method CF with the same UUID under another name', () => {
    const byUuid: Method = {
      ...method,
      impactCategories: [
        {
          name: 'GW',
          unit: 'kg CO2 eq',
          factors: [
            { ...cf('CO2', 1), flow: { uuid: 'f-co2', context: 'Elementary flows/emission/air' } },
          ],
        },
      ],
    };
    const session = createMappingSession(byUuid, { rules: createRuleIndex([]), units });
    expect(session.resolve(proc.elementary[0]!).outcome).toBe('uuid');
    const mapped = applyMapping(model, session).model;
    expect(calculate(mapped, setup, byUuid).columns[0]!.impacts!.characterization[0]).toBeCloseTo(
      2,
      12,
    );
  });
});

describe('FEDEFL mapping files', () => {
  const csv = [
    FEDEFL_MAPPING_COLUMNS.join(','),
    'openLCA,"Lead, ion",o-1,Elementary flows/Emission to air/unspecified,kg,=,1,Lead,f-pb,emission/air,kg,EPA,EPA,2020-01-01',
    'openLCA,Zinc,o-2,Elementary flows/Emission to air/unspecified,kg,~,0.5,Zinc,f-zn,emission/air,kg,EPA,,',
    'openLCA,Broken,o-3,x,kg,=,abc,Tin,f-sn,emission/air,kg,,,',
  ].join('\r\n');

  it('reads rows by header, exact or verified FEDEFL rows as accepted, and skips bad factors', () => {
    const { rules, skipped } = parseFedeflMapping(csv, { file: 'openLCA.csv' });
    expect(rules).toHaveLength(2);
    expect(rules[0]).toMatchObject({
      sourceFlowName: 'Lead, ion',
      targetListName: 'FEDEFL',
      status: 'accepted',
      origin: 'fedefl:openLCA.csv',
      verifier: 'EPA',
    });
    // An unverified proxy (~) row stays a proposal even in a FEDEFL file.
    expect(rules[1]).toMatchObject({
      matchCondition: '~',
      conversionFactor: 0.5,
      status: 'proposed',
    });
    expect(skipped).toEqual([{ line: 4, reason: 'bad conversion factor "abc"' }]);
    // A user's CSV: only rows with a Verifier are accepted.
    const user = parseFedeflMapping(csv, { file: 'mine.csv', origin: 'csv' }).rules;
    expect(user.map((r) => [r.status, r.origin])).toEqual([
      ['accepted', 'csv:mine.csv'],
      ['proposed', 'csv:mine.csv'],
    ]);
  });

  it('writes exactly the 14 columns and reads back the same rows', () => {
    const { rules } = parseFedeflMapping(csv, { file: 'a.csv' });
    const out = toFedeflCsv(rules);
    expect(out.split('\r\n')[0]).toBe(FEDEFL_MAPPING_COLUMNS.join(','));
    const again = parseFedeflMapping(out, { file: 'a.csv' }).rules;
    expect(again).toEqual(rules);
  });
});

describe('mapping: regressions', () => {
  const table = createUnitTable([
    unit('kg', 1, 'kg', 'Mass'),
    unit('g', 0.001, 'kg', 'Mass'),
    unit('m3', 1, 'm3', 'Volume'),
    unit('m2a', 1, 'm2a', 'Land use'),
    unit('cm2a', 1e-4, 'm2a', 'Land use'),
  ]);
  const land: Method = {
    ...method,
    impactCategories: [
      {
        name: 'Land',
        unit: 'm2a crop eq',
        factors: [
          {
            compartment: 'raw',
            subCompartment: '(unspecified)',
            substance: 'Occupation, arable',
            value: 2,
            unit: 'm2a',
          },
          {
            compartment: 'water',
            subCompartment: '(unspecified)',
            substance: 'Water',
            value: 1,
            unit: 'm3',
          },
        ],
      },
    ],
  };
  const ex = (p: Partial<ElementaryExchange>): ElementaryExchange => ({
    section: 'resources',
    substance: 'Occupation, annual crop',
    subCompartment: '(unspecified)',
    amount: 300,
    unit: 'cm2a',
    flow: { uuid: 'f-occ', context: 'Elementary flows/resource/ground' },
    ...p,
  });
  // A FEDEFL file writes land occupation in m2*a, which the table only knows as an alias of m2a.
  const occRule = rule({
    sourceListName: 'FEDEFL',
    sourceFlowName: 'Occupation, annual crop',
    sourceFlowUuid: 'f-occ',
    sourceUnit: 'm2*a',
    targetListName: 'Flowtally',
    targetFlowName: 'Occupation, arable',
    targetFlowContext: 'Raw/(unspecified)',
    targetUnit: 'm2*a',
  });

  it('converts through reference-unit aliases and writes the target in a known unit', () => {
    const session = createMappingSession(land, { rules: createRuleIndex([occRule]), units: table });
    const r = session.resolve(ex({}));
    expect(r.outcome).toBe('accepted');
    // 300 cm2a = 0.03 m2*a = 0.03 m2a.
    expect(r.target?.unit).toBe('m2a');
    expect(r.factor).toBeCloseTo(1e-4, 15);
  });

  it('scales normal and range uncertainty with the factor; lognormal stays relative', () => {
    const session = createMappingSession(land, { rules: createRuleIndex([occRule]), units: table });
    const one = (u: ElementaryExchange['uncertainty']) => {
      const m: LcaModel = {
        units: table,
        libraries: [
          {
            name: 'L',
            stages: [],
            parameters: [],
            processes: [{ ...proc, elementary: [ex({ uncertainty: u })] }],
          },
        ],
      };
      return applyMapping(m, session).model.libraries[0]!.processes[0]!.elementary[0]!;
    };
    expect(one({ distribution: 'uniform', min: 100, max: 500 }).uncertainty).toEqual({
      distribution: 'uniform',
      min: 0.01,
      max: 0.05,
    });
    expect(one({ distribution: 'normal', sd2: 60 }).uncertainty?.sd2).toBeCloseTo(0.006, 15);
    expect(one({ distribution: 'lognormal', sd2: 1.5 }).uncertainty).toEqual({
      distribution: 'lognormal',
      sd2: 1.5,
    });
  });

  it('does not call a flow characterised when the CF unit does not convert', () => {
    const session = createMappingSession(land, { rules: createRuleIndex([]), units: table });
    const water = (u: string) =>
      session.resolve(
        ex({ section: 'emissionsToWater', substance: 'Water', unit: u, flow: undefined }),
      ).outcome;
    expect(water('m3')).toBe('direct');
    // The engine drops a kg flow against an m3 CF, so mapping must not count it as covered.
    expect(water('kg')).toBe('unmapped');
  });
});
