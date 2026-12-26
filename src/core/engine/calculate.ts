import { toReference, type CalculationSetup, type Method } from '../model';
import { characterizationMatrix, compileMethod } from './lcia';
import type { CompiledMethod, ImpactSteps } from './lcia/types';
import { ambiguousMessage } from './link';
import {
  buildSystem,
  reachable,
  type BuildOptions,
  type LcaSystem,
  type Link,
} from './matrix/build';
import type { LcaModel } from './model';
import { cscMulVec } from './solver/csc';
import { factorPart, tsSolver } from './solver';
import { balancedLoops, divergentLoops, selfConsumers } from './solver/loops';
import { blockStructure } from './solver/sparse-lu';
import { compileStages, type UntypedMaterial } from './stages';
import { SingularMatrixError, type Factorization, type SparseSolver } from './solver/types';
import { EngineError, isProductStage, uniqueDiagnostics, type EngineDiagnostic } from './types';

/** One value column of a result: a scaling vector and everything derived from it. */
/** An amount of one activity's product, in its reference unit. */
export interface ColumnDemand {
  readonly activity: number;
  readonly amount: number;
}

export interface ResultColumn {
  /** `Total`, a product name, or a direct input's product name. */
  readonly name: string;
  /** Activity scaling (output of each activity, in its product's reference unit). */
  readonly scaling: Float64Array;
  /** Per flow of `system.flows`, in reference units; long-term flows zeroed when excluded. */
  readonly inventory: Float64Array;
  /** Absent when the setup has no method. */
  readonly impacts?: ImpactSteps;
  /** What the column was calculated for: where its network and tree start. */
  readonly demand: readonly ColumnDemand[];
  /** The product's own column of an Analyze: its direct flows only, without its inputs. */
  readonly ownOnly?: true;
}

export interface CalculationResult {
  readonly setup: CalculationSetup;
  readonly system: LcaSystem;
  readonly method?: CompiledMethod;
  /** Analyze: Total, the product, then one per direct technosphere line. Compare: one per product line. */
  readonly columns: readonly ResultColumn[];
  /** Characterised direct flows per unit of each activity: one row per impact category. */
  readonly perUnitImpacts?: readonly Float64Array[];
  /** Flow indices dropped by "Exclude long-term emissions". */
  readonly excludedFlows: readonly number[];
  /** Flow indices no impact category characterises that are non-zero in some column (Checks). */
  readonly missingCf: readonly number[];
  /**
   * Materials by mass without a waste type in the assemblies the result uses (Checks), by
   * material and then assembly.
   */
  readonly untypedMaterials: readonly UntypedMaterial[];
  /** Of the activities the setup's products reach; 0 for the others (`factorPart`). */
  readonly factorization: Factorization;
  readonly diagnostics: readonly EngineDiagnostic[];
}

/** `compileStages` defaults to the built-in product-stage compiler. */
export interface CalculationOptions extends Omit<BuildOptions, 'excludeInfrastructure'> {
  readonly solver?: SparseSolver;
  /**
   * Only the Total (Analyze) or per-product (Compare) columns: no per-input breakdown and no
   * per-activity impacts (so no process contribution or network). For Monte Carlo runs.
   */
  readonly totalOnly?: boolean;
  /** `false`: an Analyze has only its Total column, but keeps the per-activity impacts. */
  readonly breakdown?: boolean;
  /**
   * Keep an Analyze column for an input whose amount is 0. For Monte Carlo, where a sampled amount
   * may be 0 in one run only and the columns must stay the same ones.
   */
  readonly keepZeroInputs?: boolean;
  /** Called as the calculation enters each step (progress reporting only; no effect on results). */
  readonly onProgress?: (step: CalculationStep) => void;
}

export type CalculationStep = 'building' | 'solving' | 'impacts';

const SECTION_ORDER: readonly Link['section'][] = [
  'materialsFuels',
  'electricityHeat',
  'avoidedProducts',
  'wasteToTreatment',
  'stage',
];

/** Sub-compartments whose name contains "long-term". */
export function isLongTerm(subCompartment: string): boolean {
  return subCompartment.toLowerCase().includes('long-term');
}

/**
 * One warning per impact category that several damage categories list. It counts in the
 * last one only, and the warning says so.
 */
