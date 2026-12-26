import type { Amount, Parameter, Process, ProductStage, Uncertainty } from '../../model';
import { WASTE_TYPE_NOT_DEFINED } from '../../model/reference';
import type { ParameterScope } from '../expressions/types';
import type { EngineDiagnostic } from '../types';
import {
  partKey,
  type Demand,
  type ProductInfo,
  type StageCompileInput,
  type StageDiagnostic,
  type UntypedMaterial,
} from './types';

/** Where an amount is written: its library, its parameters and a label for diagnostics. */
export interface Owner {
  readonly library: string;
  readonly parameters: readonly Parameter[];
  readonly item: string;
}

/** A stage line or exchange with a name, amount and unit. */
export interface NamedAmount {
  readonly name: string;
  readonly amount: Amount;
  readonly unit: string;
  readonly uncertainty?: Uncertainty;
}

/** Key of the virtual column behind a product, if it has one (stages and waste scenarios). */
export function virtualKeyOf(info: ProductInfo): string | undefined {
  if (info.kind === 'stage') return `stage:${info.library}:${info.product}`;
  if (info.kind === 'wasteScenario') return `waste-scenario:${info.library}:${info.product}`;
  return undefined;
}

/** A part column being collected (see `DemandSet.part`). */
export interface PartSpec {
  readonly product: string;
  readonly library: string;
  readonly processName: string;
  /** Reference unit the parent demands it in. */
  readonly unit: string;
  readonly categoryType: string;
  readonly productStage: boolean;
}

/** A part column of a set, with its key under the set's own column. */
export interface PartColumn extends PartSpec {
  readonly key: string;
  readonly set: DemandSet;
}

interface Entry {
  product: string;
  library: string;
  amount: number;
  key: string | undefined;
  column?: string;
  /** Index into `parts` for a part column. */
  part?: number;
}

/**
 * Demands collected for one column. Amounts routed to the same provider are summed (so credits can
 * net out); a stage's own lines stay one demand each (`line`), so two lines from the same
 * provider are two columns in Analyze (B11). A part (`part`) is a column of its own,
 * demanded only by this one.
 */
export class DemandSet {
  private readonly map = new Map<string, Entry>();
  private readonly parts: (PartSpec & { set: DemandSet })[] = [];
  private lines = 0;

  add(info: ProductInfo, amount: number): void {
    const id = `${info.library}\u0000${info.product}`;
    const cur = this.map.get(id);
    if (cur) cur.amount += amount;
    else
      this.map.set(id, {
        product: info.product,
        library: info.library,
        amount,
        key: virtualKeyOf(info),
      });
  }

  /** One demand of its own, never summed with another (a stage line). */
  line(info: ProductInfo, amount: number): void {
    this.map.set(`line\u0000${this.lines++}`, {
      product: info.product,
      library: info.library,
      amount,
      key: virtualKeyOf(info),
    });
  }

  /** A demand on a virtual column reached only by its key (a life cycle's end of life). */
  column(key: string, product: string, library: string, amount: number): void {
    this.map.set(`column\u0000${key}`, { product, library, amount, key, column: key });
  }

  /**
   * A part column of its own (a disposal scenario's or disassembly's line, a waste scenario applied
   * here), demanded `amount` times in `spec.unit`. Its demands, per one unit, go into the set
   * returned.
   */
  part(spec: PartSpec, amount: number): DemandSet {
    const set = new DemandSet();
    const index = this.parts.length;
    this.parts.push({ ...spec, set });
    this.map.set(`part\u0000${index}`, {
      product: spec.product,
      library: spec.library,
      amount,
      key: undefined,
      part: index,
    });
    return set;
  }

  /** The demands, in the order they were added; `ownKey` is this set's column key. */
  demands(ownKey: string): Demand[] {
    return [...this.map.values()].map(({ product, library, amount, column, part }) => {
      const c = part !== undefined ? partKey(ownKey, part) : column;
      return { product, library, amount, ...(c !== undefined && { column: c }) };
    });
  }

  /** The part columns, keyed under `ownKey`. */
  partColumns(ownKey: string): PartColumn[] {
    return this.parts.map((p, i) => ({ ...p, key: partKey(ownKey, i) }));
  }

