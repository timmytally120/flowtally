import {
  isHundredPercent,
  SECTION_COMPARTMENT,
  toReference,
  type Amount,
  type Parameter,
  type Process,
  type TechnosphereSection,
  type Uncertainty,
} from '../../model';
import { createDatabaseScope, createScope } from '../expressions';
import type { ParameterScope } from '../expressions/types';
import { ambiguousMessage, ProductIndex, type LinkResult } from '../link';
import type { LcaModel } from '../model';
import { TripletBuilder } from '../solver/csc';
import type { Csc } from '../solver/types';
import type {
  CompileStages,
  ProductInfo,
  StageCompileOutput,
  UntypedMaterial,
  VirtualColumn,
} from '../stages/types';
import {
  EngineError,
  flowId,
  uniqueDiagnostics,
  type Activity,
  type EngineDiagnostic,
  type FlowKey,
  type Sampler,
} from '../types';

/** A technosphere line of an activity, per unit of the activity's output (one A entry's share). */
export interface Link {
  readonly section: TechnosphereSection | 'stage';
  readonly provider: number;
  /** Signed A coefficient: negative consumes, positive credits (avoided products). */
  readonly amount: number;
}

/** The linked matrix system of a model. */
export interface LcaSystem {
  readonly activities: readonly Activity[];
  readonly flows: readonly FlowKey[];
  /** Technology matrix: one row per activity's product, one column per activity. Square. */
  readonly a: Csc;
  /** Intervention matrix: flows × activities. */
  readonly b: Csc;
  /** Technosphere lines per activity, in exchange order (Analyze breakdown, network). */
  readonly links: readonly (readonly Link[])[];
  /** Warnings, and errors that don't belong to one column. */
  readonly diagnostics: readonly EngineDiagnostic[];
  /**
   * Errors of individual columns (unlinked inputs, unit mismatches, bad expressions …). A broken
   * column keeps only its diagonal entry, so it can't distort other columns; a calculation fails
   * only when its demand reaches one (see `reachable`).
   */
  readonly columnErrors: ReadonlyMap<number, readonly EngineDiagnostic[]>;
  /** Warnings that matter only to a calculation whose demand reaches the column. */
  readonly columnWarnings: ReadonlyMap<number, readonly EngineDiagnostic[]>;
  /** The materials without a waste type in each assembly's column. */
  readonly untypedMaterials: ReadonlyMap<number, readonly UntypedMaterial[]>;
  readonly index: ProductIndex;
}

export interface BuildOptions {
  /** Drop links to providers flagged `Infrastructure: Yes`. */
  readonly excludeInfrastructure?: boolean;
  /** Draws uncertain exchange amounts and input parameters (Monte Carlo). */
  readonly sample?: Sampler;
  /** Compiles product stages and waste scenarios; without it they are left out with a warning. */
  readonly compileStages?: CompileStages;
}

interface ProcessRef {
  readonly library: number;
  readonly index: number;
  readonly process: Process;
}

/**
 * Builds A and B from a model: one column per (process, product), outputs shared by allocation,
 * avoided products as positive entries, waste to treatment as a demand on the treatment's row,
 * every amount evaluated and converted to reference units. Errors of one column go to
 * `columnErrors`; errors that affect everything (project parameters) throw `EngineError`.
 */
