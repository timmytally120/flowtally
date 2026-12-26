import type { Compartment, Severity, Uncertainty } from '../model';

/**
 * An elementary flow of the intervention matrix B: one row per distinct
 * (substance, compartment, sub-compartment, reference unit).
 */
export interface FlowKey {
  readonly substance: string;
  readonly compartment: Compartment;
  /** Always explicit; `(unspecified)` when none was given. */
  readonly subCompartment: string;
  /** Reference unit of the substance's quantity (the B entries are in this unit). */
  readonly unit: string;
}

/** Identity used to merge flows: name and sub-compartment compare case-insensitively. */
export function flowId(f: FlowKey): string {
  return [
    f.compartment,
    f.subCompartment.trim().toLowerCase(),
    f.substance.trim().toLowerCase(),
    f.unit,
  ].join('\t');
}

/** Where a column of A comes from. */
export type ActivitySource =
  /** Product `product` of `model.libraries[library].processes[index]`; -1 is a waste treatment's waste output. */
  | {
      readonly kind: 'process';
      readonly library: number;
      readonly index: number;
      readonly product: number;
    }
  /** A product stage or waste scenario compiled by `stages/` into a virtual column. */
  | { readonly kind: 'virtual'; readonly key: string };

/** One column of A (and of B): a (process, product) pair or a compiled product stage. */
export interface Activity {
  readonly source: ActivitySource;
  /** The product name: what result columns and contribution rows show. */
  readonly product: string;
  /** Owning library (the "Project" column). */
  readonly library: string;
  /** Documentation name of the process, or the stage's product name. */
  readonly processName: string;
  /** The process's identifier (open formats: its UUID), which `TechnosphereExchange.provider` names. */
  readonly processId?: string;
  /** Reference unit of the product; every A entry on this activity's row is in this unit. */
  readonly unit: string;
  readonly infrastructure: boolean;
  readonly categoryType: string;
  /**
   * False for a column no name links to (a life cycle's end of life or a part column, reached by
   * its key).
   */
  readonly linkable?: false;
  /**
   * A product stage, or an end of life or part column that applies one (a disposal scenario, a
   * reuse); see `isProductStage`.
   */
  readonly productStage?: true;
}

/**
 * A compiled product stage (assembly, life cycle, …), or an end of life or part column applying a
 * disposal scenario or reuse; not a process or a waste scenario. It has no Analyze column
 * of its own and no process contribution row (B10, B11, B7-XP).
 */
export const isProductStage = (a: Activity): boolean =>
  a.source.kind === 'virtual' && (a.productStage === true || a.source.key.startsWith('stage:'));

export type EngineDiagnosticCode =
  /** A technosphere input or demand names a product nobody provides. */
  | 'missing-provider'
  /** Several providers match and the library preference can't decide. */
  | 'ambiguous-provider'
  /** A unit missing from the Units table. */
  | 'unknown-unit'
  /** An input's unit has a different quantity from its provider's product. */
  | 'unit-mismatch'
  /** A process's allocation percentages don't sum to 100. */
  | 'allocation-sum'
  /** A product with amount 0 can't be normalised to a column. */
  | 'zero-product-amount'
  /** An expression or parameter that can't be evaluated. */
  | 'expression'
  /** The technology matrix is singular. */
  | 'singular'
  /** A loop uses up as much as it makes or more, so an iterative calculation can't converge (B17). */
  | 'loop-not-converging'
  /** A process uses more of its own product than it makes, so its results are negative (B17). */
  | 'self-use'
  /** A flow that no impact category characterises (the Checks table). */
  | 'missing-cf'
  /** An impact category listed under several damage categories counts only in the last. */
  | 'damage-counted-once'
  /** A method or NW set named by the setup isn't available. */
  | 'missing-method'
  /** The setup names its method without a library, and several libraries have one. */
  | 'ambiguous-method'
  /** A parameter of the setup's parameter sets can't be given a value. */
  | 'parameter-set'
  /** Product stage and waste scenario problems. */
  | 'stage';

/** The list without repeats: several columns can have the same error. */
export function uniqueDiagnostics(list: Iterable<EngineDiagnostic>): EngineDiagnostic[] {
  const byId = new Map<string, EngineDiagnostic>();
  for (const d of list) {
    const id = [d.severity, d.code, d.item, d.message].join('\u0000');
    if (!byId.has(id)) byId.set(id, d);
  }
  return [...byId.values()];
}

export interface EngineDiagnostic {
  readonly severity: Severity;
  readonly code: EngineDiagnosticCode;
  readonly message: string;
  /** The process, stage or flow the problem belongs to. */
  readonly item?: string;
  /** `missing-provider`: the product name nothing loaded provides (for hints). */
  readonly product?: string;
}

/** Thrown when a calculation can't proceed; carries every diagnostic collected so far. */
export class EngineError extends Error {
  constructor(
    message: string,
    readonly diagnostics: readonly EngineDiagnostic[],
  ) {
    super(message);
    this.name = 'EngineError';
  }
}

/**
 * Draws one value for an uncertain amount (Monte Carlo). `value` is the deterministic amount in
 * the unit it was written in; the result is in the same unit. Without a sampler, amounts are used
 * as they are.
 */
export type Sampler = (value: number, uncertainty: Uncertainty) => number;
