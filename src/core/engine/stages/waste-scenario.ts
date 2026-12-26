import { isHundredPercent, PERCENT_SUM_TOLERANCE, type WasteFraction } from '../../model';
import { WASTE_TYPE_ALL, WASTE_TYPE_NOT_DEFINED, WASTE_TYPE_OTHERS } from '../../model/reference';
import { scaleComposition, totalMass, type Composition, type MaterialEntry } from './composition';
import type { DemandSet, Owner, StageContext } from './context';
import type { ProductInfo } from './types';

const norm = (s: string | undefined): string => (s ?? '').trim().toLowerCase();

/**
 * B6-XP: the separated rows that apply to one material, as levels applied in
 * turn. The rows naming the material product itself take their percentages of its mass; the rows
 * naming its waste type take theirs of what is left; `All waste types` rows take theirs of what is
 * still left (this last level is extrapolated: B6-XP had no such row). Rows of one level add up.
 * Empty levels are left out.
 */
export function separatedLevelsFor<T extends { wasteType?: string | undefined }>(
  rows: readonly T[],
  entry: Pick<MaterialEntry, 'product' | 'wasteType'>,
): T[][] {
  const byMaterial = rows.filter(
    (r) => r.wasteType !== undefined && norm(r.wasteType) === norm(entry.product),
  );
  const byType = rows.filter(
    (r) =>
      r.wasteType !== undefined &&
      norm(r.wasteType) === norm(entry.wasteType) &&
      norm(r.wasteType) !== norm(entry.product) &&
      norm(r.wasteType) !== norm(WASTE_TYPE_ALL),
  );
  const byAll = rows.filter((r) => norm(r.wasteType) === norm(WASTE_TYPE_ALL));
  return [byMaterial, byType, byAll].filter((level) => level.length > 0);
}

interface Evaluated {
  readonly destination: string;
  readonly wasteType: string | undefined;
  readonly percentage: number;
}

function evaluateRows(
  ctx: StageContext,
  owner: Owner,
  rows: readonly WasteFraction[],
): Evaluated[] {
  const out: Evaluated[] = [];
  for (const r of rows) {
    const percentage = ctx.number(owner, r.percentage, `Percentage to ${r.destination}`);
    if (percentage !== undefined)
      out.push({ destination: r.destination, wasteType: r.wasteType, percentage });
  }
  return out;
}

export interface RouteOptions {
  /**
   * Apply a waste scenario straight into `out` (`out` is that scenario's own column: a life
   * cycle's end of life). Otherwise it becomes a part column of `out` named after the scenario, so
   * every waste scenario reached is a column and a process contribution row (B7-XP).
   */
  readonly applyHere?: boolean;
  /** A waste treatment named here is a demand of its own (a disposal or disassembly line). */
  readonly asLine?: boolean;
}

/**
 * Sends material to a destination: a waste treatment (or any mass product) becomes a demand of
 * the mass in kg; a waste scenario is applied to the material (recursion with a cycle guard), in a
 * part column of its own per kg of waste unless `applyHere`.
 */
export function routeToDestination(
  ctx: StageContext,
  destination: string,
  library: string,
  entries: Composition,
  out: DemandSet,
  stack: readonly string[],
  item: string,
  options: RouteOptions = {},
): void {
  const mass = totalMass(entries);
  if (!(mass > 0)) return;
  const info = ctx.input.resolve(destination, library);
  if (!info) {
    ctx.unresolved(
      `No waste treatment or waste scenario provides "${destination}"`,
      destination,
      library,
      item,
    );
    return;
  }
  if (info.kind === 'wasteScenario') {
    if (options.applyHere) return applyWasteScenario(ctx, info, entries, out, stack);
    const part = out.part(
      {
        product: info.product,
        library: info.library,
        processName: ctx.scenarioOf(info)?.name ?? info.product,
        unit: 'kg',
        categoryType: 'Waste scenario',
        productStage: false,
      },
      mass,
    );
    applyWasteScenario(ctx, info, scaleComposition(entries, 1 / mass), part, stack);
  } else if (info.kind === 'wasteTreatment' || info.kind === 'process') {
    if (info.unit !== 'kg') {
      ctx.error(`Destination "${destination}" is in ${info.unit}, not kg`, item);
      return;
    }
    if (options.asLine) out.line(info, mass);
    else out.add(info, mass);
  } else {
    ctx.error(`"${destination}" is a product stage, not a waste destination`, item);
  }
}

/**
 * Applies a waste scenario to a composition: handling inputs scale with the waste mass over the
 * scenario's waste specification; each material is split into a separated fraction and a remainder
 * that goes to the remaining rows.
 */
