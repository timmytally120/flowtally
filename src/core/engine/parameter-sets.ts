import {
  parameterKey,
  parameterRefText,
  type CalculationSetup,
  type Method,
  type Parameter,
  type ParameterRef,
  type ParameterSets,
} from '../model';
import {
  calculate,
  missingCfNote,
  type CalculationOptions,
  type CalculationResult,
  type CalculationStep,
} from './calculate';
import { productKey } from './link';
import type { LcaModel, LibraryData } from './model';
import type { TableColumn, TableSource } from './results';
import type { UntypedMaterial } from './stages';
import {
  EngineError,
  flowId,
  uniqueDiagnostics,
  type Activity,
  type EngineDiagnostic,
} from './types';

/** One calculation behind a setup's result. */
export interface SetupRun {
  /** The parameter set's name; absent without sets. */
  readonly set?: string;
  readonly result: CalculationResult;
}

/**
 * A setup's result, with or without parameter sets: what the tables show, and the
 * calculations its columns come from (a network belongs to one of them).
 */
export interface SetupResult extends TableSource {
  readonly runs: readonly SetupRun[];
  /** For each column: its run, and its column there. */
  readonly origin: readonly { readonly run: number; readonly column: number }[];
  readonly diagnostics: readonly EngineDiagnostic[];
}

export interface SetupOptions extends Omit<CalculationOptions, 'onProgress' | 'breakdown'> {
  /** `run` of `runs`: the calculation that enters the step. */
  readonly onProgress?: (step: CalculationStep, run: number, runs: number) => void;
}

/**
 * Runs a calculation setup. Without parameter sets that is one `calculate`. With them it is one
 * `calculate` per set, on the model with that set's values, with a column per set (Analyze: the
 * Total) or per product and set (Compare: each product with all sets, then the next one). Stored
 * data and the model passed in never change.
 */
export function calculateSetup(
  model: LcaModel,
  setup: CalculationSetup,
  method: Method | undefined,
  { onProgress, ...options }: SetupOptions = {},
): SetupResult {
  const { parameterSets, ...plain } = setup;
  const sets = parameterSets?.sets ?? [];
  const step = (run: number, runs: number) =>
    onProgress && { onProgress: (s: CalculationStep) => onProgress(s, run, runs) };
  if (!parameterSets || sets.length === 0) {
    const result = calculate(model, plain, method, { ...options, ...step(0, 1) });
    return {
      ...result,
      runs: [{ result }],
      origin: result.columns.map((_, column) => ({ run: 0, column })),
    };
  }
  const targets = locate(model, parameterSets);
  const runs = sets.map((set, i): SetupRun => {
    try {
      const result = calculate(withValues(model, targets, set.values), plain, method, {
        ...options,
        breakdown: false,
        ...step(i, sets.length),
      });
      return { set: set.name, result };
    } catch (e) {
      if (!(e instanceof EngineError)) throw e;
      throw new EngineError(`Parameter set "${set.name}": ${e.message}`, e.diagnostics);
    }
  });
  return join(setup, runs);
}

// ---- One set's model ----------------------------------------------------------------------------

/** Where a listed parameter is in the model: the list that holds it, and its index there. */
interface Target {
  readonly list: readonly Parameter[];
  readonly index: number;
}

/** Finds every listed parameter; throws an `EngineError` naming all that can't be set. */
function locate(model: LcaModel, { parameters }: ParameterSets): Target[] {
  const problems: EngineDiagnostic[] = [];
  const problem = (ref: ParameterRef, message: string): undefined => {
    problems.push({
      severity: 'error',
      code: 'parameter-set',
      message: `${message}. Remove it from the parameter sets, or choose it again`,
      item: parameterRefText(ref),
    });
    return undefined;
  };
  const targets = parameters.map((ref): Target | undefined => {
    const label = `Parameter ${parameterRefText(ref)}`;
    const lib = model.libraries.find((l) => l.name === ref.library);
    if (ref.level !== 'database' && !lib) {
      return problem(ref, `${label}: this calculation doesn't use the library "${ref.library}"`);
    }
    const found = listsFor(model, lib, ref).flatMap((list): Target[] => {
      const index = list.findIndex((p) => isAt(ref, p));
      return index < 0 ? [] : [{ list, index }];
    });
    const [first] = found;
    if (!first) return problem(ref, `${label} doesn't exist any more`);
    // A database holds one per name; the first one counts in a model built in memory.
    if (found.length > 1 && ref.level !== 'database') {
      return problem(ref, `${label}: several items named "${ref.owner}" have it`);
    }
    if (first.list[first.index]!.kind !== 'input') {
      return problem(ref, `${label} is calculated now, so it can't be given a value`);
    }
    return first;
  });
  if (problems.length > 0) throw new EngineError('The parameter sets need attention', problems);
  return targets as Target[];
}

/** Of a library's or database's list only the level's own parameters count. */
const isAt = (ref: ParameterRef, p: Parameter): boolean =>
  parameterKey(p.name) === parameterKey(ref.name) &&
  (ref.level === 'process' || ref.level === 'stage' || p.scope === ref.level);

function listsFor(
  model: LcaModel,
  lib: LibraryData | undefined,
  ref: ParameterRef,
): (readonly Parameter[])[] {
  const owner = productKey(ref.owner ?? '');
  switch (ref.level) {
    case 'database':
      return [model.databaseParameters ?? [], ...model.libraries.map((l) => l.parameters)];
    case 'project':
      return [lib!.parameters];
    case 'process':
      return lib!.processes
        .filter(
          (p) =>
            (!ref.process || p.identifier === ref.process.identifier) &&
            (p.products.some((x) => productKey(x.name) === owner) ||
              (p.wasteOutput !== undefined && productKey(p.wasteOutput.name) === owner)),
        )
        .map((p) => p.parameters);
    case 'stage':
      return lib!.stages
        .filter((s) => productKey(s.products[0]?.name ?? '') === owner)
        .map((s) => s.parameters);
  }
}

