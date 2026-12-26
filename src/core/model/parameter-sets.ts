import { parameterKey } from './parameters';

/**
 * Parameter sets of a calculation setup: one calculation with several sets of parameter values,
 * compared side by side. A set replaces the stored value of exactly the parameters listed, each at
 * its own level, for that calculation only.
 */

/** Where a parameter is defined. `process` and `stage` parameters are the item's own. */
export type ParameterLevel = 'database' | 'project' | 'process' | 'stage';

/** Names one stored input parameter. */
export interface ParameterRef {
  readonly level: ParameterLevel;
  /** The library that holds it; absent for a database parameter, which belongs to none. */
  readonly library?: string;
  /** The product name of the process or product stage that owns it. */
  readonly owner?: string;
  /**
   * Which process, when several of the library supply `owner` (open databases, whose links name the
   * process); its name is only for display.
   */
  readonly process?: { readonly identifier: string; readonly name: string };
  readonly name: string;
}

export interface ParameterSet {
  readonly name: string;
  /** One value per entry of `ParameterSets.parameters`, in that order. */
  readonly values: readonly number[];
}

export interface ParameterSets {
  readonly parameters: readonly ParameterRef[];
  readonly sets: readonly ParameterSet[];
}

export const MAX_PARAMETER_SETS = 20;
export const MAX_SET_PARAMETERS = 200;
const MAX_NAME = 500;

const LEVELS: readonly ParameterLevel[] = ['database', 'project', 'process', 'stage'];

/** Identity of a parameter: names compare as scopes compare them. */
export function parameterRefKey(r: ParameterRef): string {
  return [
    r.level,
    r.library ?? '',
    (r.owner ?? '').trim().toLowerCase(),
    r.process?.identifier ?? '',
    parameterKey(r.name),
  ].join('\u0000');
}

/** The process or product stage: `Heat`, or `Heat · Heat, gas` when several supply it. */
export function parameterItemText(r: ParameterRef): string {
  return r.process ? `${r.owner ?? ''} · ${r.process.name}` : (r.owner ?? '');
}

/** Where a parameter comes from: `B32 LC`, `project EXAMPLE`, `database`. */
export function parameterOwnerText(r: ParameterRef): string {
  if (r.level === 'database') return 'database';
  return r.level === 'project' ? `project ${r.library ?? ''}` : parameterItemText(r);
}

/** `dist (B32 LC)`: a parameter in a message or an export. */
export function parameterRefText(r: ParameterRef): string {
  return `${r.name} (${parameterOwnerText(r)})`;
}

/** `dist (B32 LC) = 100`, `grade (project EXAMPLE) = 3`: what a set calculates with. */
export function parameterSetTexts(s: ParameterSets, set: number): string[] {
  return s.parameters.map((p, i) => `${parameterRefText(p)} = ${s.sets[set]!.values[i]!}`);
}

/** What is wrong with the sets, for the editor and before saving or calculating. */
export interface ParameterSetProblems {
  /** About the whole: `Choose at least one parameter`. */
  readonly general?: string;
  /** By set index, about its name. */
  readonly names: Readonly<Record<number, string>>;
  /** By `<set>:<parameter>`. */
  readonly values: Readonly<Record<string, string>>;
}

export function parameterSetProblems(s: ParameterSets | undefined): ParameterSetProblems {
  const names: Record<number, string> = {};
  const values: Record<string, string> = {};
  if (!s) return { names, values };
  const seen = new Set<string>();
  s.sets.forEach((set, i) => {
    const key = set.name.trim().toLowerCase();
    if (key === '') names[i] = 'Enter a name';
    else if (seen.has(key)) names[i] = 'Another set has this name';
    seen.add(key);
    s.parameters.forEach((_, p) => {
      if (!Number.isFinite(set.values[p])) values[`${i}:${p}`] = 'Enter a number';
    });
  });
  const general =
    s.sets.length > 0 && s.parameters.length === 0
      ? 'Choose at least one parameter for the sets'
      : s.sets.length > MAX_PARAMETER_SETS
        ? `At most ${MAX_PARAMETER_SETS} sets`
        : s.parameters.length > MAX_SET_PARAMETERS
          ? `At most ${MAX_SET_PARAMETERS} parameters`
          : undefined;
  return { ...(general !== undefined && { general }), names, values };
}

export function firstParameterSetProblem(s: ParameterSets | undefined): string | undefined {
  const p = parameterSetProblems(s);
  if (p.general) return p.general;
  const [set] = Object.keys(p.names);
  if (set !== undefined) return `Parameter set ${Number(set) + 1}: ${p.names[Number(set)]}`;
  const [value] = Object.keys(p.values);
  if (value === undefined || !s) return undefined;
  const [i, k] = value.split(':').map(Number) as [number, number];
  return `Parameter set "${s.sets[i]!.name}", ${parameterRefText(s.parameters[k]!)}: ${p.values[value]}`;
}

/** The shape of untrusted input (IPC, stored JSON); throws when it isn't one. Contents: `firstParameterSetProblem`. */
export function readParameterSets(v: unknown): ParameterSets {
  const fail = (what: string): never => {
    throw new Error(`Invalid parameter sets: ${what}`);
  };
  const isObject = (x: unknown): x is Record<string, unknown> =>
    typeof x === 'object' && x !== null && !Array.isArray(x);
  const text = (x: unknown, what: string): string =>
    typeof x === 'string' && x.length <= MAX_NAME ? x : fail(what);
  if (!isObject(v) || !Array.isArray(v.parameters) || !Array.isArray(v.sets)) {
    return fail('expected parameters and sets');
  }
  const processOf = (x: unknown): NonNullable<ParameterRef['process']> =>
    isObject(x) && x.identifier !== ''
      ? { identifier: text(x.identifier, 'process'), name: text(x.name, 'process') }
      : fail('process');
  const seen = new Set<string>();
  const parameters = (v.parameters as unknown[]).map((p): ParameterRef => {
    if (!isObject(p) || !LEVELS.includes(p.level as ParameterLevel)) return fail('parameter');
    const level = p.level as ParameterLevel;
    const ref: ParameterRef = {
      level,
      ...(level !== 'database' && { library: text(p.library, 'library') }),
      ...((level === 'process' || level === 'stage') && { owner: text(p.owner, 'owner') }),
      ...(level === 'process' && p.process !== undefined && { process: processOf(p.process) }),
      name: text(p.name, 'parameter name'),
    };
    if (ref.name.trim() === '') fail('parameter name');
    const key = parameterRefKey(ref);
    if (seen.has(key)) fail(`${parameterRefText(ref)} is listed twice`);
    seen.add(key);
    return ref;
  });
  const sets = (v.sets as unknown[]).map((s): ParameterSet => {
    if (!isObject(s) || !Array.isArray(s.values)) return fail('set');
    if (s.values.length !== parameters.length) fail('a set needs one value per parameter');
    if (!s.values.every((x) => typeof x === 'number')) fail('value');
    return { name: text(s.name, 'set name'), values: [...(s.values as number[])] };
  });
  return { parameters, sets };
}
