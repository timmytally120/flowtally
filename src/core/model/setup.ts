import type { ParameterSets } from './parameter-sets';

export interface SetupProduct {
  readonly amount: number;
  readonly unit: string;
  /** A process product or a product stage name. */
  readonly product: string;
  readonly project: string;
  readonly comment?: string;
}

export interface CalculationSetup {
  readonly name: string;
  readonly comment?: string;
  /** `Network` in the export is Analyze. */
  readonly calculation: 'analyze' | 'compare';
  /** Absent when the setup has no method. */
  readonly method?: {
    readonly method: string;
    readonly nwSet?: string;
    /**
     * The library holding the method. Absent in references that came from a file or an older setup:
     * the name alone then has to match exactly one method.
     */
    readonly library?: string;
  };
  readonly products: readonly SetupProduct[];
  readonly perSubCompartment: boolean;
  readonly excludeInfrastructure: boolean;
  readonly excludeLongTerm: boolean;
  /** Presentation-only `Chart options` values by label. */
  readonly chartOptions: Readonly<Record<string, string>>;
  /** Several sets of parameter values, compared side by side. Absent without sets. */
  readonly parameterSets?: ParameterSets;
}
