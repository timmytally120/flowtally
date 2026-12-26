import type { Amount, Uncertainty } from './common';
import type { Compartment } from './compartments';
import type { FlowRef } from './reference';

export type ProcessKind = 'unit' | 'system';

/** `Category type` values seen in exports; others are kept verbatim. */
export const CATEGORY_TYPES = [
  'Material',
  'Energy',
  'Processing',
  'Transport',
  'Use',
  'Waste scenario',
  'Waste treatment',
] as const;

/** Technosphere input sections, plus avoided products (credited outputs). */
export type TechnosphereSection =
  'avoidedProducts' | 'materialsFuels' | 'electricityHeat' | 'wasteToTreatment';

export type ElementarySection =
  | 'resources'
  | 'emissionsToAir'
  | 'emissionsToWater'
  | 'emissionsToSoil'
  | 'finalWasteFlows'
  | 'nonMaterialEmissions'
  | 'socialIssues'
  | 'economicIssues';

/** The compartment of each elementary section. */
export const SECTION_COMPARTMENT: Readonly<Record<ElementarySection, Compartment>> = {
  resources: 'raw',
  emissionsToAir: 'air',
  emissionsToWater: 'water',
  emissionsToSoil: 'soil',
  finalWasteFlows: 'waste',
  nonMaterialEmissions: 'non-material',
  socialIssues: 'social',
  economicIssues: 'economic',
};

/** The elementary section that holds each compartment (the inverse of `SECTION_COMPARTMENT`). */
export const COMPARTMENT_SECTION: Readonly<Record<Compartment, ElementarySection>> = {
  raw: 'resources',
  air: 'emissionsToAir',
  water: 'emissionsToWater',
  soil: 'emissionsToSoil',
  waste: 'finalWasteFlows',
  'non-material': 'nonMaterialEmissions',
  social: 'socialIssues',
  economic: 'economicIssues',
};

/** A row of `Products`. Linking uses the product name, not the process name. */
export interface ProductOutput {
  readonly name: string;
  readonly amount: Amount;
  readonly unit: string;
  /** Allocation percentage (0-100). */
  readonly allocation: Amount;
  readonly wasteType: string;
  readonly category: string;
  readonly comment?: string;
}

/** The single row of a `Waste treatment` or `Waste scenario` section. */
export interface WasteOutput {
  readonly kind: 'treatment' | 'scenario';
  readonly name: string;
  readonly amount: Amount;
  readonly unit: string;
  readonly wasteType: string;
  readonly category: string;
  readonly comment?: string;
}

export interface TechnosphereExchange {
  readonly section: TechnosphereSection;
  /** Product name of the supplying process (or product stage). */
  readonly name: string;
  readonly amount: Amount;
  readonly unit: string;
  readonly uncertainty?: Uncertainty;
  readonly comment?: string;
  /**
   * Identifier of the supplying process, when the format names one (openLCA `defaultProvider`).
   * Linking tries it first, then the product name.
   */
  readonly provider?: string;
}

export interface ElementaryExchange {
  readonly section: ElementarySection;
  readonly substance: string;
  /** Always explicit: blank in the file becomes `(unspecified)`. */
  readonly subCompartment: string;
  readonly amount: Amount;
  readonly unit: string;
  readonly uncertainty?: Uncertainty;
  readonly comment?: string;
  /** Open formats: the flow's UUID and published context. */
  readonly flow?: FlowRef;
}

/** A row of `Separated waste` or `Remaining waste` (waste scenarios only). */
export interface WasteFraction {
  readonly section: 'separatedWaste' | 'remainingWaste';
  readonly destination: string;
  /** Blank in `Remaining waste`. */
  readonly wasteType?: string;
  readonly percentage: Amount;
  readonly comment?: string;
}

export type ParameterScope = 'process' | 'project' | 'database';

export interface InputParameter {
  readonly kind: 'input';
  readonly scope: ParameterScope;
  readonly name: string;
  readonly value: number;
  readonly uncertainty?: Uncertainty;
  readonly hidden: boolean;
  readonly comment?: string;
}

export interface CalculatedParameter {
  readonly kind: 'calculated';
  readonly scope: ParameterScope;
  readonly name: string;
  readonly expression: string;
  readonly comment?: string;
}

export type Parameter = InputParameter | CalculatedParameter;

/** An entry of `External documents` or `Literature references`. */
export interface DocumentRef {
  readonly name: string;
  readonly comment?: string;
}

export interface Process {
  readonly kind: ProcessKind;
  readonly categoryType: string;
  readonly identifier?: string;
  /** Documentation name only (`Process name`). */
  readonly name: string;
  readonly infrastructure: boolean;
  /** Other single-value documentation sections by label (Status, Geography, Comment, …). */
  readonly metadata: Readonly<Record<string, string>>;
  readonly externalDocuments: readonly DocumentRef[];
  readonly literatureReferences: readonly DocumentRef[];
  readonly products: readonly ProductOutput[];
  readonly wasteOutput?: WasteOutput;
  readonly technosphere: readonly TechnosphereExchange[];
  readonly elementary: readonly ElementaryExchange[];
  readonly wasteFractions: readonly WasteFraction[];
  readonly parameters: readonly Parameter[];
}

export type StageType = 'assembly' | 'life cycle' | 'disposal scenario' | 'disassembly' | 'reuse';

/** Sections of a product stage that hold stage lines. */
export type StageSection =
  | 'materialsAssemblies'
  | 'processes'
  | 'assembly'
  | 'referenceAssembly'
  | 'wasteOrDisposalScenario'
  | 'wasteScenarios'
  | 'disassemblies'
  | 'disposalScenarios'
  | 'reuses'
  | 'additionalLifeCycles';

export interface StageProduct {
  readonly name: string;
  readonly amount: Amount;
  readonly unit: string;
  readonly category: string;
  readonly comment?: string;
}

export interface StageLine {
  readonly section: StageSection;
  readonly name: string;
  readonly amount: Amount;
  readonly unit: string;
  readonly uncertainty?: Uncertainty;
  readonly comment?: string;
}

export interface ProductStage {
  readonly stageType: StageType;
  readonly status?: string;
  readonly products: readonly StageProduct[];
  readonly lines: readonly StageLine[];
  readonly parameters: readonly Parameter[];
  /**
   * Marked stage types whose rules were not settled yet. No longer set or shown; kept for the
   * stored column.
   */
  readonly unverified: boolean;
}
