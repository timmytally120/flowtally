import type {
  CalculationSetup,
  ElementaryFlow,
  Method,
  Parameter,
  Process,
  ProductStage,
  Quantity,
  Substance,
  Unit,
  WasteType,
} from '../model';

/**
 * What every importer emits, one complete record at a time (the open formats and the Excel
 * templates alike).
 *
 * Open-format importers emit reference data before what uses it: `quantity` and `unit` records
 * first, then `flow` records, then processes, methods and parameters. The import service stores
 * units first so later records convert to reference units.
 */
export type ImportRecord =
  | { readonly type: 'process'; readonly process: Process }
  | { readonly type: 'productStage'; readonly stage: ProductStage }
  | { readonly type: 'method'; readonly method: Method }
  | { readonly type: 'substance'; readonly substance: Substance }
  | { readonly type: 'unit'; readonly unit: Unit }
  | { readonly type: 'quantity'; readonly quantity: Quantity }
  | { readonly type: 'wasteType'; readonly wasteType: WasteType }
  | { readonly type: 'calculationSetup'; readonly setup: CalculationSetup }
  /** File-level parameter blocks (`Project Input parameters` …) or a parameter-window export. */
  | { readonly type: 'parameters'; readonly parameters: readonly Parameter[] }
  /** Open formats: elementary-flow master data (UUID, context, CAS, synonyms). */
  | { readonly type: 'flow'; readonly flow: ElementaryFlow };

export type RecordType = ImportRecord['type'];