  /** Keys of the virtual columns this set demands (for cycle detection). */
  virtualTargets(ownKey: string): string[] {
    return [...this.map.values()].flatMap((d) =>
      d.part !== undefined ? [partKey(ownKey, d.part)] : d.key !== undefined ? [d.key] : [],
    );
  }
}

export const unitMismatch = (line: NamedAmount, refUnit: string, providerUnit: string): string =>
  `"${line.name}" is in ${line.unit} (${refUnit}) but its provider's product is in ${providerUnit}`;

const hasWasteType = (wasteType = ''): boolean =>
  !['', WASTE_TYPE_NOT_DEFINED].includes(wasteType.trim().toLowerCase());

/** What `StageContext.capture` heard for a column. */
export interface Heard {
  readonly diagnostics: readonly EngineDiagnostic[];
  readonly untyped: readonly UntypedMaterial[];
}

/** Shared state of one `compileStages` call: input, diagnostics and caches. */
export class StageContext {
  readonly diagnostics: StageDiagnostic[] = [];
  readonly untypedMaterials: (UntypedMaterial & { readonly column: string })[] = [];
  /**
   * Key of the column being compiled: errors belong to it. A stage applied inside another
   * one is compiled again there, so its errors reach every column that uses it.
   */
  column: string | undefined;
  private readonly seen = new Set<string>();
  /** What `capture` calls under way heard (errors, warnings and notes of a column), innermost last. */
  private readonly captures: {
    readonly diagnostics: EngineDiagnostic[];
    readonly untyped: UntypedMaterial[];
  }[] = [];
  /** A scope, or why it can't be made. */
  private readonly scopes = new Map<
    readonly Parameter[],
    Map<string, ParameterScope | { readonly failed: string }>
  >();

  constructor(readonly input: StageCompileInput) {}

  /** Keeps an error, or a warning that belongs to a column, once per column; other warnings once. */
  private report(d: EngineDiagnostic, ofColumn = d.severity === 'error'): void {
    const column = ofColumn ? this.column : undefined;
    if (ofColumn) for (const heard of this.captures) heard.diagnostics.push(d);
    const id = [d.severity, column, d.item, d.message].join('\u0000');
    if (this.seen.has(id)) return;
    this.seen.add(id);
    this.diagnostics.push({ ...d, ...(column !== undefined && { column }) });
  }
  error(message: string, item?: string): void {
    this.report({ severity: 'error', code: 'stage', message, ...(item !== undefined && { item }) });
  }
  warn(message: string, item?: string): void {
    this.report({
      severity: 'warning',
      code: 'stage',
      message,
      ...(item !== undefined && { item }),
    });
  }
  /** A warning only for the calculations that reach the column being compiled. */
  warnColumn(message: string, item: string): void {
    this.report({ severity: 'warning', code: 'stage', message, item }, true);
  }
  /** Notes a material without a waste type, for the calculations that reach the column being compiled. */
  noteUntyped(info: ProductInfo, usedIn: string): void {
    if (info.kind !== 'process' || hasWasteType(info.wasteType)) return;
    this.listUntyped({ material: info.product, library: info.library, usedIn });
  }
  private listUntyped(m: UntypedMaterial): void {
    for (const heard of this.captures) heard.untyped.push(m);
    const { column } = this;
    const id = ['untyped', column, m.library, m.material, m.usedIn].join('\u0000');
    if (column === undefined || this.seen.has(id)) return;
    this.seen.add(id);
    this.untypedMaterials.push({ ...m, column });
  }
  /** Reports that `resolve(name, library)` found nothing: `message`, or that several match. */
  unresolved(message: string, name: string, library: string, item: string): void {
    const several = this.input.ambiguity(name, library);
    this.report(
      several !== undefined
        ? { severity: 'error', code: 'ambiguous-provider', message: several, item }
        : { severity: 'error', code: 'missing-provider', message, item, product: name },
    );
  }

  /** Runs `fn` and also returns what it reported for this column, for a cache to `repeat` on a later hit. */
  capture<T>(fn: () => T): { readonly value: T; readonly heard: Heard } {
    const heard = { diagnostics: [], untyped: [] };
    this.captures.push(heard);
    try {
      return { value: fn(), heard };
    } finally {
      this.captures.pop();
    }
  }
  /** Reports what was captured again, for the column being compiled now. */
  repeat(heard: Heard): void {
    for (const d of heard.diagnostics) this.report(d, true);
    for (const m of heard.untyped) this.listUntyped(m);
  }

