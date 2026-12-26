import type { Process, ProductStage } from '../../model';
import { CompositionCache, notByMass, scaleComposition, totalMass } from './composition';
import { DemandSet, StageContext, virtualKeyOf, type Owner } from './context';
import { applyDisassembly, applyDisposalScenario, linesOf, type Disposed } from './disposal';
import {
  endOfLifeKey,
  type CompileStages,
  type ProductInfo,
  type StageCompileOutput,
  type VirtualColumn,
} from './types';
import {
  applyWasteScenario,
  routeToDestination,
  wasteScenarioOwnComposition,
} from './waste-scenario';

const capitalise = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The product info a stage column is known by (the same one `resolve` returns). */
function stageInfo(
  ctx: StageContext,
  stage: ProductStage,
  library: string,
): ProductInfo | undefined {
  const p = stage.products[0];
  if (!p) return undefined;
  try {
    return {
      kind: 'stage',
      product: p.name,
      library,
      unit: ctx.input.toReference(1, p.unit).unit,
      categoryType: stage.stageType,
    };
  } catch {
    return undefined; // the matrix build reports the unknown unit
  }
}

/**
 * Assembly (rule 1) and Reuse: the demands of its material/assembly and process lines, per one
 * reference unit of the product. Sub-assemblies are demanded as their own columns.
 * Reuse is read like an assembly: its processes (and any material lines) are what one reuse of
 * the product costs (fixture B7-XP: one refurbishing per reused product).
 * Each line is a demand of its own, materials/assemblies first, then processes, and has
 * a column of its own in Analyze (B11).
 */
function compileLines(ctx: StageContext, stage: ProductStage, library: string): DemandSet {
  const out = new DemandSet();
  const amount = ctx.productAmount(stage, library);
  if (amount === undefined) return out;
  const name = stage.products[0]!.name;
  const owner: Owner = { library, parameters: stage.parameters, item: name };
  for (const section of ['materialsAssemblies', 'processes'] as const) {
    for (const line of linesOf(stage, section)) {
      const demanded = ctx.demandLine(owner, line, 1 / amount, out, 1, true);
      // Said for the assembly alone too, before it is part of a life cycle (fixture B28).
      if (
        demanded?.info.kind !== 'process' ||
        stage.stageType !== 'assembly' ||
        section !== 'materialsAssemblies'
      ) {
        continue;
      }
      if (ctx.input.model.units.get(line.unit)?.quantity !== 'Mass') {
        ctx.warnColumn(notByMass(line), name);
      } else if (demanded.value !== 0) ctx.noteUntyped(demanded.info, name);
    }
  }
  return out;
}

/** The first line of a single-row section, resolved. */
function singleLine(
  ctx: StageContext,
  stage: ProductStage,
  library: string,
  sections: readonly ('assembly' | 'referenceAssembly')[],
  owner: Owner,
): { info: ProductInfo; count: number } | undefined {
  for (const section of sections) {
    const line = linesOf(stage, section)[0];
    if (!line) continue;
    const q = ctx.quantity(owner, line, line.name);
    const info = ctx.input.resolve(line.name, library);
    if (!info) {
      ctx.unresolved(`No process or stage provides "${line.name}"`, line.name, library, owner.item);
      return undefined;
    }
    if (!q) return undefined;
    if (q.unit !== info.unit) {
      ctx.error(`"${line.name}" is in ${line.unit} (${q.unit}), not ${info.unit}`, owner.item);
      return undefined;
    }
    return { info, count: q.value };
  }
  return undefined;
}

/** The end of life line of a life cycle (at most one), if any. */
export const endOfLifeLine = (stage: ProductStage) =>
  stage.stageType === 'life cycle' ? linesOf(stage, 'wasteOrDisposalScenario')[0] : undefined;

/**
 * What an end of life column applies: a waste scenario (a process contribution row, at 0: B11), a
 * disposal scenario (a product stage: no row, B7-XP) or, named directly, a waste treatment. The
 * column is shown in the library of what it applies, so its row adds up with that scenario's part
 * columns elsewhere (process contribution keys rows by process and project).
 */
function endOfLifeType(
  ctx: StageContext,
  name: string,
  library: string,
): { library: string; categoryType: string; productStage: boolean } {
  const info = ctx.input.resolve(name, library);
  const shownIn = info?.library ?? library;
  const target = info && ctx.stageOf(info);
  if (target)
    return { library: shownIn, categoryType: capitalise(target.stageType), productStage: true };
  if (info?.kind === 'wasteScenario')
    return { library: shownIn, categoryType: 'Waste scenario', productStage: false };
  return { library: shownIn, categoryType: 'End of life', productStage: false };
}

/**
 * Life cycle (rule 2), per one reference unit: the assembly line, use processes, the end of life of
 * the assembly's composition and additional life cycles, each by its own amount. The end of life is
 * a column of its own (`eol`), demanded once per unit of the life cycle and shown under the
 * scenario's name (B11). Its line has no amount (B10): the scenario applies to the whole
 * composition. A disposal scenario there is applied inline to the life cycle's assembly (its own
 * reference assembly is not consulted).
 */
