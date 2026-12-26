/**
 * Flow mapping rules. The exchange format is the FEDEFL flow-mapping file: exactly
 * these 14 columns, in this order. flowtally stores a few more fields per rule (the target list,
 * a review status and provenance); CSV import and export use the 14 columns only.
 */
export const FEDEFL_MAPPING_COLUMNS = [
  'SourceListName',
  'SourceFlowName',
  'SourceFlowUUID',
  'SourceFlowContext',
  'SourceUnit',
  'MatchCondition',
  'ConversionFactor',
  'TargetFlowName',
  'TargetFlowUUID',
  'TargetFlowContext',
  'TargetUnit',
  'Mapper',
  'Verifier',
  'LastUpdated',
] as const;

/** `=` equal, `>` source is a superset of the target, `<` a subset, `~` a proxy. */
export type MatchCondition = '=' | '>' | '<' | '~';
export const MATCH_CONDITIONS: readonly MatchCondition[] = ['=', '>', '<', '~'];

/** One row of a FEDEFL mapping file. Source amount × `conversionFactor` = target amount. */
export interface FlowMappingRow {
  readonly sourceListName: string;
  readonly sourceFlowName: string;
  readonly sourceFlowUuid?: string;
  /** The source list's own context, e.g. `Air/low. pop.` in the app's own list, `emission/air` for FEDEFL. */
  readonly sourceFlowContext: string;
  readonly sourceUnit?: string;
  readonly matchCondition: MatchCondition;
  readonly conversionFactor: number;
  readonly targetFlowName: string;
  readonly targetFlowUuid?: string;
  readonly targetFlowContext: string;
  readonly targetUnit?: string;
  readonly mapper?: string;
  readonly verifier?: string;
  readonly lastUpdated?: string;
}

/** Only accepted rules count as covered; proposed ones are reported separately; rejected never apply. */
export type RuleStatus = 'proposed' | 'accepted' | 'rejected';

/**
 * Where a rule came from:
 * - `fedefl:<file>`: a FEDEFL mapping file (e.g. `fedefl:openLCA.csv`);
 * - `auto:uuid` / `auto:name` / `auto:cas` / `auto:synonym`: the matcher, by that step;
 * - `user`: made or edited by hand; `ai`: proposed by the assistant;
 * - `csv:<file>`: imported from a mapping CSV.
 */
export type RuleOrigin =
  | `fedefl:${string}`
  | 'auto:uuid'
  | 'auto:name'
  | 'auto:cas'
  | 'auto:synonym'
  | 'user'
  | 'ai'
  | `csv:${string}`;

/** A stored mapping rule: the FEDEFL row plus flowtally's fields. */
export interface MappingRule extends FlowMappingRow {
  /** Database id, once stored. */
  readonly id?: number;
  /** The list the target flow belongs to (FEDEFL's format leaves this implicit). */
  readonly targetListName: string;
  readonly status: RuleStatus;
  readonly origin: RuleOrigin;
  /** 0-1, for automatic and AI proposals. */
  readonly confidence?: number;
  readonly rationale?: string;
  /** The AI model that proposed the rule. */
  readonly model?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}