function countedOnce(method: Method): EngineDiagnostic[] {
  const listed = new Map<string, { name: string; under: Set<string> }>();
  for (const d of method.damageCategories) {
    for (const f of d.factors) {
      const name = f.impactCategory.trim();
      const entry = listed.get(name.toLowerCase()) ?? { name, under: new Set<string>() };
      entry.under.add(`"${d.name}"`);
      listed.set(name.toLowerCase(), entry);
    }
  }
  return [...listed.values()]
    .filter(({ under }) => under.size > 1)
    .map(({ name, under }) => {
      const all = [...under];
      const last = all.pop()!;
      return {
        severity: 'warning',
        code: 'damage-counted-once',
        message: `"${name}" is listed under ${all.join(', ')} and ${last}. It counts only in ${last}, the last one listed`,
        item: name,
      };
    });
}

/** Points to the Checks tab when `n` substances of a result have no factor. */
export function missingCfNote(n: number): EngineDiagnostic[] {
  if (n === 0) return [];
  return [
    {
      severity: 'info',
      code: 'missing-cf',
      message: `${n} ${n === 1 ? 'substance' : 'substances'} in this result ${n === 1 ? 'has' : 'have'} no characterisation factor; see the Checks tab`,
    },
  ];
}

/**
 * Runs a calculation setup: builds and solves the system, then computes inventory and impact
 * results for every column. Throws `EngineError` with diagnostics when the model can't be
 * calculated. A setup with parameter sets goes through `calculateSetup`.
 */
