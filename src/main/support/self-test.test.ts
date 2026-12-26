import { describe, expect, it } from 'vitest';
import type { CalculationSetup } from '../../core/model';
import type { CalcDone } from '../../shared/dto';
import { parseSelfTestArgs, runSelfTest, type SelfTestDeps } from './self-test';

const ARGS = ['exe', '--self-test', '--db', 'a.db', '--setup', 'Widget', '--out', 'r.json'];

describe('parseSelfTestArgs', () => {
  it('is undefined without the flag', () => {
    expect(parseSelfTestArgs(['exe', '--db', 'a.db'])).toBeUndefined();
  });

  it('reads the arguments and an optional expected score', () => {
    expect(parseSelfTestArgs(ARGS)).toEqual({ db: 'a.db', setup: 'Widget', out: 'r.json' });
    expect(parseSelfTestArgs([...ARGS, '--expect', '0.259336'])).toMatchObject({
      expect: 0.259336,
    });
  });

  it('reports missing or malformed arguments, keeping --out', () => {
    expect(parseSelfTestArgs(['exe', '--self-test', '--out', 'r.json'])).toEqual({
      error: 'Missing --db, --setup',
      out: 'r.json',
    });
    expect(parseSelfTestArgs(['exe', '--self-test', '--db', '--setup', 'x'])).toMatchObject({
      error: 'Missing --db, --out',
    });
    expect(parseSelfTestArgs([...ARGS, '--expect', 'abc'])).toMatchObject({
      error: '--expect is not a number: abc',
    });
  });
});

const SETUP = { name: 'Widget' } as CalculationSetup;

function deps(over: Partial<SelfTestDeps> = {}, score = 0.259336): SelfTestDeps {
  const done: CalcDone = {
    calcId: 'c1',
    status: 'ok',
    summary: { singleScore: { unit: 'Pt', values: [score, 0.1] } } as CalcDone['summary'],
  };
  return {
    appName: 'Flowtally',
    versions: { app: '0.1.0' },
    findSetup: (name) => (name === 'Widget' ? SETUP : undefined),
    calculate: () => Promise.resolve(done),
    checkRenderer: () => Promise.resolve({ title: 'Flowtally', schemaVersion: 4, rendered: true }),
    ...over,
  };
}

const RUN = { db: 'a.db', setup: 'Widget', out: 'r.json' };

describe('runSelfTest', () => {
  it('passes with the first column of the single score', async () => {
    const r = await runSelfTest({ ...RUN, expect: 0.259336 }, deps());
    expect(r).toMatchObject({ ok: true, singleScore: 0.259336, unit: 'Pt', relativeError: 0 });
  });

  it('fails when the score is off by more than 1e-6', async () => {
    const r = await runSelfTest({ ...RUN, expect: 0.259336 }, deps({}, 0.2594));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/differs from 0.259336/);
  });

  it('fails on an unknown setup, a failed calculation or an unrendered window', async () => {
    expect((await runSelfTest({ ...RUN, setup: 'Nope' }, deps())).error).toMatch(/No calculation/);
    const failed = deps({
      calculate: () =>
        Promise.resolve({
          calcId: 'c1',
          status: 'error',
          error: { message: 'boom', diagnostics: [] },
        }),
    });
    expect((await runSelfTest(RUN, failed)).error).toMatch(/ended error: boom/);
    const blank = deps({
      checkRenderer: () => Promise.resolve({ title: '', schemaVersion: 4, rendered: false }),
    });
    expect((await runSelfTest(RUN, blank)).error).toMatch(/did not render/);
    const thrown = deps({ checkRenderer: () => Promise.reject(new Error('no window')) });
    expect((await runSelfTest(RUN, thrown)).error).toBe('no window');
  });
});