export function buildSystem(model: LcaModel, options: BuildOptions = {}): LcaSystem {
  const diagnostics: EngineDiagnostic[] = [];
  const columnErrors = new Map<number, EngineDiagnostic[]>();
  const columnWarnings = new Map<number, EngineDiagnostic[]>();
  const untypedMaterials = new Map<number, UntypedMaterial[]>();
  /** The column being built; its errors are kept per column. */
  let current: number | undefined;
  const report = (d: EngineDiagnostic) => {
    if (d.severity !== 'error' || current === undefined) return void diagnostics.push(d);
    addTo(columnErrors, current, d);
  };
  const units = model.units;
  const libraryNames = model.libraries.map((l) => l.name);

  const refUnit = (unit: string, item: string): string | undefined => {
    try {
      return toReference(1, unit, units).unit;
    } catch {
      // Without a unit the product can't be a column; consumers then report a missing provider.
      report({
        severity: 'warning',
        code: 'unknown-unit',
        message: `Unknown unit "${unit}"; the product is left out`,
        item,
      });
      return undefined;
    }
  };

  // Parameter scopes: database → project (per library) → process.
  const sampleOpts = options.sample ? { sample: options.sample } : {};
  const scopeOrReport = (
    create: () => ParameterScope,
    item: string,
  ): ParameterScope | undefined => {
    try {
      return create();
    } catch (e) {
      report({ severity: 'error', code: 'expression', message: (e as Error).message, item });
      return undefined;
    }
  };
  const databaseParameters: Parameter[] = [
    ...(model.databaseParameters ?? []),
    ...model.libraries.flatMap((l) => l.parameters.filter((p) => p.scope === 'database')),
  ];
  const dbScope = scopeOrReport(
    () => createDatabaseScope(databaseParameters, sampleOpts),
    'Database parameters',
  );
  const projectScopes = model.libraries.map((lib) =>
    scopeOrReport(
      () =>
        createScope(
          lib.parameters.filter((p) => p.scope === 'project'),
          dbScope,
          sampleOpts,
        ),
      `Project parameters of ${lib.name}`,
    ),
  );

  // 1. Activities: process products, waste treatment outputs, then stages and waste scenarios.
  const activities: Activity[] = [];
  const processOf: (ProcessRef & { product: number })[] = [];
  const wasteScenarios: ProcessRef[] = [];
  model.libraries.forEach((lib, li) => {
    lib.processes.forEach((process, pi) => {
      if (process.categoryType === 'Waste scenario') {
        wasteScenarios.push({ library: li, index: pi, process });
        return;
      }
      const outputs: { name: string; unit: string; product: number }[] = process.products.map(
        (p, k) => ({ name: p.name, unit: p.unit, product: k }),
      );
      if (process.wasteOutput?.kind === 'treatment') {
        outputs.push({
          name: process.wasteOutput.name,
          unit: process.wasteOutput.unit,
          product: -1,
        });
      }
      for (const o of outputs) {
        const unit = refUnit(o.unit, `${process.name} → ${o.name}`);
        if (unit === undefined) continue;
        activities.push({
          source: { kind: 'process', library: li, index: pi, product: o.product },
          product: o.name,
          library: lib.name,
          processName: process.name,
          ...(process.identifier !== undefined && { processId: process.identifier }),
          unit,
          infrastructure: process.infrastructure,
          categoryType: process.categoryType,
        });
        processOf.push({ library: li, index: pi, process, product: o.product });
      }
    });
  });
  const processActivityCount = activities.length;

  const virtualKeys = new Map<string, number>();
  if (options.compileStages) {
    model.libraries.forEach((lib) => {
      for (const stage of lib.stages) {
        const p = stage.products[0];
        if (!p) continue;
        const unit = refUnit(p.unit, p.name);
        if (unit === undefined) continue;
        const key = `stage:${lib.name}:${p.name}`;
        virtualKeys.set(key, activities.length);
        activities.push({
          source: { kind: 'virtual', key },
          product: p.name,
          library: lib.name,
          processName: p.name,
          unit,
          infrastructure: false,
          categoryType: stage.stageType,
          productStage: true,
        });
      }
    });
    for (const ws of wasteScenarios) {
      const out = ws.process.wasteOutput;
      if (!out) continue;
      const unit = refUnit(out.unit, ws.process.name);
      if (unit === undefined) continue;
      const lib = libraryNames[ws.library]!;
      const key = `waste-scenario:${lib}:${out.name}`;
      virtualKeys.set(key, activities.length);
      activities.push({
        source: { kind: 'virtual', key },
        product: out.name,
        library: lib,
        processName: ws.process.name,
        unit,
        infrastructure: ws.process.infrastructure,
        categoryType: 'Waste scenario',
      });
    }
  } else {
    const skippedStages =
      model.libraries.reduce((n, l) => n + l.stages.length, 0) + wasteScenarios.length;
    if (skippedStages > 0) {
      report({
        severity: 'warning',
        code: 'stage',
        message: `${skippedStages} product stage(s) and waste scenario(s) left out: no stage compiler`,
      });
    }
  }

  const index = new ProductIndex(activities, libraryNames);
  const ambiguousOf = (name: string, candidates: readonly number[]) =>
    ambiguousMessage(
      name,
      candidates.map((i) => activities[i]!),
    );

  // 2. Product stages and waste scenarios compiled into virtual columns. Columns no name links to
  // (a life cycle's end of life; part columns) are added as activities here, after
  // the index, so they never link by name.
  let compiled: StageCompileOutput | undefined;
  if (options.compileStages && virtualKeys.size > 0) {
    const resolve = (name: string, fromLibrary: string): ProductInfo | undefined => {
      const r = index.resolve(name, fromLibrary);
      if (!r.ok) return undefined;
      const a = activities[r.activity]!;
      const src = a.source;
      let kind: ProductInfo['kind'] = 'stage';
      let wasteType: string | undefined;
      if (src.kind === 'process') {
        const p = model.libraries[src.library]!.processes[src.index]!;
        kind = src.product < 0 ? 'wasteTreatment' : 'process';
        wasteType = src.product < 0 ? p.wasteOutput?.wasteType : p.products[src.product]?.wasteType;
      } else if (src.key.startsWith('waste-scenario:')) kind = 'wasteScenario';
      return {
        kind,
        product: a.product,
        library: a.library,
        unit: a.unit,
        categoryType: a.categoryType,
        ...(wasteType !== undefined && { wasteType }),
      };
    };
    compiled = options.compileStages({
      model,
      resolve,
      ambiguity: (name, fromLibrary) => {
        const r = index.resolve(name, fromLibrary);
        return r.ok || r.reason !== 'ambiguous' ? undefined : ambiguousOf(name, r.candidates);
      },
      toReference: (v, unit) => toReference(v, unit, units),
      scopeFor: (library, own) => {
        const li = libraryNames.indexOf(library);
        return createScope(own, (li >= 0 ? projectScopes[li] : undefined) ?? dbScope, sampleOpts);
      },
      ...(options.sample && { sample: options.sample }),
    });
    for (const c of compiled.columns) {
      if (c.linkable !== false) continue;
      virtualKeys.set(c.key, activities.length);
      activities.push({
        source: { kind: 'virtual', key: c.key },
        product: c.product,
        library: c.library,
        processName: c.processName,
        unit: c.unit,
        infrastructure: false,
        categoryType: c.categoryType,
        linkable: false,
        ...(c.productStage && { productStage: true }),
      });
    }
    for (const { column, ...d } of compiled.diagnostics) {
      current = column === undefined ? undefined : virtualKeys.get(column);
      if (d.severity !== 'error' && current !== undefined) addTo(columnWarnings, current, d);
      else report(d);
    }
    current = undefined;
    for (const { column, ...m } of compiled.untypedMaterials) {
      addTo(untypedMaterials, virtualKeys.get(column)!, m);
    }
  }

  const n = activities.length;
  const aT = new TripletBuilder(n, n);
  // Every activity's own output, even when its column fails to build.
  for (let col = 0; col < n; col++) aT.add(col, col, 1);
  const links: Link[][] = activities.map(() => []);
  const flows: FlowKey[] = [];
  const flowRow = new Map<string, number>();
  const bEntries: [number, number, number][] = [];

  const linkOrReport = (r: LinkResult, name: string, item: string): number | undefined => {
    if (r.ok) return r.activity;
    report({
      severity: 'error',
      code: r.reason === 'missing' ? 'missing-provider' : 'ambiguous-provider',
      message:
        r.reason === 'missing' ? `No process provides "${name}"` : ambiguousOf(name, r.candidates),
      item,
      ...(r.reason === 'missing' && { product: name }),
    });
    return undefined;
  };

  // 3. Process columns.
  const scopes = new Map<string, ParameterScope | undefined>();
  const processScope = (ref: ProcessRef): ParameterScope | undefined => {
    const key = `${ref.library}:${ref.index}`;
    if (!scopes.has(key)) {
      // An undefined project scope failed to evaluate; that error is already reported.
      const parent = projectScopes[ref.library];
      scopes.set(
        key,
        parent &&
          scopeOrReport(
            () => createScope(ref.process.parameters, parent, sampleOpts),
            ref.process.name,
          ),
      );
    }
    return scopes.get(key);
  };
  const allocationSums = new Map<string, number>();

  for (let col = 0; col < processActivityCount; col++) {
    current = col;
    const act = activities[col]!;
    const ref = processOf[col]!;
    const { process } = ref;
    const lib = act.library;
    const item = `${process.name} → ${act.product}`;
    const scope = processScope(ref);
    if (!scope) continue;
    const value = (amount: Amount, what: string, uncertainty?: Uncertainty): number | undefined => {
      try {
        const v = scope.evaluate(amount);
        return options.sample && uncertainty && uncertainty.distribution !== 'undefined'
          ? options.sample(v, uncertainty)
          : v;
      } catch (e) {
        report({
          severity: 'error',
          code: 'expression',
          message: `${what}: ${(e as Error).message}`,
          item,
        });
        return undefined;
      }
    };
    const inRef = (v: number, unit: string): { value: number; unit: string } | undefined => {
      try {
        return toReference(v, unit, units);
      } catch {
        report({
          severity: 'error',
          code: 'unknown-unit',
          message: `Unknown unit "${unit}"`,
          item,
        });
        return undefined;
      }
    };

    // Output amount and allocation share.
    let outAmount: Amount;
    let outUnit: string;
    let share = 1;
    if (ref.product < 0) {
      outAmount = process.wasteOutput!.amount;
      outUnit = process.wasteOutput!.unit;
    } else {
      const p = process.products[ref.product]!;
      outAmount = p.amount;
      outUnit = p.unit;
      const alloc = value(p.allocation, `Allocation of ${p.name}`);
      if (alloc === undefined) continue;
      if (process.products.length === 1) {
        // A single product carries everything: anything but 100 % is refused, 0 % too (B16).
        if (!isHundredPercent(alloc)) {
          report({
            severity: 'error',
            code: 'allocation-sum',
            message: `The only product's allocation is ${alloc} %, not 100 %`,
            item: process.name,
          });
          continue;
        }
        share = 1;
      } else {
        share = alloc / 100;
        const key = `${ref.library}:${ref.index}`;
        let sum = allocationSums.get(key);
        if (sum === undefined) {
          sum = 0;
          for (const q of process.products) {
            sum += value(q.allocation, `Allocation of ${q.name}`) ?? 0;
          }
          allocationSums.set(key, sum);
        }
        // Allocation that doesn't share out all of the process is refused.
        if (!isHundredPercent(sum)) {
          report({
            severity: 'error',
            code: 'allocation-sum',
            message: `Allocation percentages sum to ${sum}, not 100`,
            item: process.name,
          });
          continue;
        }
      }
    }
    const outRaw = value(outAmount, 'Product amount');
    if (outRaw === undefined) continue;
    const out = inRef(outRaw, outUnit);
    if (!out) continue;
    // A 0 % co-product contributes nothing, whatever its amount.
    if (share === 0) continue;
    if (out.value <= 0) {
      report({
        severity: 'error',
        code: 'zero-product-amount',
        message: `Product amount is ${out.value}; it must be positive`,
        item,
      });
      continue;
    }
    const k = share / out.value;

    for (const ex of process.technosphere) {
      const raw = value(ex.amount, ex.name, ex.uncertainty);
      if (raw === undefined) continue;
      const x = inRef(raw, ex.unit);
      if (!x) continue;
      const provider = linkOrReport(index.resolve(ex.name, lib, ex.provider), ex.name, item);
      if (provider === undefined) continue;
      const pAct = activities[provider]!;
      if (pAct.unit !== x.unit) {
        report({
          severity: 'error',
          code: 'unit-mismatch',
          message: `"${ex.name}" is in ${ex.unit} (${x.unit}) but its provider's product is in ${pAct.unit}`,
          item,
        });
        continue;
      }
      if (options.excludeInfrastructure && pAct.infrastructure) continue;
      const coeff = (ex.section === 'avoidedProducts' ? 1 : -1) * x.value * k;
      aT.add(provider, col, coeff);
      links[col]!.push({ section: ex.section, provider, amount: coeff });
    }

    for (const ex of process.elementary) {
      const raw = value(ex.amount, ex.substance, ex.uncertainty);
      if (raw === undefined) continue;
      const x = inRef(raw, ex.unit);
      if (!x) continue;
      const key: FlowKey = {
        substance: ex.substance.trim(),
        compartment: SECTION_COMPARTMENT[ex.section],
        subCompartment: ex.subCompartment.trim(),
        unit: x.unit,
      };
      const id = flowId(key);
      let row = flowRow.get(id);
      if (row === undefined) {
        row = flows.length;
        flowRow.set(id, row);
        flows.push(key);
      }
      bEntries.push([row, col, x.value * k]);
    }
  }

  // 4. Virtual columns (product stages, waste scenarios, end of life and part columns).
  if (compiled) {
    const byKey = new Map<string, VirtualColumn>(compiled.columns.map((c) => [c.key, c]));
    for (const [key, col] of virtualKeys) {
      current = col;
      const vc = byKey.get(key);
      if (!vc) {
        report({
          severity: 'error',
          code: 'stage',
          message: 'The stage compiler returned no column',
          item: activities[col]!.product,
        });
        continue;
      }
      for (const d of vc.demands) {
        const provider =
          d.column !== undefined
            ? virtualKeys.get(d.column)
            : index.inLibrary(d.product, d.library);
        if (provider === undefined) {
          linkOrReport(index.resolve(d.product, d.library), d.product, vc.product);
          continue;
        }
        if (options.excludeInfrastructure && activities[provider]!.infrastructure) continue;
        // A calculation that reaches a column with an error stops before it is solved. For the
        // others, its lines stay out of A: a cycle of stages would make the whole system singular.
        if (!columnErrors.has(col)) aT.add(provider, col, -d.amount);
        links[col]!.push({ section: 'stage', provider, amount: -d.amount });
      }
    }
  }

  current = undefined;
  if (diagnostics.some((d) => d.severity === 'error')) {
    throw new EngineError('The model cannot be calculated', [
      ...diagnostics,
      ...uniqueDiagnostics([...columnErrors.values()].flat()),
    ]);
  }
  const bT = new TripletBuilder(flows.length, n);
  for (const [r, c, v] of bEntries) bT.add(r, c, v);
  return {
    activities,
    flows,
    a: aT.toCsc(),
    b: bT.toCsc(),
    links,
    diagnostics,
    columnErrors,
    columnWarnings,
    untypedMaterials,
    index,
  };
}

function addTo<T>(map: Map<number, T[]>, column: number, d: T): void {
  const list = map.get(column);
  if (list) list.push(d);
  else map.set(column, [d]);
}

/** Activities the given ones depend on, themselves included (following technosphere links). */
export function reachable(system: LcaSystem, from: Iterable<number>): Set<number> {
  const seen = new Set<number>();
  const stack = [...from];
  while (stack.length > 0) {
    const j = stack.pop()!;
    if (seen.has(j)) continue;
    seen.add(j);
    for (const l of system.links[j] ?? []) if (!seen.has(l.provider)) stack.push(l.provider);
  }
  return seen;
}