export function calculate(
  model: LcaModel,
  setup: CalculationSetup,
  method: Method | undefined,
  options: CalculationOptions = {},
): CalculationResult {
  if (setup.parameterSets?.sets.length) {
    throw new Error('A setup with parameter sets is calculated by calculateSetup');
  }
  const diagnostics: EngineDiagnostic[] = [];
  if (setup.method && !method) {
    throw new EngineError(`Method "${setup.method.method}" is not available`, [
      {
        severity: 'error',
        code: 'missing-method',
        message: `Method "${setup.method.method}" is not available`,
      },
    ]);
  }
  const compiled =
    method &&
    (() => {
      try {
        return compileMethod(method, model.units, setup.method?.nwSet);
      } catch (e) {
        const message = (e as Error).message;
        throw new EngineError(message, [{ severity: 'error', code: 'missing-method', message }]);
      }
    })();

  if (compiled?.method.useDamage) diagnostics.push(...countedOnce(compiled.method));

  const {
    solver = tsSolver,
    compileStages: stageCompiler = compileStages,
    onProgress,
    totalOnly = false,
    breakdown = !totalOnly,
    keepZeroInputs = false,
    ...buildOptions
  } = options;
  onProgress?.('building');
  const system = buildSystem(model, {
    ...buildOptions,
    compileStages: stageCompiler,
    excludeInfrastructure: setup.excludeInfrastructure,
  });
  diagnostics.push(...system.diagnostics);
  const n = system.activities.length;

  // Final demand per product line, in the provider's reference unit.
  const demands = setup.products.map((line) => {
    const r = system.index.resolve(line.product, line.project || undefined);
    if (!r.ok) {
      const missing = r.reason === 'missing';
      const several = ambiguousMessage(
        line.product,
        r.candidates.map((i) => system.activities[i]!),
      );
      throw new EngineError(
        missing ? `Cannot find "${line.product}"` : `More than one item provides "${line.product}"`,
        [
          ...diagnostics,
          {
            severity: 'error',
            code: missing ? 'missing-provider' : 'ambiguous-provider',
            message: missing
              ? `The setup's product "${line.product}" (project ${line.project}) is missing`
              : several,
            item: setup.name,
            ...(missing && { product: line.product }),
          },
        ],
      );
    }
    const act = system.activities[r.activity]!;
    const ref = toReference(line.amount, line.unit, model.units);
    if (ref.unit !== act.unit) {
      throw new EngineError(`Unit mismatch for "${line.product}"`, [
        ...diagnostics,
        {
          severity: 'error',
          code: 'unit-mismatch',
          message: `${line.amount} ${line.unit} of "${line.product}" can't be expressed in ${act.unit}`,
          item: setup.name,
        },
      ]);
    }
    return { activity: r.activity, amount: ref.value, name: act.product };
  });

  if (demands.length === 0) {
    throw new EngineError('The setup has no product lines', [
      ...diagnostics,
      {
        severity: 'error',
        code: 'missing-provider',
        message: 'The setup has no product lines',
        item: setup.name,
      },
    ]);
  }
  // Only errors of columns this demand reaches stop the calculation.
  const used = reachable(
    system,
    demands.map((d) => d.activity),
  );
  const errorsWhere = (reached: boolean) =>
    uniqueDiagnostics(
      [...system.columnErrors].flatMap(([col, errors]) =>
        used.has(col) === reached ? errors : [],
      ),
    );
  diagnostics.push(
    ...uniqueDiagnostics(
      [...system.columnWarnings].flatMap(([col, warnings]) => (used.has(col) ? warnings : [])),
    ),
  );
  // An error can be in columns it reaches and in others: then it is only listed as blocking.
  const blocking = errorsWhere(true);
  const unused = uniqueDiagnostics([...blocking, ...errorsWhere(false)]).slice(blocking.length);
  for (const e of unused) {
    diagnostics.push({
      ...e,
      severity: 'warning',
      message: `Not used by this setup: ${e.message}`,
    });
  }
  if (blocking.length > 0) {
    throw new EngineError('The model cannot be calculated', [...diagnostics, ...blocking]);
  }

  onProgress?.('solving');
  let factorization: Factorization;
  try {
    // Only what the demand reaches: a loop nothing here uses can't stop the calculation.
    factorization = factorPart(solver, system.a, used);
  } catch (e) {
    if (e instanceof SingularMatrixError) {
      const act = system.activities[e.column];
      throw new EngineError('The technology matrix is singular', [
        ...diagnostics,
        {
          severity: 'error',
          code: 'singular',
          message: act
            ? `The system is singular at "${act.product}" (${act.library}): a loop that produces nothing net, or a product nobody supplies`
            : 'The system is singular',
          ...(act && { item: act.product }),
        },
      ]);
    }
    throw e;
  }
  // Loops of two or more processes that use up as much as they make or more: a direct solve still
  // gives numbers, but the chain of uses never ends, so they mean nothing (B17).
  const structure = blockStructure(system.a);
  const productsOf = (cols: readonly number[]): string => {
    const names = cols.map((c) => `"${system.activities[c]!.product}"`);
    return names.length > 5
      ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more`
      : names.join(', ');
  };
  const loopErrors: EngineDiagnostic[] = [];
  for (const loop of divergentLoops(system.a, { structure })) {
    const message =
      `The loop of ${productsOf(loop.columns)} uses up more than it makes (loop factor ${loop.gain.toPrecision(4)}, ` +
      'must be below 1), so it has no meaningful result';
    const item = system.activities[loop.columns[0]!]!.product;
    if (loop.columns.some((c) => used.has(c))) {
      loopErrors.push({ severity: 'error', code: 'loop-not-converging', message, item });
    } else {
      diagnostics.push({
        severity: 'warning',
        code: 'loop-not-converging',
        message: `Not used by this setup: ${message}`,
        item,
      });
    }
  }
  if (loopErrors.length > 0) {
    throw new EngineError('A loop in the model uses up more than it makes', [
      ...diagnostics,
      ...loopErrors,
    ]);
  }
  // Unused loops that use exactly what they make: an error for the calculations that reach them.
  for (const cols of balancedLoops(system.a, used, { structure })) {
    const what = cols.length > 1 ? `The loop of ${productsOf(cols)}` : productsOf(cols);
    diagnostics.push({
      severity: 'warning',
      code: 'singular',
      message: `Not used by this setup: ${what} uses all it makes, so it has no result`,
      item: system.activities[cols[0]!]!.product,
    });
  }
  // A process that uses more of its own product than it makes: its own use is netted, which gives
  // negative results (B17: 1.1 kg per kg gives −10). The numbers stay, with a warning.
  for (const j of selfConsumers(system.a)) {
    if (!used.has(j)) continue;
    const act = system.activities[j]!;
    diagnostics.push({
      severity: 'warning',
      code: 'self-use',
      message: `"${act.product}" uses more of its own product than it makes, so its results are negative`,
      item: act.product,
    });
  }
  const solveFor = (entries: readonly ColumnDemand[]): Float64Array => {
    const f = new Float64Array(n);
    for (const e of entries) f[e.activity]! += e.amount;
    return factorization.solve(f);
  };

  // Columns as scaling vectors.
  const scalings: Pick<ResultColumn, 'name' | 'scaling' | 'demand' | 'ownOnly'>[] = [];
  const pushColumn = (name: string, demand: readonly ColumnDemand[]) =>
    scalings.push({ name, scaling: solveFor(demand), demand });
  const demandOf = (d: ColumnDemand): ColumnDemand => ({ activity: d.activity, amount: d.amount });
  if (setup.calculation === 'compare') {
    for (const d of demands) pushColumn(d.name, [demandOf(d)]);
  } else {
    pushColumn('Total', demands.map(demandOf));
    const [only, ...more] = demands;
    // A product inside a loop (with other processes, or of its own product) has no breakdown:
    // one column, named after the product (B17).
    const looped =
      only !== undefined &&
      more.length === 0 &&
      (blockSizeOf(structure, only.activity) > 1 ||
        system.links[only.activity]!.some((l) => l.provider === only.activity));
    if (looped) scalings[0] = { ...scalings[0]!, name: only.name };
    else if (only && more.length === 0 && breakdown) {
      // The product's own direct flows: its column at the demanded scale. A product stage has no
      // direct flows, so it has no column (B10, B11).
      if (!isProductStage(system.activities[only.activity]!)) {
        const own = new Float64Array(n);
        own[only.activity] = only.amount;
        scalings.push({
          name: only.name,
          scaling: own,
          demand: [demandOf(only)],
          ownOnly: true,
        });
      }
      // Each direct technosphere line's whole supply chain at the scaled amount.
      // Column order: Materials/fuels, Electricity/heat, Avoided products, Waste to
      // treatment, each in exchange order.
      const lines = [...system.links[only.activity]!].sort(
        (a, b) => SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section),
      );
      for (const link of lines) {
        // An input with the amount 0 has no column (B32).
        if (link.amount === 0 && !keepZeroInputs) continue;
        pushColumn(system.activities[link.provider]!.product, [
          { activity: link.provider, amount: -link.amount * only.amount },
        ]);
      }
    }
  }

  onProgress?.('impacts');
  const excludedFlows: number[] = [];
  if (setup.excludeLongTerm) {
    system.flows.forEach((f, i) => {
      if (isLongTerm(f.subCompartment)) excludedFlows.push(i);
    });
  }
  const cm = compiled && characterizationMatrix(compiled, system.flows);
  const excluded = new Set(excludedFlows);

  const columns: ResultColumn[] = scalings.map((column) => {
    const inventory = cscMulVec(system.b, column.scaling);
    for (const i of excludedFlows) inventory[i] = 0;
    if (!compiled || !cm) return { ...column, inventory };
    return { ...column, inventory, impacts: compiled.assess(cscMulVec(cm.matrix, inventory)) };
  });

  // Checks: unrated flows that are in this result (non-zero in some column), not every flow of the
  // loaded libraries. Their amounts are the Checks table (`checksTable`).
  const missingCf = cm
    ? cm.missing.filter((i) => !excluded.has(i) && columns.some((c) => c.inventory[i] !== 0))
    : [];
  diagnostics.push(...missingCfNote(missingCf.length));

  // M = C·B with long-term rows dropped: characterised direct flows per unit of each activity.
  let perUnitImpacts: Float64Array[] | undefined;
  if (compiled && cm && !totalOnly) {
    const k = compiled.impactCategories.length;
    perUnitImpacts = Array.from({ length: k }, () => new Float64Array(n));
    const unit = new Float64Array(system.flows.length);
    for (let j = 0; j < n; j++) {
      unit.fill(0);
      const { colPtr, rowIdx, values } = system.b;
      for (let p = colPtr[j]!; p < colPtr[j + 1]!; p++) {
        if (!excluded.has(rowIdx[p]!)) unit[rowIdx[p]!] = values[p]!;
      }
      const h = cscMulVec(cm.matrix, unit);
      for (let c = 0; c < k; c++) perUnitImpacts[c]![j] = h[c]!;
    }
  }

  return {
    setup,
    system,
    ...(compiled && { method: compiled }),
    columns,
    ...(perUnitImpacts && { perUnitImpacts }),
    excludedFlows,
    missingCf,
    untypedMaterials: untypedMaterialsOf(system, used),
    factorization,
    diagnostics,
  };
}

function untypedMaterialsOf(system: LcaSystem, used: ReadonlySet<number>): UntypedMaterial[] {
  const found = new Map<string, UntypedMaterial>();
  for (const [column, list] of system.untypedMaterials) {
    if (!used.has(column)) continue;
    for (const m of list) found.set([m.material, m.library, m.usedIn].join('\u0000'), m);
  }
  return [...found.keys()].sort((a, b) => a.localeCompare(b)).map((k) => found.get(k)!);
}

/** The number of columns in the strongly connected block of column `j`. */
function blockSizeOf(structure: { blockOf: Int32Array }, j: number): number {
  let size = 0;
  const b = structure.blockOf[j]!;
  for (const x of structure.blockOf) if (x === b) size++;
  return size;
}
