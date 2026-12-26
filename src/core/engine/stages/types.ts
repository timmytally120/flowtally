import type { Parameter } from '../../model';
import type { ParameterScope } from '../expressions/types';
import type { LcaModel } from '../model';
import type { EngineDiagnostic, Sampler } from '../types';

/** What a product name resolves to, as seen from one library. */
export interface ProductInfo {
  /** `process`: an ordinary product; `wasteTreatment`: a waste treatment's waste output. */
  readonly kind: 'process' | 'wasteTreatment' | 'wasteScenario' | 'stage';
  readonly product: string;
  readonly library: string;
  /** Reference unit of the product. */
  readonly unit: string;
  readonly categoryType: string;
  /** Waste type of a material product (`not defined` when none). */
  readonly wasteType?: string;
}

/** A demand of a compiled column on a provider, per one reference unit of the column's product. */
export interface Demand {
  readonly product: string;
  /** The provider's library, as resolved. */
  readonly library: string;
  /** In the provider's reference unit. Positive consumes; negative credits (e.g. reuse). */
  readonly amount: number;
  /**
   * Key of the virtual column demanded, for a column that is never linked by name (a life cycle's
   * end of life, `eol:<library>:<life cycle>`, or a part column, `part:…`). Absent: linked by
   * `product` in `library`.
   */
  readonly column?: string;
}

/** Key of a life cycle's end-of-life column (B11). */
export const endOfLifeKey = (library: string, lifeCycle: string): string =>
  `eol:${library}:${lifeCycle}`;

/** Key of the `index`-th part column of the column `parent`. */
export const partKey = (parent: string, index: number): string => `part:${parent}#${index}`;

/**
 * A product stage, or a waste scenario applied to its own waste, compiled into one column of A.
 * It never has elementary flows.
 *
 * A column can have part columns that only it demands (B7-XP): one per line of a disposal scenario
 * or disassembly, and one per waste scenario applied inside another column. They give the Analyze
 * columns (one per line) and its process contribution rows (every waste scenario reached, at 0)
 * without changing any total.
 */
export interface VirtualColumn {
  /**
   * Unique: `stage:<library>:<product>`, `waste-scenario:<library>:<name>`,
   * `eol:<library>:<life cycle>` or `part:<parent key>#<n>`.
   */
  readonly key: string;
  /** Name other processes and stages link to. */
  readonly product: string;
  readonly library: string;
  readonly processName: string;
  /** Reference unit of the product (`p` for assemblies and life cycles, `kg` for waste). */
  readonly unit: string;
  /**
   * `Assembly`, `Life cycle`, `Disposal scenario`, `Disassembly`, `Reuse` or `Waste scenario`; an
   * end of life or part column takes the type of what it applies (`End of life` for a waste
   * treatment named directly).
   */
  readonly categoryType: string;
  readonly demands: readonly Demand[];
  /** False for an end of life or part column: reached only by its key, never by name. */
  readonly linkable?: false;
  /**
   * The column applies a product stage (a stage, or an end of life or part column applying a
   * disposal scenario or reuse): it has no process contribution row (B11, B7-XP).
   */
  readonly productStage: boolean;
}

export interface StageCompileInput {
  readonly model: LcaModel;
  /** Resolves a product name from a library with the engine's linking rule; undefined when none. */
  resolve(name: string, fromLibrary: string): ProductInfo | undefined;
  /** Says which products match when `resolve` finds nothing because several do; else undefined. */
  ambiguity(name: string, fromLibrary: string): string | undefined;
  /** Converts to the reference unit; throws on an unknown unit. */
  toReference(value: number, unit: string): { value: number; unit: string };
  /** Scope for a stage's or waste scenario's amounts: its library's parameters, then its own. */
  scopeFor(library: string, own: readonly Parameter[]): ParameterScope;
  readonly sample?: Sampler;
}

/** A diagnostic of the stage compiler. */
export interface StageDiagnostic extends EngineDiagnostic {
  /**
   * Errors: key of the column that was being compiled, so only calculations that reach that column
   * stop. `item` names where the mistake is written, which can be another stage.
   * Warnings with a column are shown only by calculations that reach it.
   */
  readonly column?: string;
}

export interface StageCompileOutput {
  /**
   * One per product stage in the model, one per `Waste scenario` process, one per life cycle with
   * an end of life line (its `eol:` column) and the part columns of all of these (`part:`).
   */
  readonly columns: readonly VirtualColumn[];
  readonly diagnostics: readonly StageDiagnostic[];
  readonly untypedMaterials: readonly (UntypedMaterial & { readonly column: string })[];
}

/** A material by mass in an assembly whose product has no waste type (B28). */
export interface UntypedMaterial {
  readonly material: string;
  /** The material's library. */
  readonly library: string;
  /** The assembly it is in; a life cycle whose assembly line is the material itself. */
  readonly usedIn: string;
}

/** Implemented in `stages/`. */
export type CompileStages = (input: StageCompileInput) => StageCompileOutput;
