/**
 * The packaged self-test: `<app> --self-test --db <file> --setup <name> --out <result.json>
 * [--expect <single score>]`. The app copies the database into a throwaway profile, loads the
 * renderer in a hidden window, calculates the setup and writes the outcome as JSON, then exits
 * 0 (ok) or 1. Fuses keep Playwright away from packaged builds, so this is how CI and the
 * acceptance check prove an installed app loads its native module, workers and renderer.
 */
import Database from 'better-sqlite3';
import type { CalculationSetup } from '../../core/model';
import type { CalcDone } from '../../shared/dto';

export interface SelfTestArgs {
  readonly db: string;
  readonly setup: string;
  readonly out: string;
  /** Expected single score (first column, reference unit); compared with relative tolerance. */
  readonly expect?: number;
}

export const SELF_TEST_FLAG = '--self-test';

/**
 * `undefined` when the flag is absent; otherwise the arguments, or an error message (with the
 * `--out` path when one was given, so the failure can still be written).
 */
export function parseSelfTestArgs(
  argv: readonly string[],
): SelfTestArgs | { error: string; out?: string } | undefined {
  if (!argv.includes(SELF_TEST_FLAG)) return undefined;
  const value = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    const v = i >= 0 ? argv[i + 1] : undefined;
    return v !== undefined && !v.startsWith('--') ? v : undefined;
  };
  const db = value('--db');
  const setup = value('--setup');
  const out = value('--out');
  const expectText = value('--expect');
  const missing = [!db && '--db', !setup && '--setup', !out && '--out'].filter(Boolean);
  if (missing.length > 0) {
    return { error: `Missing ${missing.join(', ')}`, ...(out !== undefined && { out }) };
  }
  let expect: number | undefined;
  if (expectText !== undefined) {
    expect = Number(expectText);
    if (!Number.isFinite(expect)) return { error: `--expect is not a number: ${expectText}`, out };
  }
  return { db: db!, setup: setup!, out: out!, ...(expect !== undefined && { expect }) };
}

/** Copies a database with SQLite's backup API (consistent even with a WAL), reading only. */
export async function copyDatabase(src: string, dest: string): Promise<void> {
  const db = new Database(src, { readonly: true, fileMustExist: true });
  try {
    await db.backup(dest);
  } finally {
    db.close();
  }
}

export interface RendererCheck {
  title: string;
  schemaVersion: number;
  /** Whether the app frame rendered (the navigation shows the app name). */
  rendered: boolean;
}

export interface SelfTestDeps {
  findSetup(name: string): CalculationSetup | undefined;
  calculate(setup: CalculationSetup): Promise<CalcDone>;
  checkRenderer(): Promise<RendererCheck>;
  versions: Record<string, string>;
  appName: string;
}

export interface SelfTestResult {
  ok: boolean;
  setup?: string;
  singleScore?: number;
  unit?: string;
  expected?: number;
  relativeError?: number;
  renderer?: RendererCheck;
  error?: string;
  durationMs: number;
  versions: Record<string, string>;
}

export const SELF_TEST_TOLERANCE = 1e-6;

export async function runSelfTest(args: SelfTestArgs, deps: SelfTestDeps): Promise<SelfTestResult> {
  const started = Date.now();
  const result: SelfTestResult = {
    ok: false,
    setup: args.setup,
    durationMs: 0,
    versions: deps.versions,
  };
  const fail = (error: string): SelfTestResult => ({
    ...result,
    ok: false,
    error,
    durationMs: Date.now() - started,
  });
  try {
    result.renderer = await deps.checkRenderer();
    if (!result.renderer.rendered || result.renderer.title !== deps.appName) {
      return fail(`The window did not render (title "${result.renderer.title}")`);
    }
    const setup = deps.findSetup(args.setup);
    if (!setup) return fail(`No calculation setup named "${args.setup}"`);
    const done = await deps.calculate(setup);
    if (done.status !== 'ok' || !done.summary) {
      return fail(`The calculation ended ${done.status}: ${done.error?.message ?? 'no result'}`);
    }
    const score = done.summary.singleScore;
    if (!score || score.values.length === 0) return fail('The result has no single score');
    const value = score.values[0]!;
    result.singleScore = value;
    result.unit = score.unit;
    if (args.expect !== undefined) {
      result.expected = args.expect;
      const scale = Math.max(Math.abs(args.expect), Number.MIN_VALUE);
      result.relativeError = Math.abs(value - args.expect) / scale;
      if (result.relativeError > SELF_TEST_TOLERANCE) {
        return fail(`Single score ${value} differs from ${args.expect}`);
      }
    }
    return { ...result, ok: true, durationMs: Date.now() - started };
  } catch (e) {
    return fail((e as Error).message);
  }
}
