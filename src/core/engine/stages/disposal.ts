import {
  isHundredPercent,
  type ProductStage,
  type StageLine,
  type StageSection,
} from '../../model';
import {
  mergeComposition,
  scaleComposition,
  subtractComposition,
  type Composition,
  type CompositionCache,
} from './composition';
import type { DemandSet, Owner, StageContext } from './context';
import type { ProductInfo } from './types';
import { routeToDestination } from './waste-scenario';

/** An assembly being discarded: how many reference units of it there are (per column unit). */
export interface Disposed {
  readonly assembly: ProductInfo;
  readonly count: number;
}

export const linesOf = (stage: ProductStage, section: StageSection): StageLine[] =>
  stage.lines.filter((l) => l.section === section);

/**
 * Sends a composition to the destination of a disposal scenario's or disassembly's `wasteScenarios`
 * line: a waste scenario (applied in a part column under its name), or a waste treatment (all
 * mass). Either way the line is one demand of its own, with its own column (B7-XP).
 */
export function applyEndOfLife(
  ctx: StageContext,
  name: string,
  library: string,
  composition: Composition,
  out: DemandSet,
  item: string,
): void {
  routeToDestination(ctx, name, library, composition, out, [], item, { asLine: true });
}

/**
 * Disposal scenario (confirmed by B7-XP), applied to `disposed`: the `wasteScenarios` shares apply
 * to the assembly's composition; the `disassemblies` shares demand that many of the disassembly;
 * the
 * `reuses` shares credit the assembly's production and demand the reuse stage's processes.
 * Percentages are the lines' amounts. They should sum to 100 (warned otherwise).
 * Each line is one demand of `out` (a waste scenario and a reuse in a part column of their own),
 * so Analyze has one column per line (B7-XP).
 */
export function applyDisposalScenario(
  ctx: StageContext,
  stage: ProductStage,
  library: string,
  disposed: Disposed,
  compositions: CompositionCache,
  out: DemandSet,
): void {
  const item = stage.products[0]?.name ?? 'Disposal scenario';
  const owner: Owner = { library, parameters: stage.parameters, item };
  let sum = 0;
  const share = (line: StageLine): number | undefined => {
    const p = ctx.number(owner, line.amount, `Percentage of ${line.name}`, line.uncertainty);
    if (p !== undefined) sum += p;
    return p;
  };
  const composition = (): Composition =>
    scaleComposition(compositions.ofProduct(disposed.assembly, item), disposed.count);

  for (const line of linesOf(stage, 'wasteScenarios')) {
    const p = share(line);
    if (p === undefined) continue;
    applyEndOfLife(ctx, line.name, library, scaleComposition(composition(), p / 100), out, item);
  }
  for (const line of linesOf(stage, 'disassemblies')) {
    const p = share(line);
    if (p === undefined) continue;
    const info = ctx.input.resolve(line.name, library);
    if (!info) ctx.unresolved(`No disassembly "${line.name}"`, line.name, library, item);
    else out.line(info, (disposed.count * p) / 100);
  }
  for (const line of linesOf(stage, 'reuses')) {
    const p = share(line);
    if (p === undefined) continue;
    const info = ctx.input.resolve(line.name, library);
    if (!info) {
      ctx.unresolved(`No reuse stage "${line.name}"`, line.name, library, item);
      continue;
    }
    // One part column per reuse line, per reused product: the credit and the reuse stage together,
    // in one column (B7-XP). Reuse is closed-loop: x % reused means x % less
    // production of the assembly.
    const reused = out.part(
      {
        product: info.product,
        library: info.library,
        processName: info.product,
        unit: info.unit,
        categoryType: 'Reuse',
        productStage: true,
      },
      (disposed.count * p) / 100,
    );
    reused.add(disposed.assembly, -1);
    reused.add(info, 1);
  }
  if (!isHundredPercent(sum)) {
    ctx.warn(
      `Disposal scenario "${item}": waste scenarios, disassemblies and reuses sum to ${sum} %, not 100; used as entered`,
      item,
    );
  }
}

/**
 * Disassembly of `disposed` (B7-XP): a line names no sub-assembly, so each `disposalScenarios` line
 * (name = disposal scenario, amount = %) is read as "this share of the sub-assembly that disposal
 * scenario's reference assembly names, as many of them as the disassembled assembly contains, goes
 * to that disposal scenario". What is not separated goes to the `wasteScenarios` lines (percentages
 * of the remainder). Each line is one demand of `out`: a disposal scenario in a part column per
 * separated sub-assembly.
 */
export function applyDisassembly(
  ctx: StageContext,
  stage: ProductStage,
  library: string,
  disposed: Disposed,
  compositions: CompositionCache,
  out: DemandSet,
  referenceAssemblyOf: (disposal: ProductInfo) => ProductInfo | undefined,
): void {
  const item = stage.products[0]?.name ?? 'Disassembly';
  const owner: Owner = { library, parameters: stage.parameters, item };
  const whole = scaleComposition(compositions.ofProduct(disposed.assembly, item), disposed.count);
  const taken: Composition[] = [];

  for (const line of linesOf(stage, 'disposalScenarios')) {
    const p = ctx.number(owner, line.amount, `Percentage of ${line.name}`, line.uncertainty);
    if (p === undefined) continue;
    const disposalInfo = ctx.input.resolve(line.name, library);
    const disposalStage = disposalInfo && ctx.stageOf(disposalInfo);
    if (!disposalInfo) {
      ctx.unresolved(`No disposal scenario "${line.name}"`, line.name, library, item);
      continue;
    }
    if (!disposalStage) {
      ctx.error(`No disposal scenario "${line.name}"`, item);
      continue;
    }
    const sub = referenceAssemblyOf(disposalInfo);
    if (!sub) {
      ctx.error(`Disposal scenario "${line.name}" has no reference assembly`, item);
      continue;
    }
    const per = compositions.countOf(disposed.assembly, sub);
    if (per === 0) {
      ctx.warn(`"${disposed.assembly.product}" contains no "${sub.product}" to disassemble`, item);
      continue;
    }
    const count = (disposed.count * per * p) / 100;
    taken.push(scaleComposition(compositions.ofProduct(sub, item), count));
    // One part column per line, per separated sub-assembly.
    const part = out.part(
      {
        product: disposalInfo.product,
        library: disposalInfo.library,
        processName: disposalInfo.product,
        unit: sub.unit,
        categoryType: 'Disposal scenario',
        productStage: true,
      },
      count,
    );
    applyDisposalScenario(
      ctx,
      disposalStage,
      disposalInfo.library,
      { assembly: sub, count: 1 },
      compositions,
      part,
    );
  }

  const rest = subtractComposition(whole, mergeComposition(taken.flat()));
  const remainder = linesOf(stage, 'wasteScenarios');
  let sum = 0;
  for (const line of remainder) {
    const p = ctx.number(owner, line.amount, `Percentage of ${line.name}`, line.uncertainty);
    if (p === undefined) continue;
    sum += p;
    applyEndOfLife(ctx, line.name, library, scaleComposition(rest, p / 100), out, item);
  }
  if (!isHundredPercent(sum)) {
    ctx.warn(
      `Disassembly "${item}": the remaining waste scenarios sum to ${sum} %, not 100; used as entered`,
      item,
    );
  }
}
