import { describe, expect, it } from 'vitest';
import { createRuleIndex, type FlowDescriptor, type MappingRule } from './index';

const rule = (p: Partial<MappingRule>): MappingRule => ({
  sourceListName: 'Flowtally',
  sourceFlowName: 'Lead',
  sourceFlowContext: 'Air/(unspecified)',
  matchCondition: '=',
  conversionFactor: 1,
  targetFlowName: 'Lead',
  targetFlowContext: 'emission/air',
  targetListName: 'FEDEFL',
  status: 'accepted',
  origin: 'fedefl:Example.csv',
  ...p,
});

const src: FlowDescriptor = {
  list: 'Flowtally',
  name: 'Lead',
  context: 'Air/(unspecified)',
  compartment: 'air',
  subCompartment: '(unspecified)',
  unit: 'kg',
};

describe('rule precedence', () => {
  it('direct lookups: a person-reviewed rule beats an older FEDEFL row', () => {
    const rules = [
      rule({ id: 1, targetFlowName: 'Lead (fedefl)' }),
      rule({ id: 2, targetFlowName: 'Lead (user)', origin: 'user' }),
    ];
    const r = createRuleIndex(rules).resolve(src, 'FEDEFL');
    expect(r).toMatchObject({ name: 'Lead (user)', alternatives: 1 });
  });

  it('a Verifier of user counts as reviewed; the newest reviewed rule wins', () => {
    const rules = [
      rule({ id: 1, targetFlowName: 'A', origin: 'user' }),
      rule({ id: 7, targetFlowName: 'C', verifier: 'user' }),
      rule({ id: 3, targetFlowName: 'B', origin: 'user' }),
      rule({ id: 9, targetFlowName: 'F' }),
    ];
    expect(createRuleIndex(rules).resolve(src, 'FEDEFL')?.name).toBe('C');
  });

  it('without ids the latest timestamp wins', () => {
    const rules = [
      rule({ targetFlowName: 'Old', origin: 'user', lastUpdated: '2020-01-01' }),
      rule({ targetFlowName: 'New', origin: 'user', lastUpdated: '2024-05-05' }),
    ];
    expect(createRuleIndex(rules).resolve(src, 'FEDEFL')?.name).toBe('New');
  });

  it('backwards steps prefer the person-reviewed rule too', () => {
    const rules = [
      rule({ id: 1, sourceListName: 'openLCA', sourceFlowName: 'Pb', sourceFlowContext: 'x' }),
      rule({
        id: 2,
        sourceListName: 'openLCA',
        sourceFlowName: 'Pb2',
        sourceFlowContext: 'x',
        origin: 'user',
      }),
    ];
    const from: FlowDescriptor = {
      list: 'FEDEFL',
      name: 'Lead',
      context: 'emission/air',
      subCompartment: '(unspecified)',
      unit: 'kg',
    };
    expect(createRuleIndex(rules).resolve(from, 'openLCA')?.name).toBe('Pb2');
  });

  it('applies an explicit rule inside one list, as a direct step only', () => {
    const alias = rule({
      id: 1,
      sourceFlowName: 'Marsh gas',
      targetListName: 'Flowtally',
      targetFlowName: 'Methane',
      targetFlowContext: 'Air/(unspecified)',
      origin: 'user',
    });
    const idx = createRuleIndex([alias]);
    expect(idx.resolve({ ...src, name: 'Marsh gas' }, 'Flowtally')).toMatchObject({
      name: 'Methane',
      via: 'direct',
    });
    expect(idx.resolve({ ...src, name: 'Methane' }, 'Flowtally')).toBeUndefined();
  });

  it('keeps the old order without reviewed rules: accepted, confidence, oldest', () => {
    const rules = [
      rule({ id: 5, targetFlowName: 'Low', confidence: 0.5 }),
      rule({ id: 6, targetFlowName: 'High', confidence: 0.9 }),
      rule({ id: 2, targetFlowName: 'High2', confidence: 0.9 }),
      rule({ id: 1, targetFlowName: 'Prop', status: 'proposed', confidence: 1 }),
    ];
    expect(createRuleIndex(rules, { includeProposed: true }).resolve(src, 'FEDEFL')?.name).toBe(
      'High2',
    );
  });
});

describe('rejected pairs', () => {
  // Flowtally "Lead" → FEDEFL "Lead" → ecoinvent "Lead, to air".
  const chain = [
    rule({ id: 1 }),
    rule({
      id: 2,
      sourceListName: 'FEDEFL',
      sourceFlowName: 'Lead',
      sourceFlowContext: 'emission/air',
      targetListName: 'ecoinvent',
      targetFlowName: 'Lead, to air',
      targetFlowContext: 'air/unspecified',
    }),
  ];
  const rejectedDirect = rule({
    id: 3,
    status: 'rejected',
    verifier: 'user',
    targetListName: 'ecoinvent',
    targetFlowName: 'Lead, to air',
    targetFlowContext: 'air/unspecified',
  });

  it('a rejected source → target rule also blocks the chain through the hub', () => {
    expect(createRuleIndex(chain).resolve(src, 'ecoinvent')).toMatchObject({ via: 'hub' });
    const index = createRuleIndex([...chain, rejectedDirect]);
    expect(index.resolve(src, 'ecoinvent')).toBeUndefined();
    expect(
      index.isRejected(src, {
        list: 'ecoinvent',
        name: 'lead, TO air',
        context: 'air/unspecified',
      }),
    ).toBe(true);
    expect(
      index.isRejected(src, { list: 'ecoinvent', name: 'Lead', context: 'air/unspecified' }),
    ).toBe(false);
    // The first hop on its own is still fine.
    expect(index.resolve(src, 'FEDEFL')?.name).toBe('Lead');
  });
});
