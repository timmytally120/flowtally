import { describe, expect, it } from 'vitest';
import {
  createUnitTable,
  type ElementaryExchange,
  type ElementaryFlow,
  type Method,
  type Unit,
} from '../model';
import {
  buildReview,
  createMappingSession,
  createMatcher,
  createRuleIndex,
  decisionsToRules,
  ExchangeCollector,
  methodTargets,
  reviewCounts,
  reviewFlow,
  searchTargets,
  type FlowDescriptor,
  type MappingRule,
  type ReviewEntry,
} from './index';

const unit = (name: string, factor: number, referenceUnit: string): Unit => ({
  name,
  factor,
  referenceUnit,
  quantity: 'Mass',
  metric: false,
  calculate: false,
  edit: false,
});
const units = createUnitTable([unit('kg', 1, 'kg'), unit('g', 0.001, 'kg')]);

const ex = (
  substance: string,
  u = 'kg',
  flow?: { uuid: string; context: string },
  sub = '(unspecified)',
): ElementaryExchange => ({
  section: 'emissionsToAir',
  substance,
  subCompartment: sub,
  amount: 1,
  unit: u,
  ...(flow && { flow }),
});
const cf = (
  substance: string,
  extra: Partial<Method['impactCategories'][0]['factors'][0]> = {},
) => ({
  compartment: 'air' as const,
  subCompartment: '(unspecified)',
  substance,
  value: 1,
  unit: 'kg',
  ...extra,
});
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
        cf('Carbon dioxide, fossil', { cas: '000124-38-9' }),
        cf('Methane, fossil'),
        cf('Lead'),
        cf('Lead'),
        cf('Zinc compounds'),
        cf('Benzene', { flow: { uuid: 'u-benz', context: 'Air/(unspecified)' } }),
      ],
    },
  ],
  damageCategories: [],
  nwSets: [],
};

const rule = (p: Partial<MappingRule>): MappingRule => ({
  sourceListName: 'FEDEFL',
  sourceFlowName: 'x',
  sourceFlowContext: 'Elementary flows/emission/air',
  matchCondition: '=',
  conversionFactor: 1,
  targetFlowName: 'y',
  targetFlowContext: 'Air/(unspecified)',
  targetListName: 'Flowtally',
  status: 'accepted',
  origin: 'fedefl:Example.csv',
  ...p,
});
const fedefl = (name: string, uuid: string): { uuid: string; context: string } => ({
  uuid,
  context: 'Elementary flows/emission/air',
});

const flowsMap = new Map<string, ElementaryFlow>([
  [
    'u-benz',
    {
      uuid: 'u-benz',
      name: 'Benzene (cf)',
      compartment: 'air',
      subCompartment: '(unspecified)',
      context: 'Air/(unspecified)',
      list: 'Flowtally',
      unit: 'kg',
      synonyms: [],
    },
  ],
]);

function setup(rules: MappingRule[], opts: { flows?: boolean } = {}) {
  const flows = opts.flows ? flowsMap : undefined;
  const session = createMappingSession(method, {
    rules: createRuleIndex(rules, { includeProposed: true }),
    units,
    ...(flows && { flows }),
  });
  const matcher = createMatcher(methodTargets(method, flows), units);
  return { session, matcher, flows };
}

function review(exchanges: ElementaryExchange[], rules: MappingRule[], flows = false) {
  const { session, matcher, flows: f } = setup(rules, { flows });
  const col = new ExchangeCollector(f);
  for (const e of exchanges) col.add(e);
  return { col, entries: buildReview(col.entries(), session, matcher, f), session, matcher };
}