function compileLifeCycle(
  ctx: StageContext,
  stage: ProductStage,
  library: string,
  compositions: CompositionCache,
): { out: DemandSet; eol: DemandSet } {
  const out = new DemandSet();
  const eolSet = new DemandSet();
  const amount = ctx.productAmount(stage, library);
  if (amount === undefined) return { out, eol: eolSet };
  const name = stage.products[0]!.name;
  const owner: Owner = { library, parameters: stage.parameters, item: name };
  const f = 1 / amount;

  // Columns in the order of a life cycle: assembly, processes, end of life, additional
  // life cycles (fixtures B11, B13).
  const assembly = singleLine(ctx, stage, library, ['assembly'], owner);
  let disposed: Disposed | undefined;
  if (assembly) {
    disposed = { assembly: assembly.info, count: assembly.count * f };
    if (assembly.count && ctx.input.model.units.get(assembly.info.unit)?.quantity === 'Mass') {
      ctx.noteUntyped(assembly.info, name);
    }
    out.line(assembly.info, disposed.count);
  }
  for (const line of linesOf(stage, 'processes')) ctx.demandLine(owner, line, f, out, 1, true);

  const eol = endOfLifeLine(stage);
  if (eol) {
    out.column(endOfLifeKey(library, name), eol.name.trim(), library, 1);
    if (!disposed) {
      ctx.warn(`Life cycle "${name}" has an end of life but no assembly`, name);
    } else {
      const info = ctx.input.resolve(eol.name, library);
      const target = info && ctx.stageOf(info);
      if (info && target && target.stageType === 'disposal scenario') {
        applyDisposalScenario(ctx, target, info.library, disposed, compositions, eolSet);
      } else if (info && target) {
        ctx.error(`"${eol.name}" is a ${target.stageType}, not a waste or disposal scenario`, name);
      } else {
        const composition = scaleComposition(
          compositions.ofProduct(disposed.assembly, name),
          disposed.count,
        );
        if (!info && !(totalMass(composition) > 0)) {
          // Nothing to treat, so the numbers don't depend on it; a typo must still show.
          ctx.warnColumn(
            ctx.input.ambiguity(eol.name, library) ??
              `No waste treatment or waste scenario provides "${eol.name}"`,
            name,
          );
        }
        // The end of life column is the waste scenario applied, not a column around it.
        routeToDestination(ctx, eol.name, library, composition, eolSet, [], name, {
          applyHere: true,
        });
      }
    }
  }
  for (const line of linesOf(stage, 'additionalLifeCycles')) {
    ctx.demandLine(owner, line, f, out, 1, true);
  }
  return { out, eol: eolSet };
}

/** Disposal scenario as a column: applied to its reference assembly (rule 4). */
function compileDisposal(
  ctx: StageContext,
  stage: ProductStage,
  library: string,
  compositions: CompositionCache,
): DemandSet {
  const out = new DemandSet();
  const amount = ctx.productAmount(stage, library);
  if (amount === undefined) return out;
  const name = stage.products[0]!.name;
  const owner: Owner = { library, parameters: stage.parameters, item: name };
  const ref = singleLine(ctx, stage, library, ['referenceAssembly', 'assembly'], owner);
  if (!ref) {
    ctx.error(`Disposal scenario "${name}" has no reference assembly`, name);
    return out;
  }
  applyDisposalScenario(
    ctx,
    stage,
    library,
    { assembly: ref.info, count: ref.count / amount },
    compositions,
    out,
  );
  return out;
}

/**
 * Disassembly as a column (rule 5). The disassembled assembly is its `referenceAssembly` (or
 * `assembly`) line, one reference unit of it per unit of the product when the line is absent.
 */
function compileDisassembly(
  ctx: StageContext,
  stage: ProductStage,
  library: string,
  compositions: CompositionCache,
): DemandSet {
  const out = new DemandSet();
  const amount = ctx.productAmount(stage, library);
  if (amount === undefined) return out;
  const name = stage.products[0]!.name;
  const owner: Owner = { library, parameters: stage.parameters, item: name };
  const ref = singleLine(ctx, stage, library, ['referenceAssembly', 'assembly'], owner);
  if (!ref) {
    ctx.error(`Disassembly "${name}" has no reference assembly`, name);
    return out;
  }
  const referenceAssemblyOf = (disposal: ProductInfo): ProductInfo | undefined => {
    const ds = ctx.stageOf(disposal);
    if (!ds) return undefined;
    const o: Owner = {
      library: disposal.library,
      parameters: ds.parameters,
      item: disposal.product,
    };
    return singleLine(ctx, ds, disposal.library, ['referenceAssembly', 'assembly'], o)?.info;
  };
  applyDisassembly(
    ctx,
    stage,
    library,
    { assembly: ref.info, count: ref.count / amount },
    compositions,
    out,
    referenceAssemblyOf,
  );
  return out;
}

/**
 * Waste scenario column (rule 6): one reference unit of waste is one material named
 * like the scenario's waste output, with the scenario's own waste type (`Others` when none).
 */
