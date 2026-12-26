/** A number, or an expression over parameters kept exactly as written (evaluated when calculating). */
export type Amount = number | string;

export type Distribution = 'undefined' | 'lognormal' | 'normal' | 'triangle' | 'uniform';

/**
 * Uncertainty: the first slot, then min and max.
 * The first slot is SD² for lognormal (squared geometric SD) and the value as entered
 * in the UI for normal; it is kept as is and only converted on export.
 */
export interface Uncertainty {
  readonly distribution: Distribution;
  readonly sd2?: number;
  readonly min?: number;
  readonly max?: number;
}

/** A namespace that owns processes, product stages and methods. */
export interface Library {
  readonly name: string;
  /** `project`: user data; `library`: a database, read-only; `aggregated`: aggregated background data. */
  readonly kind: 'project' | 'library' | 'aggregated';
  readonly comment?: string;
}