/** The model with the targets' values replaced; everything else is shared with `model`. */
function withValues(
  model: LcaModel,
  targets: readonly Target[],
  values: readonly number[],
): LcaModel {
  const changed = new Map<readonly Parameter[], Parameter[]>();
  targets.forEach(({ list, index }, i) => {
    const copy = changed.get(list) ?? [...list];
    changed.set(list, copy);
    const p = copy[index]!;
    if (p.kind === 'input') copy[index] = { ...p, value: values[i]! };
  });
  const of = (list: readonly Parameter[]): readonly Parameter[] => changed.get(list) ?? list;
  const owners = <T extends { readonly parameters: readonly Parameter[] }>(items: readonly T[]) =>
    items.some((x) => changed.has(x.parameters))
      ? items.map((x) => (changed.has(x.parameters) ? { ...x, parameters: of(x.parameters) } : x))
      : items;
  return {
    ...model,
    ...(model.databaseParameters && { databaseParameters: of(model.databaseParameters) }),
    libraries: model.libraries.map((l) => ({
      ...l,
      parameters: of(l.parameters),
      processes: owners(l.processes),
      stages: owners(l.stages),
    })),
  };
}

// ---- One result ---------------------------------------------------------------------------------

/** The lists' items by identity, in first-seen order, and where each list's items ended up. */
function union<T>(lists: readonly (readonly T[])[], idOf: (item: T) => string) {
  const items: T[] = [];
  const at = new Map<string, number>();
  const places = lists.map((list) =>
    Int32Array.from(list, (item) => {
      const id = idOf(item);
      let i = at.get(id);
      if (i === undefined) {
        i = items.length;
        at.set(id, i);
        items.push(item);
      }
      return i;
    }),
  );
  /** A list's values, moved to the union's order; 0 for what the list doesn't have. */
  const move = (values: Float64Array, list: number): Float64Array => {
    const out = new Float64Array(items.length);
    const place = places[list]!;
    for (let i = 0; i < place.length; i++) out[place[i]!] = values[i]!;
    return out;
  };
  return { items, places, move };
}

const activityId = (a: Activity): string => {
  const s = a.source;
  return s.kind === 'process'
    ? `p:${s.library}:${s.index}:${s.product}`
    : ['v', s.key, a.product, a.library].join('\u0000');
};

/**
 * One result from one calculation per set. A set can leave out a waste route or an elementary flow
 * another set has, so columns are lined up by what a row is, not by its index.
 */
function join(setup: CalculationSetup, runs: readonly SetupRun[]): SetupResult {
  const results = runs.map((r) => r.result);
  const flows = union(
    results.map((r) => r.system.flows),
    flowId,
  );
  const activities = union(
    results.map((r) => r.system.activities),
    activityId,
  );
  const compare = setup.calculation === 'compare';
  const perUnit = results.map((r, i) => r.perUnitImpacts?.map((row) => activities.move(row, i)));
  const columns: TableColumn[] = [];
  const origin: { run: number; column: number }[] = [];
  results[0]!.columns.forEach((product, column) => {
    runs.forEach(({ set, result }, run) => {
      const c = result.columns[column]!;
      columns.push({
        name: compare ? `${product.name} · ${set!}` : set!,
        scaling: activities.move(c.scaling, run),
        inventory: flows.move(c.inventory, run),
        ...(c.impacts && { impacts: c.impacts }),
        ...(perUnit[run] && { perUnitImpacts: perUnit[run] }),
      });
      origin.push({ run, column });
    });
  });
  const missingCf = [
    ...new Set(results.flatMap((r, run) => r.missingCf.map((i) => flows.places[run]![i]!))),
  ].sort((a, b) => a - b);
  const { method } = results[0]!;
  return {
    setup,
    system: { flows: flows.items, activities: activities.items },
    ...(method && { method }),
    columns,
    missingCf,
    untypedMaterials: allUntyped(results),
    runs,
    origin,
    diagnostics: [...joinDiagnostics(runs), ...missingCfNote(missingCf.length)],
  };
}

function allUntyped(results: readonly CalculationResult[]): UntypedMaterial[] {
  const byId = new Map<string, UntypedMaterial>();
  for (const m of results.flatMap((r) => r.untypedMaterials)) {
    byId.set([m.material, m.library, m.usedIn].join('\u0000'), m);
  }
  return [...byId.keys()].sort((a, b) => a.localeCompare(b)).map((k) => byId.get(k)!);
}

/** What every set says once; what only some say, with their names. */
function joinDiagnostics(runs: readonly SetupRun[]): EngineDiagnostic[] {
  const idOf = (d: EngineDiagnostic) => [d.severity, d.code, d.item, d.message].join('\u0000');
  const saidBy = new Map<string, { d: EngineDiagnostic; sets: string[] }>();
  for (const { set, result } of runs) {
    for (const d of uniqueDiagnostics(result.diagnostics)) {
      if (d.code === 'missing-cf') continue; // counted again over all columns
      const entry = saidBy.get(idOf(d));
      if (entry) entry.sets.push(set!);
      else saidBy.set(idOf(d), { d, sets: [set!] });
    }
  }
  return [...saidBy.values()].map(({ d, sets }) =>
    sets.length === runs.length
      ? d
      : { ...d, message: `With ${sets.map((s) => `"${s}"`).join(', ')}: ${d.message}` },
  );
}