describe('ExchangeCollector', () => {
  it('keeps distinct flows by descriptor, sub-compartment and unit; most used first', () => {
    const c = new ExchangeCollector();
    c.add(ex('Zinc'));
    c.add(ex('Methane'));
    c.add(ex('Methane'));
    c.add(ex('methane')); // same key: case-insensitive
    c.add(ex('Methane', 'g'));
    c.add(ex('Methane', 'kg', undefined, 'low. pop.'));
    expect(c.exchanges).toBe(6);
    expect(c.size).toBe(4);
    const e = c.entries();
    expect(e[0]).toMatchObject({ uses: 3 });
    expect(e[0]!.exchange.substance).toBe('Methane');
    expect(e.slice(1).map((x) => x.uses)).toEqual([1, 1, 1]);
  });
});

describe('methodTargets and searchTargets', () => {
  it('lists global CFs once per flow and unit', () => {
    const t = methodTargets(method);
    expect(t.map((d) => d.name)).toEqual([
      'Carbon dioxide, fossil',
      'Methane, fossil',
      'Lead',
      'Zinc compounds',
      'Benzene',
    ]);
    const regional = {
      ...method,
      impactCategories: [
        {
          ...method.impactCategories[0]!,
          factors: [cf('Lead'), cf('Radon', { location: 'DE' })],
        },
      ],
    };
    expect(methodTargets(regional).map((d) => d.name)).toEqual(['Lead']);
  });

  const t: FlowDescriptor[] = [
    'Lead compounds',
    'Lead',
    'Dissolved lead',
    'Carbon dioxide, fossil',
    'Benzene',
    'Lead',
  ].map((name, i) => ({
    list: 'Flowtally',
    name,
    context: `Air/c${name === 'Lead' ? '' : i}`,
    compartment: 'air' as const,
    subCompartment: '(unspecified)',
    unit: 'kg',
    ...(name === 'Carbon dioxide, fossil' && { cas: '124-38-9' }),
    ...(name === 'Benzene' && { synonyms: ['Benzol'] }),
  }));

  it('ranks exact name, CAS, prefix, substring, synonym', () => {
    expect(searchTargets(t, 'lead').map((d) => d.name)).toEqual([
      'Lead',
      'Lead compounds',
      'Dissolved lead',
    ]);
    expect(searchTargets(t, '000124-38-9').map((d) => d.name)).toEqual(['Carbon dioxide, fossil']);
    expect(searchTargets(t, 'benzol').map((d) => d.name)).toEqual(['Benzene']);
    expect(searchTargets(t, 'nothing')).toEqual([]);
  });

  it('finds a flow by all the words of the query, in any order and punctuation', () => {
    expect(searchTargets(t, 'carbon dioxide fossil').map((d) => d.name)).toEqual([
      'Carbon dioxide, fossil',
    ]);
    expect(searchTargets(t, 'fossil carbon').map((d) => d.name)).toEqual([
      'Carbon dioxide, fossil',
    ]);
    expect(searchTargets(t, 'carbon methane')).toEqual([]);
  });

  it('returns the first by name for empty text, deduped and limited', () => {
    const all = searchTargets(t, '', 3);
    expect(all.map((d) => d.name)).toEqual(['Benzene', 'Carbon dioxide, fossil', 'Dissolved lead']);
    expect(searchTargets(t, '', 50).filter((d) => d.name === 'Lead')).toHaveLength(1);
  });
});

