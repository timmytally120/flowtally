import type { Compartment } from './compartments';

/** A row of the Units table. `factor` converts one of this unit into `referenceUnit`. */
export interface Unit {
  readonly name: string;
  readonly factor: number;
  readonly referenceUnit: string;
  readonly quantity: string;
  /** Flags of the units table; nothing in the calculation reads them. */
  readonly metric: boolean;
  readonly calculate: boolean;
  readonly edit: boolean;
}

export interface Quantity {
  readonly name: string;
  readonly hasDimension: boolean;
}

/** A substance in one compartment; region-suffixed names are separate substances. */
export interface Substance {
  readonly name: string;
  readonly compartment: Compartment;
  readonly unit: string;
  readonly cas?: string;
  readonly comment?: string;
}

/**
 * Where an elementary flow came from in an open format: its UUID and its context as published (e.g.
 * `Elementary flows/emission/air`). Data entered in the app has none; mapping rules match on these.
 */
export interface FlowRef {
  readonly uuid?: string;
  readonly context?: string;
}

/**
 * Elementary-flow master data from an open format (one per UUID). `compartment` and
 * `subCompartment` come from the context through the context crosswalk (`mapping/contexts.ts`);
 * `compartment` is undefined when the context isn't recognised.
 */
export interface ElementaryFlow {
  readonly uuid: string;
  readonly name: string;
  readonly compartment?: Compartment;
  /** The native sub-compartment path; `(unspecified)` when none. */
  readonly subCompartment: string;
  /** The context as published, segments joined with `/`. */
  readonly context: string;
  /** Name of the flow's reference unit. */
  readonly unit: string;
  readonly cas?: string;
  readonly formula?: string;
  readonly synonyms: readonly string[];
  /** The flow list the context style points to (`FEDEFL`, `openLCA`, `ILCD`, `ecoinvent`, …), if known. */
  readonly list?: string;
}

/** A waste type and the treatment processes the Waste types export lists for it. */
export interface WasteType {
  readonly name: string;
  readonly treatments: readonly WasteTreatmentRef[];
}

export interface WasteTreatmentRef {
  readonly product: string;
  readonly library: string;
  /** Category leaf, e.g. `Market` or `Transformation`. */
  readonly category: string;
}

/** Waste type values with special meaning in product and waste-output rows. */
export const WASTE_TYPE_NOT_DEFINED = 'not defined';
export const WASTE_TYPE_ALL = 'All waste types';
/** What a waste scenario's own waste counts as when the scenario has no specific type. */
export const WASTE_TYPE_OTHERS = 'Others';
