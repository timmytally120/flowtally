import type { Method, NwSet } from '../../model';
import type { Csc } from '../solver/types';
import type { FlowKey } from '../types';

export interface Indicator {
  readonly name: string;
  readonly unit: string;
}

/**
 * A method prepared for one calculation: CFs per reference unit, indexed for lookup, plus the
 * chosen normalisation-weighting set.
 */
export interface CompiledMethod {
  readonly method: Method;
  /** Absent when the setup names no NW set or the method has none. */
  readonly nwSet?: NwSet;
  readonly impactCategories: readonly Indicator[];
  /** Empty unless the method uses damage assessment. */
  readonly damageCategories: readonly Indicator[];
  /**
   * The rows of the normalisation and weighting results: damage categories when damage is used,
   * else impact categories. Empty when the method uses neither step.
   */
  readonly nwCategories: readonly Indicator[];
  /** Unit of weighted results and the single score, e.g. `Pt`. */
  readonly weightingUnit?: string;
  /**
   * CFs of one flow per impact category (in category order), per reference unit of the flow. Per
   * category: exact (substance, compartment, sub-compartment) first, else the same compartment's
   * `(unspecified)`, else 0. An explicit row, zero included, always wins over the fallback.
   * Undefined when no category has a CF for the flow (a "Checks" entry).
   */
  factorsFor(flow: FlowKey): Float64Array | undefined;
  /** Damage → normalisation → weighting → single score from impact-category results. */
  assess(characterization: Float64Array): ImpactSteps;
}

/** Results of every step the method uses; steps it doesn't use are absent. */
export interface ImpactSteps {
  /** Per impact category. */
  readonly characterization: Float64Array;
  /** Per damage category. */
  readonly damage?: Float64Array;
  /** Per `nwCategories` entry (dimensionless). */
  readonly normalization?: Float64Array;
  /** Per `nwCategories` entry, in `weightingUnit`. */
  readonly weighting?: Float64Array;
  /** Sum of the weighting results (the `Total` row), when addition is used. */
  readonly singleScore?: number;
}

/** C: impact categories × flows, with the flows no category characterises. */
export interface CharacterizationMatrix {
  readonly matrix: Csc;
  /** Indices into the flow list. */
  readonly missing: readonly number[];
}