describe('buildReview', () => {
  const rules = [
    rule({
      sourceFlowName: 'Carbon dioxide',
      sourceFlowUuid: 'f-co2',
      targetFlowName: 'Carbon dioxide, fossil',
    }),
    rule({
      sourceFlowName: 'Methane',
      sourceFlowUuid: 'f-ch4',
      targetFlowName: 'Methane, fossil',
      status: 'proposed',
      origin: 'auto:name',
      confidence: 0.9,
      rationale: 'same name',
    }),
    rule({
      sourceFlowName: 'Strontium',
      sourceFlowUuid: 'f-sr',
      targetFlowName: 'Strontium',
    }),
  ];
  const exchanges = [
    ex('Lead'), // direct
    ex('Benzene (other)', 'kg', { uuid: 'u-benz', context: 'Air/(unspecified)' }), // uuid
    ex('Carbon dioxide', 'kg', fedefl('Carbon dioxide', 'f-co2')), // accepted
    ex('Methane', 'kg', fedefl('Methane', 'f-ch4')), // proposed
    ex('Strontium', 'kg', fedefl('Strontium', 'f-sr')), // no-cf
    ex('Zinc compounds ', 'kg'), // direct
    ex('Zinc', 'kg'), // unmapped, no proposal (name differs)
    ex('Carbon Dioxide, Fossil.', 'g', undefined), // unmapped -> auto name (loose)
  ];

  it('classifies each outcome', () => {
    const { entries } = review(exchanges, rules, true);
    const by = (name: string) => entries.find((e) => e.row.source.name === name)!.row;
    expect(by('Lead')).toMatchObject({ outcome: 'direct', group: 'matched', via: 'same' });
    expect(by('Lead').target).toBeUndefined();
    expect(by('Benzene (other)')).toMatchObject({
      outcome: 'uuid',
      group: 'matched',
      via: 'uuid',
      target: { name: 'Benzene (cf)', uuid: 'u-benz', list: 'Flowtally' },
    });
    expect(by('Carbon dioxide')).toMatchObject({
      outcome: 'accepted',
      group: 'matched',
      via: 'rule',
      factor: 1,
      ruleOrigin: 'fedefl:Example.csv',
      target: { list: 'Flowtally', name: 'Carbon dioxide, fossil', unit: 'kg' },
    });
    expect(by('Methane')).toMatchObject({
      outcome: 'proposed',
      group: 'suggested',
      proposal: {
        origin: 'auto:name',
        confidence: 0.9,
        rationale: 'same name',
        target: { name: 'Methane, fossil' },
      },
    });
    expect(by('Strontium')).toMatchObject({
      outcome: 'no-cf',
      group: 'unmatched',
      ruleOrigin: 'fedefl:Example.csv',
    });
    expect(by('Zinc')).toMatchObject({ outcome: 'unmapped', group: 'unmatched' });
    const fuzzy = by('Carbon Dioxide, Fossil.');
    expect(fuzzy).toMatchObject({ outcome: 'unmapped', group: 'suggested', uses: 1 });
    expect(fuzzy.proposal).toMatchObject({
      origin: 'auto:name',
      factor: 0.001,
      target: { name: 'Carbon dioxide, fossil' },
    });
    expect(reviewCounts(entries)).toEqual({ matched: 4, suggested: 2, unmatched: 2 });
    expect(entries.map((e) => e.row.key)).toEqual(
      entries.map(
        (e) =>
          `${e.source.list}	${e.source.uuid ?? ''}	${e.source.name.trim().toLowerCase()}	${e.source.context.trim().toLowerCase()}	(unspecified)	${e.source.unit}`,
      ),
    );
  });

  it('builds the uuid target from the CF when the flow is not in the map', () => {
    const { entries } = review(exchanges, rules, false);
    const r = entries.find((e) => e.row.source.name === 'Benzene (other)')!.row;
    expect(r.target).toMatchObject({
      name: 'Benzene',
      list: 'Flowtally',
      context: 'Air/(unspecified)',
    });
  });
});

