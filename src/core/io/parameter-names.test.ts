import { describe, expect, it } from 'vitest';
import type { ImportSummary, Parameter, Process, ProductStage } from '../model';
import type { Importer } from './importer';
import { parameterNameCheck, withParameterNameCheck } from './parameter-names';
import type { ImportRecord } from './records';

const input = (name: string): Parameter => ({
  kind: 'input',
  scope: 'process',
  name,
  value: 1,
  hidden: false,
});

const summary = (over: Partial<ImportSummary> = {}): ImportSummary => ({
  format: 'olca-jsonld',
  frontEnd: 'excel',
  kind: '',
  counts: {},
  truncated: false,
  lastRow: 0,
  diagnosticCounts: {},
  diagnostics: [],
  ...over,
});

const processRecord = (name: string, parameters: Parameter[]): ImportRecord => ({
  type: 'process',
  process: { name, parameters } as unknown as Process,
});

describe('parameter names at import (B14)', () => {
  it('warns once per name no expression can read, naming the character', () => {
    const check = parameterNameCheck();
    check.onRecord(processRecord('P1', [input('co2_share'), input('co₂_share'), input('_x1')]));
    check.onRecord({
      type: 'productStage',
      stage: {
        products: [{ name: 'LC1' }],
        parameters: [input('面积')],
      } as unknown as ProductStage,
    });
    check.onRecord({ type: 'parameters', parameters: [input('area_m²'), input('1abc')] });
    const out = check.addTo(summary());
    expect(out.diagnosticCounts['bad-value']).toBe(4);
    expect(out.diagnostics.map((d) => [d.severity, d.code, d.item])).toEqual([
      ['warning', 'bad-value', 'P1'],
      ['warning', 'bad-value', 'LC1'],
      ['warning', 'bad-value', 'Parameters'],
      ['warning', 'bad-value', 'Parameters'],
    ]);
    expect(out.diagnostics[0]!.message).toContain(`Parameter "co₂_share"`);
    expect(out.diagnostics[0]!.message).toContain(`'₂' can't be part of a name`);
    expect(out.diagnostics[3]!.message).toContain('it starts with a digit');
  });

  it('leaves a summary without such names unchanged', () => {
    const check = parameterNameCheck();
    check.onRecord(processRecord('P1', [input('é_rate'), input('_x1'), input('co2_share')]));
    const s = summary();
    expect(check.addTo(s)).toBe(s);
  });

  it('adds to existing counts and keeps at most the per-code limit', () => {
    const check = parameterNameCheck();
    check.onRecord(processRecord('P1', [input('a²'), input('b²'), input('c²')]));
    const earlier = { severity: 'warning', code: 'bad-value', message: 'earlier' } as const;
    const out = check.addTo(
      summary({ diagnosticCounts: { 'bad-value': 1 }, diagnostics: [earlier] }),
      2,
    );
    expect(out.diagnosticCounts['bad-value']).toBe(4);
    expect(out.diagnostics.map((d) => d.message.slice(0, 13))).toEqual([
      'earlier',
      'Parameter "a²',
    ]);
  });

  it('wraps an importer: records still reach the caller, the summary gains the warnings', async () => {
    const fake: Importer = {
      format: 'olca-jsonld',
      label: 'Fake',
      extensions: ['.zip'],
      detect: () => Promise.resolve(undefined),
      async import(_path, ctx) {
        await ctx.onRecord(processRecord('P1', [input('m²')]));
        return summary();
      },
    };
    const seen: ImportRecord[] = [];
    const out = await withParameterNameCheck(fake).import('x', {
      onRecord: (r) => void seen.push(r),
    });
    expect(seen).toHaveLength(1);
    expect(out.diagnosticCounts['bad-value']).toBe(1);
  });
});
