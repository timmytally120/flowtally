import { describe, expect, it } from 'vitest';
import type { AiProposalInput } from '../ai/types';
import { createUnitTable, type Unit } from '../model';
import {
  attachAiProposals,
  checkAiProposals,
  decisionsToRules,
  type AiAttached,
  type FlowDescriptor,
  type ReviewEntry,
  type ReviewFlow,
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
const units = createUnitTable([unit('kg', 1, 'kg'), unit('g', 0.001, 'kg'), unit('MJ', 1, 'MJ')]);

const d = (
  name: string,
  context: string,
  u = 'kg',
  extra: Partial<FlowDescriptor> = {},
): FlowDescriptor => ({ list: 'Flowtally', name, context, subCompartment: '', unit: u, ...extra });

const co2 = d('Carbon dioxide', 'Air/(unspecified)');
const ch4 = d('Methane', 'Air/(unspecified)', 'kg', { uuid: 'u-ch4' });
const heat = d('Heat', 'Air/(unspecified)', 'MJ');
const targets = [co2, ch4, heat, d('Lead', 'Water/ocean', 'g')];
const sources = new Map<string, FlowDescriptor>([
  ['a', d('CO2 (fossil)', 'Air/low', 'g')],
  ['b', d('Weird', 'Air/low', 'p')],
]);

const input = (over: Partial<AiProposalInput> & Pick<AiProposalInput, 'target'>) => ({
  sourceKey: 'a',
  condition: '=' as const,
  confidence: 0.8,
  rationale: 'same substance',
  ...over,
});

const check = (
  i: AiProposalInput,
  isRejected?: (s: FlowDescriptor, t: FlowDescriptor) => boolean,
) => checkAiProposals([i], { sources, targets, units, ...(isRejected && { isRejected }) })[0]!;

describe('checkAiProposals', () => {
  it('accepts a target by name, context and unit (case and spacing ignored) and converts units', () => {
    const r = check(
      input({ target: { name: ' carbon DIOXIDE ', context: 'air/(UNSPECIFIED)', unit: 'kg' } }),
    );
    expect(r.ok).toBe(true);
    expect(r.proposal).toMatchObject({
      sourceKey: 'a',
      factor: 0.001,
      condition: '=',
      confidence: 0.8,
      rationale: 'same substance',
      source: { name: 'CO2 (fossil)', unit: 'g' },
      target: { list: 'Flowtally', name: 'Carbon dioxide', unit: 'kg' },
    });
  });

  it('finds a target by uuid and honours the list filter', () => {
    const byUuid = check(
      input({ target: { name: 'whatever', context: 'x', unit: 'kg', uuid: 'U-CH4' } }),
    );
    expect(byUuid.proposal?.target.name).toBe('Methane');
    const wrongList = check(
      input({
        target: { list: 'FEDEFL', name: 'Methane', context: 'Air/(unspecified)', unit: 'kg' },
      }),
    );
    expect(wrongList.ok).toBe(false);
    const badUuid = check(input({ target: { name: 'm', context: 'x', unit: 'kg', uuid: 'nope' } }));
    expect(badUuid.errors[0]).toMatch(/not a flow of the method/);
  });

  it('refuses an unknown source key and tells the model what to do', () => {
    const r = check(
      input({
        sourceKey: 'zz',
        target: { name: 'Carbon dioxide', context: 'Air/(unspecified)', unit: 'kg' },
      }),
    );
    expect(r).toMatchObject({ ok: false, sourceKey: 'zz' });
    expect(r.errors[0]).toMatch(/Unknown source_key zz; use a key from the task/);
  });

  it('refuses an unknown target and names the units that exist', () => {
    const none = check(input({ target: { name: 'Nope', context: 'Air/x', unit: 'kg' } }));
    expect(none.errors[0]).toMatch(/search_substances/);
    const unitOff = check(input({ target: { name: 'Lead', context: 'Water/ocean', unit: 'kg' } }));
    expect(unitOff.ok).toBe(false);
    expect(unitOff.errors[0]).toMatch(/unit g, not kg/);
  });

  it('refuses a pair the user rejected', () => {
    const r = check(
      input({ target: { name: 'Carbon dioxide', context: 'Air/(unspecified)', unit: 'kg' } }),
      (s, t) => s.name === 'CO2 (fossil)' && t.name === 'Carbon dioxide',
    );
    expect(r.errors[0]).toMatch(/rejected this pair before/);
  });

  it('checks factors: given must be positive and finite; otherwise units must convert', () => {
    const t = { name: 'Heat', context: 'Air/(unspecified)', unit: 'MJ' };
    const noConversion = check(input({ sourceKey: 'b', target: t }));
    expect(noConversion.errors[0]).toMatch(/units p and MJ don't convert; give factor/);
    expect(check(input({ sourceKey: 'b', target: t, factor: 2.5 })).proposal?.factor).toBe(2.5);
    for (const factor of [0, -1, Number.NaN, Infinity, 1e13]) {
      expect(check(input({ sourceKey: 'b', target: t, factor })).ok).toBe(false);
    }
  });

  it('lets convertible units decide the factor: a contradicting factor is refused', () => {
    const t = { name: 'Carbon dioxide', context: 'Air/(unspecified)', unit: 'kg' };
    const wrong = check(input({ target: t, factor: 1000 }));
    expect(wrong.ok).toBe(false);
    expect(wrong.errors[0]).toMatch(/convert with factor 0.001; send factor null/);
    expect(check(input({ target: t, factor: 0.001 })).proposal?.factor).toBe(0.001);
  });

  it('returns one result per input, in order', () => {
    const out = checkAiProposals(
      [
        input({ target: { name: 'Nope', context: 'x', unit: 'kg' } }),
        input({ target: { name: 'Carbon dioxide', context: 'Air/(unspecified)', unit: 'kg' } }),
      ],
      { sources, targets, units },
    );
    expect(out.map((o) => o.ok)).toEqual([false, true]);
  });
});

const flow = (name: string, u = 'kg'): ReviewFlow => ({
  list: 'Flowtally',
  name,
  context: 'Air/(unspecified)',
  unit: u,
});
const entry = (key: string, group: 'matched' | 'suggested' | 'unmatched'): ReviewEntry => ({
  source: d(`src-${key}`, 'Air/(unspecified)'),
  row: {
    key,
    source: flow(`src-${key}`),
    uses: 1,
    outcome: group === 'matched' ? 'direct' : 'unmapped',
    group,
    ...(group === 'suggested' && {
      proposal: { target: flow('auto'), factor: 1, origin: 'auto:name' },
    }),
  },
});
const attached: AiAttached = {
  id: 'p1',
  target: flow('Carbon dioxide'),
  factor: 0.5,
  condition: '~',
  confidence: 0.7,
  rationale: 'close enough',
  model: 'claude-test',
};

describe('attachAiProposals', () => {
  it('turns unmatched and suggested rows into ai-suggested rows, leaving matched rows alone', () => {
    const entries = [entry('u', 'unmatched'), entry('s', 'suggested'), entry('m', 'matched')];
    const out = attachAiProposals(
      entries,
      new Map([
        ['u', attached],
        ['s', { ...attached, id: 'p2' }],
        ['m', { ...attached, id: 'p3' }],
        ['other', attached],
      ]),
    );
    expect(out[0]!.row).toMatchObject({
      group: 'suggested',
      proposal: {
        origin: 'ai',
        factor: 0.5,
        condition: '~',
        model: 'claude-test',
        proposalId: 'p1',
        confidence: 0.7,
        rationale: 'close enough',
      },
    });
    expect(out[1]!.row.proposal).toMatchObject({ origin: 'ai', proposalId: 'p2' });
    expect(out[2]).toBe(entries[2]);
    expect(entries[0]!.row.group).toBe('unmatched');
  });
});

describe('decisionsToRules with assistant proposals', () => {
  const entries = new Map(
    attachAiProposals([entry('u', 'unmatched')], new Map([['u', attached]])).map((e) => [
      e.row.key,
      e,
    ]),
  );

  it('keeps condition, model, confidence and origin when the proposal is taken unchanged', () => {
    const [rule] = decisionsToRules(entries, [{ key: 'u', action: 'accept' }], units);
    expect(rule).toMatchObject({
      origin: 'ai',
      matchCondition: '~',
      model: 'claude-test',
      confidence: 0.7,
      rationale: 'close enough',
      mapper: 'flowtally assistant',
      verifier: 'user',
      status: 'accepted',
      conversionFactor: 0.5,
    });
  });

  it('treats a changed target as the user’s own rule: condition = and no model', () => {
    const [rule] = decisionsToRules(
      entries,
      [{ key: 'u', action: 'accept', target: flow('Methane') }],
      units,
    );
    expect(rule).toMatchObject({ origin: 'user', matchCondition: '=' });
    expect(rule!.model).toBeUndefined();
  });

  it('saves a rejected proposal as a rejected rule with its model', () => {
    const [rule] = decisionsToRules(entries, [{ key: 'u', action: 'reject' }], units);
    expect(rule).toMatchObject({ status: 'rejected', origin: 'ai', model: 'claude-test' });
  });
});