describe('decisionsToRules', () => {
  const rules: MappingRule[] = [
    rule({
      sourceFlowName: 'Methane',
      sourceFlowUuid: 'f-ch4',
      targetFlowName: 'Methane, fossil',
      sourceUnit: 'kg',
      targetUnit: 'kg',
      status: 'proposed',
      origin: 'auto:name',
      confidence: 0.9,
      rationale: 'same name',
    }),
  ];
  const methane = ex('Methane', 'g', fedefl('Methane', 'f-ch4'));
  const fuzzy = ex('methane fossil', 'g');
  const lead = ex('Lead (old)', 'g', fedefl('Lead (old)', 'f-pb'));
  const map = (entries: ReviewEntry[]) => new Map(entries.map((e) => [e.row.key, e]));

  it('accepts a proposal keeping its origin, edits become user rules', () => {
    const { entries } = review([methane, fuzzy, lead], rules);
    const m = map(entries);
    const key = (n: string) => entries.find((e) => e.row.source.name === n)!.row.key;
    const out = decisionsToRules(
      m,
      [
        { key: key('Methane'), action: 'accept' },
        { key: key('methane fossil'), action: 'accept' },
        {
          key: key('Lead (old)'),
          action: 'accept',
          target: { list: 'Flowtally', name: 'Lead', context: 'Air/(unspecified)', unit: 'kg' },
        },
      ],
      units,
      '2026-01-02',
    );
    expect(out).toHaveLength(3);
    const methaneRule = out.find((r) => r.sourceFlowName === 'Methane')!;
    expect(methaneRule).toMatchObject({
      status: 'accepted',
      origin: 'auto:name',
      verifier: 'user',
      mapper: 'flowtally matcher',
      matchCondition: '=',
      lastUpdated: '2026-01-02',
      targetListName: 'Flowtally',
      confidence: 0.9,
      sourceUnit: 'g',
      targetUnit: 'kg',
    });
    expect(methaneRule.conversionFactor).toBeCloseTo(0.001);
    const leadRule = out.find((r) => r.sourceFlowName === 'Lead (old)')!;
    expect(leadRule).toMatchObject({
      origin: 'user',
      mapper: 'user',
      sourceFlowUuid: 'f-pb',
      targetFlowName: 'Lead',
      conversionFactor: 0.001,
    });
  });

  it("a factor edit makes the rule the user's; the last decision per key wins; rejects keep the proposal", () => {
    const { entries } = review([methane], rules);
    const k = entries[0]!.row.key;
    const out = decisionsToRules(
      map(entries),
      [
        { key: k, action: 'reject' },
        { key: k, action: 'accept', factor: 2 },
      ],
      units,
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ origin: 'user', conversionFactor: 2, status: 'accepted' });
    const rej = decisionsToRules(map(entries), [{ key: k, action: 'reject' }], units);
    expect(rej[0]).toMatchObject({
      status: 'rejected',
      verifier: 'user',
      origin: 'auto:name',
      targetFlowName: 'Methane, fossil',
    });
  });

  it('throws on unknown keys, missing proposals and units that do not convert', () => {
    const { entries } = review([ex('Zinc')], rules);
    const k = entries[0]!.row.key;
    expect(() =>
      decisionsToRules(map(entries), [{ key: 'nope', action: 'accept' }], units),
    ).toThrow(/Unknown/);
    expect(() => decisionsToRules(map(entries), [{ key: k, action: 'reject' }], units)).toThrow(
      /no proposal/,
    );
    expect(() => decisionsToRules(map(entries), [{ key: k, action: 'accept' }], units)).toThrow(
      /needs a target/,
    );
    const bad = { list: 'Flowtally', name: 'Lead', context: 'Air/(unspecified)', unit: 'm3' };
    expect(() =>
      decisionsToRules(map(entries), [{ key: k, action: 'accept', target: bad }], units),
    ).toThrow(/do not convert/);
    expect(
      decisionsToRules(map(entries), [{ key: k, action: 'accept', target: bad, factor: 3 }], units),
    ).toHaveLength(1);
  });

  it('round trip: an accepted decision makes the flow accepted with origin user', () => {
    const lost = ex('Marsh gas', 'g');
    const { entries } = review([lost], []);
    expect(entries[0]!.row.group).toBe('unmatched');
    const target = reviewFlow({
      list: 'Flowtally',
      name: 'Methane, fossil',
      context: 'Air/(unspecified)',
      subCompartment: '(unspecified)',
      unit: 'kg',
    });
    const made = decisionsToRules(
      map(entries),
      [{ key: entries[0]!.row.key, action: 'accept', target }],
      units,
    );
    const again = review([lost], made);
    expect(again.entries[0]!.row).toMatchObject({
      outcome: 'accepted',
      group: 'matched',
      via: 'rule',
      ruleOrigin: 'user',
      factor: 0.001,
      target: { name: 'Methane, fossil' },
    });
  });
});