function compileWasteScenario(ctx: StageContext, process: Process, library: string): DemandSet {
  const out = new DemandSet();
  const wo = process.wasteOutput;
  if (!wo) return out;
  let info: ProductInfo;
  try {
    info = {
      kind: 'wasteScenario',
      product: wo.name,
      library,
      unit: ctx.input.toReference(1, wo.unit).unit,
      categoryType: 'Waste scenario',
    };
  } catch {
    return out;
  }
  if (info.unit !== 'kg') {
    ctx.error(`Waste scenario "${process.name}" is in ${wo.unit}, not a mass`, process.name);
    return out;
  }
  applyWasteScenario(ctx, info, wasteScenarioOwnComposition(info, wo.wasteType), out);
  return out;
}

/** Depth-first search for cycles between virtual columns (they would make A singular). */
function reportCycles(
  ctx: StageContext,
  edges: ReadonlyMap<string, readonly string[]>,
  names: ReadonlyMap<string, string>,
): void {
  const state = new Map<string, 1 | 2>();
  const path: string[] = [];
  const visit = (key: string): void => {
    state.set(key, 1);
    path.push(key);
    for (const next of edges.get(key) ?? []) {
      if (!edges.has(next)) continue;
      if (state.get(next) === 1) {
        const cycle = [...path.slice(path.indexOf(next)), next].map((k) => names.get(k) ?? k);
        // Whatever reaches one column of the cycle reaches all of them.
        ctx.column = next;
        ctx.error(`Product stages form a cycle (${cycle.join(' → ')})`, names.get(next));
      } else if (!state.has(next)) visit(next);
    }
    path.pop();
    state.set(key, 2);
  };
  for (const key of edges.keys()) if (!state.has(key)) visit(key);
}

/** Compiles every product stage and waste scenario of the model into virtual columns of A. */
export const compileStages: CompileStages = (input): StageCompileOutput => {
  const ctx = new StageContext(input);
  const compositions = new CompositionCache(ctx);
  const columns: VirtualColumn[] = [];
  const edges = new Map<string, string[]>();
  const names = new Map<string, string>();

  /** Pushes a column and, after it, its part columns (depth first). */
  const push = (column: Omit<VirtualColumn, 'demands'>, set: DemandSet): void => {
    columns.push({ ...column, demands: set.demands(column.key) });
    edges.set(column.key, set.virtualTargets(column.key));
    names.set(column.key, column.product);
    for (const { set: partSet, ...part } of set.partColumns(column.key)) {
      push({ ...part, linkable: false }, partSet);
    }
  };

  for (const lib of input.model.libraries) {
    for (const stage of lib.stages) {
      const info = stageInfo(ctx, stage, lib.name);
      if (!info) continue;
      const key = virtualKeyOf(info)!;
      // Its end of life and part columns are reached only through it, so their errors are its own.
      ctx.column = key;
      let set: DemandSet;
      let eol: DemandSet | undefined;
      switch (stage.stageType) {
        case 'life cycle':
          ({ out: set, eol } = compileLifeCycle(ctx, stage, lib.name, compositions));
          break;
        case 'disposal scenario':
          set = compileDisposal(ctx, stage, lib.name, compositions);
          break;
        case 'disassembly':
          set = compileDisassembly(ctx, stage, lib.name, compositions);
          break;
        default:
          set = compileLines(ctx, stage, lib.name);
      }
      push(
        {
          key,
          product: info.product,
          library: lib.name,
          processName: info.product,
          unit: info.unit,
          categoryType: capitalise(stage.stageType),
          productStage: true,
        },
        set,
      );
      const eolLine = endOfLifeLine(stage);
      if (eolLine) {
        // Always pushed when the line exists, even empty; the matrix build adds it as a column.
        const name = eolLine.name.trim();
        push(
          {
            key: endOfLifeKey(lib.name, info.product),
            product: name,
            processName: name,
            unit: info.unit,
            ...endOfLifeType(ctx, name, lib.name),
            linkable: false,
          },
          eol ?? new DemandSet(),
        );
      }
    }
    for (const process of lib.processes) {
      if (process.categoryType !== 'Waste scenario' || !process.wasteOutput) continue;
      let unit: string;
      try {
        unit = input.toReference(1, process.wasteOutput.unit).unit;
      } catch {
        continue;
      }
      const info: ProductInfo = {
        kind: 'wasteScenario',
        product: process.wasteOutput.name,
        library: lib.name,
        unit,
        categoryType: 'Waste scenario',
      };
      const key = virtualKeyOf(info)!;
      ctx.column = key;
      push(
        {
          key,
          product: info.product,
          library: lib.name,
          processName: process.name,
          unit,
          categoryType: 'Waste scenario',
          productStage: false,
        },
        compileWasteScenario(ctx, process, lib.name),
      );
    }
  }
  reportCycles(ctx, edges, names);
  return { columns, diagnostics: ctx.diagnostics, untypedMaterials: ctx.untypedMaterials };
};
