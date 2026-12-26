import { describe, expect, it } from 'vitest';
import {
  parseGetMethodCoverage,
  parseGetProcess,
  parseProposeMapping,
  parseSearchProcesses,
  parseSearchSubstances,
  parseToolInput,
} from './validate';

const good = {
  source_key: ' k ',
  target: { list: 'm', name: 'CO2', context: 'air', unit: 'kg', uuid: null },
  factor: null,
  condition: '=',
  confidence: 0.5,
  rationale: ' same substance ',
};

const one = (over: Record<string, unknown>): unknown => ({ proposals: [{ ...good, ...over }] });

describe('validators', () => {
  it('trims and caps queries', () => {
    expect(parseSearchProcesses({ query: '  steel ' })).toEqual({
      ok: true,
      value: { query: 'steel' },
    });
    const long = parseSearchProcesses({ query: 'a'.repeat(300) });
    expect(long.ok && long.value.query.length).toBe(200);
    expect(parseSearchProcesses({ query: '   ' }).ok).toBe(false);
    expect(parseSearchProcesses({ query: 4 }).ok).toBe(false);
    expect(parseSearchProcesses(null).ok).toBe(false);
  });

  it('checks the within enum', () => {
    expect(parseSearchSubstances({ query: 'x', within: 'method' }).ok).toBe(true);
    expect(parseSearchSubstances({ query: 'x', within: 'some' }).ok).toBe(false);
    expect(parseSearchSubstances({ query: 'x' }).ok).toBe(false);
  });

  it('requires a positive integer process id', () => {
    expect(parseGetProcess({ process_id: 12 })).toEqual({ ok: true, value: { processId: 12 } });
    for (const v of [0, -1, 1.5, '3', null, NaN]) {
      expect(parseGetProcess({ process_id: v }).ok).toBe(false);
    }
  });

  it('accepts empty coverage input', () => {
    expect(parseGetMethodCoverage({}).ok).toBe(true);
    expect(parseGetMethodCoverage(undefined).ok).toBe(true);
    expect(parseGetMethodCoverage('x').ok).toBe(false);
  });

  it('maps a proposal and drops nulls', () => {
    const r = parseProposeMapping({ proposals: [good] });
    expect(r).toEqual({
      ok: true,
      value: {
        proposals: [
          {
            sourceKey: 'k',
            target: { list: 'm', name: 'CO2', context: 'air', unit: 'kg' },
            condition: '=',
            confidence: 0.5,
            rationale: 'same substance',
          },
        ],
      },
    });
    const r2 = parseProposeMapping(
      one({ factor: 2, target: { ...good.target, uuid: 'u', list: null } }),
    );
    expect(r2.ok && r2.value.proposals[0]).toMatchObject({ factor: 2, target: { uuid: 'u' } });
    expect(r2.ok && Object.keys(r2.value.proposals[0]?.target ?? {})).not.toContain('list');
  });

  it.each([
    ['source_key', { source_key: '' }],
    ['long key', { source_key: 'k'.repeat(501) }],
    ['factor zero', { factor: 0 }],
    ['factor negative', { factor: -1 }],
    ['factor NaN', { factor: NaN }],
    ['factor string', { factor: '2' }],
    ['condition', { condition: '>' }],
    ['confidence high', { confidence: 1.2 }],
    ['confidence low', { confidence: -0.1 }],
    ['confidence NaN', { confidence: NaN }],
    ['rationale empty', { rationale: '  ' }],
    ['rationale long', { rationale: 'r'.repeat(1001) }],
    ['target name', { target: { ...good.target, name: '' } }],
    ['target unit long', { target: { ...good.target, unit: 'u'.repeat(301) } }],
    ['target missing', { target: null }],
  ])('rejects %s', (_label, over) => {
    const r = parseProposeMapping(one(over));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('proposals[0]');
  });

  it('caps the batch at 50 and needs an array', () => {
    expect(parseProposeMapping({ proposals: Array.from({ length: 50 }, () => good) }).ok).toBe(
      true,
    );
    expect(parseProposeMapping({ proposals: Array.from({ length: 51 }, () => good) }).ok).toBe(
      false,
    );
    expect(parseProposeMapping({ proposals: 'x' }).ok).toBe(false);
  });

  it('dispatches by name', () => {
    expect(parseToolInput('get_process', { process_id: 1 }).ok).toBe(true);
    expect(parseToolInput('nope', {}).ok).toBe(false);
  });
});
