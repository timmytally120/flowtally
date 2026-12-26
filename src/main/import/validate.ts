/**
 * Validation of `import:commit` requests from the renderer: the destination and every mapping
 * decision, nested fields included, so a malformed request fails here with a clear message
 * instead of inside a database write. Electron-free.
 */
import type { ImportCommitRequest, ReviewDecision, ReviewFlow } from '../../shared/dto';

const MAX_TEXT = 1000;
const MAX_DECISIONS = 200_000;
const MAX_PARAMETERS = 100_000;
const KINDS = ['project', 'library', 'aggregated'] as const;

function fail(msg: string): never {
  throw new Error(`Malformed import request: ${msg}`);
}

function text(v: unknown, what: string, optional = false): string | undefined {
  if (v === undefined && optional) return undefined;
  if (typeof v !== 'string' || v.length > MAX_TEXT) fail(`${what} must be text`);
  return v;
}

function flow(v: unknown, what: string): ReviewFlow {
  if (typeof v !== 'object' || v === null) fail(`${what} must be a flow`);
  const o = v as Record<string, unknown>;
  const uuid = text(o.uuid, `${what}.uuid`, true);
  const cas = text(o.cas, `${what}.cas`, true);
  const name = text(o.name, `${what}.name`)!;
  if (name.trim() === '') fail(`${what}.name is empty`);
  return {
    list: text(o.list, `${what}.list`)!,
    name,
    ...(uuid !== undefined && { uuid }),
    context: text(o.context, `${what}.context`)!,
    unit: text(o.unit, `${what}.unit`)!,
    ...(cas !== undefined && { cas }),
  };
}

function decision(v: unknown, i: number): ReviewDecision {
  if (typeof v !== 'object' || v === null) fail(`decision ${i} must be an object`);
  const o = v as Record<string, unknown>;
  const key = text(o.key, `decision ${i} key`)!;
  if (o.action !== 'accept' && o.action !== 'reject') fail(`decision ${i} has an unknown action`);
  if (
    o.factor !== undefined &&
    (typeof o.factor !== 'number' || !Number.isFinite(o.factor) || o.factor <= 0)
  ) {
    fail(`decision ${i} needs a positive number as factor`);
  }
  return {
    key,
    action: o.action,
    ...(o.target !== undefined && { target: flow(o.target, `decision ${i} target`) }),
    ...(o.factor !== undefined && { factor: o.factor }),
  };
}

export function checkCommitRequest(req: unknown): ImportCommitRequest {
  if (typeof req !== 'object' || req === null) fail('expected an object');
  const o = req as Record<string, unknown>;
  const sessionId = text(o.sessionId, 'sessionId')!;
  if (typeof o.library !== 'object' || o.library === null) {
    fail('choose the library to import into');
  }
  const lib = o.library as Record<string, unknown>;
  const name = text(lib.name, 'library name')!;
  if (!(KINDS as readonly unknown[]).includes(lib.kind)) fail('unknown library kind');
  if (!Array.isArray(o.decisions)) fail('decisions must be a list');
  if (o.decisions.length > MAX_DECISIONS) fail('too many decisions');
  const replace = o.replaceDatabaseParameters;
  if (replace !== undefined) {
    if (!Array.isArray(replace)) fail('the database parameters to replace must be a list');
    if (replace.length > MAX_PARAMETERS) fail('too many database parameters');
  }
  return {
    sessionId,
    library: { name, kind: lib.kind as (typeof KINDS)[number] },
    decisions: o.decisions.map(decision),
    ...(replace !== undefined && {
      replaceDatabaseParameters: replace.map((n) => text(n, 'a database parameter name')!),
    }),
  };
}
