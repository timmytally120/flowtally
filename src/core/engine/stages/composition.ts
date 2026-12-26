import type { ProductInfo } from './types';
import type { ProductStage, StageLine } from '../../model';
import { unitMismatch, type Heard, type Owner, type StageContext } from './context';

/** One material of a composition: the material product, its waste type and its mass in kg. */
export interface MaterialEntry {
  readonly product: string;
  readonly library: string;
  readonly wasteType: string;
  readonly mass: number;
}

/** Why a part measured in anything but mass is missing from a composition (fixture B28). */
export const notByMass = (line: Pick<StageLine, 'name' | 'unit'>): string =>
  `Material "${line.name}" is in ${line.unit}, not a mass unit, so no waste scenario can treat it: ` +
  'only its production is counted';

export type Composition = readonly MaterialEntry[];

export function scaleComposition(c: Composition, factor: number): Composition {
  return c.map((e) => ({ ...e, mass: e.mass * factor }));
}

export function totalMass(c: Composition): number {
  return c.reduce((s, e) => s + e.mass, 0);
}

/** Sums entries of the same material and waste type. */
export function mergeComposition(entries: Iterable<MaterialEntry>): Composition {
  const map = new Map<string, MaterialEntry>();
  for (const e of entries) {
    const id = `${e.library}\u0000${e.product}\u0000${e.wasteType}`;
    const cur = map.get(id);
    map.set(id, cur ? { ...cur, mass: cur.mass + e.mass } : e);
  }
  return [...map.values()];
}

/** Composition minus `taken`, floored at 0 per material (what a disassembly leaves behind). */
export function subtractComposition(c: Composition, taken: Composition): Composition {
  const t = new Map<string, number>();
  for (const e of taken) {
    const id = `${e.library}\u0000${e.product}\u0000${e.wasteType}`;
    t.set(id, (t.get(id) ?? 0) + e.mass);
  }
  return c
    .map((e) => {
      const id = `${e.library}\u0000${e.product}\u0000${e.wasteType}`;
      return { ...e, mass: Math.max(0, e.mass - (t.get(id) ?? 0)) };
    })
    .filter((e) => e.mass > 0);
}

/**
 * Composition of one reference unit of an assembly: every material line with a
 * Mass unit, multiplied out through sub-assemblies; a line in another unit is left out with a
 * warning. Memoised per assembly, with its errors, those warnings and its materials without
 * a waste type: every column that uses the composition gets them. A cycle between
 * assemblies is reported and cut.
 */
export class CompositionCache {
  private readonly memo = new Map<string, { readonly value: Composition; readonly heard: Heard }>();
  private readonly stack: string[] = [];

  constructor(private readonly ctx: StageContext) {}

  /** Composition of one reference unit of a resolved product (assembly or plain material). */
  ofProduct(info: ProductInfo, item: string): Composition {
    if (info.kind === 'stage') return this.ofAssembly(info);
    if (info.kind === 'process') {
      const unit = this.ctx.input.model.units.get(info.unit);
      if (info.unit === 'kg' || unit?.quantity === 'Mass') {
        this.ctx.noteUntyped(info, item);
        return [
          {
            product: info.product,
            library: info.library,
            wasteType: info.wasteType ?? 'not defined',
            mass: 1,
          },
        ];
      }
      this.ctx.warnColumn(
        `"${info.product}" is not a mass product, so no waste scenario can treat it: only its ` +
          'production is counted',
        item,
      );
      return [];
    }
    this.ctx.error(`"${info.product}" has no material composition`, item);
    return [];
  }

  private ofAssembly(info: ProductInfo): Composition {
    const key = `${info.library}\u0000${info.product}`;
    const hit = this.memo.get(key);
    if (hit) {
      this.ctx.repeat(hit.heard);
      return hit.value;
    }
    if (this.stack.includes(key)) {
      this.ctx.error(
        `Assembly "${info.product}" contains itself (${[...this.stack.map((k) => k.split('\u0000')[1]), info.product].join(' → ')})`,
        info.product,
      );
      return [];
    }
    const stage = this.ctx.stageOf(info);
    if (!stage) return [];
    if (stage.stageType !== 'assembly') {
      this.ctx.warn(
        `"${info.product}" is a ${stage.stageType}, not an assembly: no composition`,
        info.product,
      );
      return [];
    }
    this.stack.push(key);
    const result = this.ctx.capture(() => this.multiplyOut(info, stage));
    this.stack.pop();
    this.memo.set(key, result);
    return result.value;
  }

  private multiplyOut(info: ProductInfo, stage: ProductStage): Composition {
    const { ctx } = this;
    const amount = ctx.productAmount(stage, info.library);
    const owner: Owner = {
      library: info.library,
      parameters: stage.parameters,
      item: info.product,
    };
    const entries: MaterialEntry[] = [];
    if (amount !== undefined) {
      for (const line of stage.lines) {
        if (line.section !== 'materialsAssemblies') continue;
        const q = ctx.quantity(owner, line, line.name);
        const child = ctx.input.resolve(line.name, info.library);
        if (!q || !child) {
          if (q) {
            ctx.unresolved(
              `No process or stage provides "${line.name}"`,
              line.name,
              info.library,
              info.product,
            );
          }
          continue;
        }
        if (child.kind === 'stage') {
          if (child.unit !== q.unit) {
            ctx.error(unitMismatch(line, q.unit, child.unit), info.product);
            continue;
          }
          entries.push(...scaleComposition(this.ofAssembly(child), q.value / amount));
        } else if (child.kind === 'process') {
          const u = ctx.input.model.units.get(line.unit);
          if (u?.quantity !== 'Mass') {
            ctx.warnColumn(notByMass(line), info.product);
            continue;
          }
          if (q.value !== 0) ctx.noteUntyped(child, info.product);
          entries.push({
            product: child.product,
            library: child.library,
            wasteType: child.wasteType ?? 'not defined',
            mass: q.value / amount,
          });
        } else {
          ctx.error(`"${line.name}" is a waste output, not a material`, info.product);
        }
      }
    }
    return mergeComposition(entries);
  }

  /**
   * How many reference units of assembly `target` one reference unit of `info` contains, counting
   * through sub-assemblies (used by disassemblies to know how many of a sub-assembly exist).
   */
  countOf(info: ProductInfo, target: ProductInfo, visiting: string[] = []): number {
    const key = `${info.library}\u0000${info.product}`;
    if (visiting.includes(key)) return 0;
    const stage = this.ctx.stageOf(info);
    if (!stage) return 0;
    const amount = this.ctx.productAmount(stage, info.library);
    if (amount === undefined) return 0;
    const owner: Owner = {
      library: info.library,
      parameters: stage.parameters,
      item: info.product,
    };
    let n = 0;
    for (const line of stage.lines) {
      if (line.section !== 'materialsAssemblies') continue;
      const child = this.ctx.input.resolve(line.name, info.library);
      if (child?.kind !== 'stage') continue;
      const q = this.ctx.quantity(owner, line, line.name);
      if (!q) continue;
      const per =
        child.library === target.library && child.product === target.product
          ? 1
          : this.countOf(child, target, [...visiting, key]);
      n += (q.value / amount) * per;
    }
    return n;
  }
}
