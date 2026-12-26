import type { AiProposalInput } from './types';

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown, label: string, max: number, allowEmpty = false): Parsed<string> {
  if (typeof v !== 'string') return fail(`${label} must be a string.`);
  const s = v.trim();
  if (!s && !allowEmpty) return fail(`${label} must not be empty.`);
  if (s.length > max) return fail(`${label} is longer than ${max} characters.`);
  return { ok: true, value: s };
}

/** A search query is trimmed and cut to 200 characters. */
function query(v: unknown): Parsed<string> {
  if (typeof v !== 'string') return fail('query must be a string.');
  const q = v.trim().slice(0, 200).trim();
  return q ? { ok: true, value: q } : fail('query must not be empty.');
}

export function parseSearchProcesses(input: unknown): Parsed<{ query: string }> {
  if (!isRecord(input)) return fail('Input must be an object.');
  const q = query(input.query);
  return q.ok ? { ok: true, value: { query: q.value } } : q;
}

export function parseSearchSubstances(
  input: unknown,
): Parsed<{ query: string; within: 'all' | 'method' }> {
  if (!isRecord(input)) return fail('Input must be an object.');
  const q = query(input.query);
  if (!q.ok) return q;
  const within = input.within;
  if (within !== 'all' && within !== 'method') return fail("within must be 'all' or 'method'.");
  return { ok: true, value: { query: q.value, within } };
}

export function parseGetProcess(input: unknown): Parsed<{ processId: number }> {
  if (!isRecord(input)) return fail('Input must be an object.');
  const id = input.process_id;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
    return fail('process_id must be a positive integer.');
  }
  return { ok: true, value: { processId: id } };
}

export function parseGetMethodCoverage(input: unknown): Parsed<Record<string, never>> {
  if (input !== undefined && input !== null && !isRecord(input)) {
    return fail('Input must be an object.');
  }
  return { ok: true, value: {} };
}

export function parseProposeMapping(input: unknown): Parsed<{ proposals: AiProposalInput[] }> {
  if (!isRecord(input)) return fail('Input must be an object.');
  const list = input.proposals;
  if (!Array.isArray(list)) return fail('proposals must be an array.');
  if (list.length > 50) return fail('At most 50 proposals per call.');
  const out: AiProposalInput[] = [];
  for (let i = 0; i < list.length; i++) {
    const p = parseProposal(list[i]);
    if (!p.ok) return fail(`proposals[${i}]: ${p.error}`);
    out.push(p.value);
  }
  return { ok: true, value: { proposals: out } };
}

function optionalString(v: unknown, label: string): Parsed<string | undefined> {
  if (v === null || v === undefined) return { ok: true, value: undefined };
  return str(v, label, 300);
}

function parseProposal(raw: unknown): Parsed<AiProposalInput> {
  if (!isRecord(raw)) return fail('must be an object.');
  const key = str(raw.source_key, 'source_key', 500);
  if (!key.ok) return key;
  if (!isRecord(raw.target)) return fail('target must be an object.');
  const t = raw.target;
  const name = str(t.name, 'target.name', 300);
  if (!name.ok) return name;
  const context = str(t.context, 'target.context', 300, true);
  if (!context.ok) return context;
  const unit = str(t.unit, 'target.unit', 300);
  if (!unit.ok) return unit;
  const list = optionalString(t.list, 'target.list');
  if (!list.ok) return list;
  const uuid = optionalString(t.uuid, 'target.uuid');
  if (!uuid.ok) return uuid;
  let factor: number | undefined;
  if (raw.factor !== null && raw.factor !== undefined) {
    if (typeof raw.factor !== 'number' || !Number.isFinite(raw.factor) || raw.factor <= 0) {
      return fail('factor must be null or a finite number above 0.');
    }
    factor = raw.factor;
  }
  if (raw.condition !== '=' && raw.condition !== '~') return fail("condition must be '=' or '~'.");
  const c = raw.confidence;
  if (typeof c !== 'number' || !Number.isFinite(c) || c < 0 || c > 1) {
    return fail('confidence must be a number from 0 to 1.');
  }
  const why = str(raw.rationale, 'rationale', 1000);
  if (!why.ok) return why;
  const target: AiProposalInput['target'] = {
    name: name.value,
    context: context.value,
    unit: unit.value,
  };
  if (list.value !== undefined) target.list = list.value;
  if (uuid.value !== undefined) target.uuid = uuid.value;
  const value: AiProposalInput = {
    sourceKey: key.value,
    target,
    condition: raw.condition,
    confidence: c,
    rationale: why.value,
  };
  if (factor !== undefined) value.factor = factor;
  return { ok: true, value };
}

/** Parse the input of a tool by name; unknown names are an error. */
export function parseToolInput(name: string, input: unknown): Parsed<unknown> {
  switch (name) {
    case 'search_processes':
      return parseSearchProcesses(input);
    case 'search_substances':
      return parseSearchSubstances(input);
    case 'get_process':
      return parseGetProcess(input);
    case 'get_method_coverage':
      return parseGetMethodCoverage(input);
    case 'propose_mapping':
      return parseProposeMapping(input);
    default:
      return fail(`Unknown tool "${name}".`);
  }
}