  /** The product stage behind a resolved product, with its library. */
  stageOf(info: ProductInfo): ProductStage | undefined {
    if (info.kind !== 'stage') return undefined;
    return this.input.model.libraries
      .find((l) => l.name === info.library)
      ?.stages.find((s) => s.products[0]?.name === info.product);
  }

  /** The `Waste scenario` process behind a resolved product. */
  scenarioOf(info: ProductInfo): Process | undefined {
    if (info.kind !== 'wasteScenario') return undefined;
    return this.input.model.libraries
      .find((l) => l.name === info.library)
      ?.processes.find(
        (p) => p.categoryType === 'Waste scenario' && p.wasteOutput?.name === info.product,
      );
  }

  private scope(owner: Owner): ParameterScope | undefined {
    let byLib = this.scopes.get(owner.parameters);
    if (!byLib) {
      byLib = new Map();
      this.scopes.set(owner.parameters, byLib);
    }
    if (!byLib.has(owner.library)) {
      try {
        byLib.set(owner.library, this.input.scopeFor(owner.library, owner.parameters));
      } catch (e) {
        byLib.set(owner.library, { failed: (e as Error).message });
      }
    }
    const scope = byLib.get(owner.library)!;
    if (!('failed' in scope)) return scope;
    this.error(scope.failed, owner.item);
    return undefined;
  }

  /** Evaluates an amount (expression, uncertainty sampling) without unit conversion. */
  number(
    owner: Owner,
    amount: Amount,
    what: string,
    uncertainty?: Uncertainty,
  ): number | undefined {
    const scope = this.scope(owner);
    if (!scope) return undefined;
    try {
      const v = scope.evaluate(amount);
      const { sample } = this.input;
      return sample && uncertainty && uncertainty.distribution !== 'undefined'
        ? sample(v, uncertainty)
        : v;
    } catch (e) {
      this.error(`${what}: ${(e as Error).message}`, owner.item);
      return undefined;
    }
  }

  /** Evaluates an amount and converts it to its reference unit. */
  quantity(
    owner: Owner,
    line: { amount: Amount; unit: string; uncertainty?: Uncertainty },
    what: string,
  ): { value: number; unit: string } | undefined {
    const v = this.number(owner, line.amount, what, line.uncertainty);
    if (v === undefined) return undefined;
    try {
      return this.input.toReference(v, line.unit);
    } catch {
      this.error(`Unknown unit "${line.unit}" (${what})`, owner.item);
      return undefined;
    }
  }

  /**
   * Adds `factor` × the line's amount as a demand on the product it names. The line's unit must
   * match the provider's reference unit. Returns the provider and the line's amount in that unit,
   * so a caller needn't evaluate it again (which would take another random draw).
   */
  demandLine(
    owner: Owner,
    line: NamedAmount,
    factor: number,
    out: DemandSet,
    sign = 1,
    /** A stage line: kept as a demand of its own (see `DemandSet.line`). */
    asLine = false,
  ): { readonly info: ProductInfo; readonly value: number } | undefined {
    const q = this.quantity(owner, line, line.name);
    if (!q) return undefined;
    const info = this.input.resolve(line.name, owner.library);
    if (!info) {
      this.unresolved(
        `No process or stage provides "${line.name}"`,
        line.name,
        owner.library,
        owner.item,
      );
      return undefined;
    }
    if (info.unit !== q.unit) {
      this.error(unitMismatch(line, q.unit, info.unit), owner.item);
      return undefined;
    }
    if (asLine) out.line(info, sign * q.value * factor);
    else out.add(info, sign * q.value * factor);
    return { info, value: q.value };
  }

  /** The reference-unit amount of a stage's first product; undefined (reported) when unusable. */
  productAmount(stage: ProductStage, library: string): number | undefined {
    const p = stage.products[0];
    if (!p) return undefined;
    const owner: Owner = { library, parameters: stage.parameters, item: p.name };
    const q = this.quantity(owner, p, `Amount of ${p.name}`);
    if (!q) return undefined;
    if (!Number.isFinite(q.value) || q.value === 0) {
      this.error('Product amount is 0', p.name);
      return undefined;
    }
    return q.value;
  }
}