export function applyWasteScenario(
  ctx: StageContext,
  scenario: ProductInfo,
  composition: Composition,
  out: DemandSet,
  stack: readonly string[] = [],
): void {
  const key = `${scenario.library}\u0000${scenario.product}`;
  if (stack.includes(key)) {
    ctx.error(
      `Waste scenarios form a cycle (${[...stack.map((k) => k.split('\u0000')[1]), scenario.product].join(' → ')})`,
      scenario.product,
    );
    return;
  }
  const process = ctx.scenarioOf(scenario);
  if (!process?.wasteOutput) {
    ctx.error(`Waste scenario "${scenario.product}" not found`, scenario.product);
    return;
  }
  const item = process.name;
  const owner: Owner = { library: scenario.library, parameters: process.parameters, item };
  const nextStack = [...stack, key];
  const mass = totalMass(composition);

  // Handling inputs scale with total waste mass / the scenario's waste specification amount.
  if (process.technosphere.length > 0 && mass > 0) {
    const spec = ctx.quantity(owner, process.wasteOutput, 'Waste specification');
    if (spec && spec.unit !== 'kg') {
      ctx.error(`The waste specification is in ${process.wasteOutput.unit}, not a mass`, item);
    } else if (spec && spec.value === 0) {
      ctx.error('The waste specification amount is 0', item);
    } else if (spec) {
      for (const ex of process.technosphere) {
        ctx.demandLine(
          owner,
          ex,
          mass / spec.value,
          out,
          ex.section === 'avoidedProducts' ? -1 : 1,
        );
      }
    }
  }
  if (process.elementary.length > 0) {
    ctx.warn(
      `Waste scenario "${item}" has elementary flows, which a scenario can't carry: ignored`,
      item,
    );
  }

  const separated = evaluateRows(
    ctx,
    owner,
    process.wasteFractions.filter((r) => r.section === 'separatedWaste'),
  );
  const remaining = evaluateRows(
    ctx,
    owner,
    process.wasteFractions.filter((r) => r.section === 'remainingWaste'),
  );
  // The process editor refuses to save remaining rows that don't sum to 100 % (B6-XP); only an
  // imported file can still carry them.
  const remainingSum = remaining.reduce((s, r) => s + r.percentage, 0);
  if (remaining.length > 0 && !isHundredPercent(remainingSum)) {
    ctx.warn(
      `Remaining waste percentages of "${item}" sum to ${remainingSum}, not 100; used as entered`,
      item,
    );
  }

  const byDestination = new Map<string, MaterialEntry[]>();
  const send = (destination: string, e: MaterialEntry, m: number) => {
    if (!(m > 0)) return;
    const list = byDestination.get(destination) ?? [];
    list.push({ ...e, mass: m });
    byDestination.set(destination, list);
  };
  let unrouted = 0;
  for (const e of composition) {
    // Each level of separated rows takes its share of what the previous levels left.
    let rest = e.mass;
    for (const rows of separatedLevelsFor(separated, e)) {
      const sepSum = rows.reduce((s, r) => s + r.percentage, 0);
      if (sepSum > 100 + PERCENT_SUM_TOLERANCE) {
        ctx.warn(`Separated percentages for "${e.product}" in "${item}" exceed 100 %`, item);
      }
      for (const r of rows) send(r.destination, e, (rest * r.percentage) / 100);
      rest *= 1 - sepSum / 100;
    }
    if (remaining.length === 0) unrouted += Math.max(0, rest);
    for (const r of remaining) send(r.destination, e, (rest * r.percentage) / 100);
  }
  if (unrouted > 0) {
    ctx.warn(
      `Waste scenario "${item}" has no remaining-waste row: ${unrouted} kg is not treated`,
      item,
    );
  }
  for (const [destination, entries] of byDestination) {
    routeToDestination(ctx, destination, scenario.library, entries, out, nextStack, item);
  }
}

/**
 * A waste scenario named by a plain process's "waste to treatment" line. One reference
 * unit (kg) of waste is one material named like the scenario's waste output; its waste type is the
 * scenario's own unless that is `not defined` or `All waste types`, then `Others`.
 */
export function wasteScenarioOwnComposition(
  scenario: ProductInfo,
  wasteType: string | undefined,
): Composition {
  const t = norm(wasteType);
  const type =
    wasteType === undefined || t === norm(WASTE_TYPE_NOT_DEFINED) || t === norm(WASTE_TYPE_ALL)
      ? WASTE_TYPE_OTHERS
      : wasteType;
  return [{ product: scenario.product, library: scenario.library, wasteType: type, mass: 1 }];
}
