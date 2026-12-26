/**
 * The provider-neutral seam of the "Find & map data" assistant. Pure types:
 * `core/ai` runs the tool loop over an `AiProvider` (one adapter per vendor in `main/ai/providers`)
 * and an `AiDataPort` (the read-only tool backends main supplies). Electron-free.
 */

export type AiProviderId = 'anthropic';

/** What a run is for; each feature has its own prompt, tool subset and effort. */
export type AiFeature = 'suggest' | 'search' | 'equivalents' | 'map-gaps';

export type AiEffort = 'low' | 'medium' | 'high';

/** Tokens used, summed over a run's turns. */
export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export const ZERO_USAGE: AiUsage = Object.freeze({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
});

export function addUsage(a: AiUsage, b: AiUsage): AiUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  };
}

/** A model a provider offers; prices in USD per million tokens where known. */
export interface AiModelInfo {
  id: string;
  label: string;
  inputPrice?: number;
  outputPrice?: number;
  cacheReadPrice?: number;
  cacheWritePrice?: number;
}

// ---- Messages ----

export interface AiToolCall {
  readonly id: string;
  readonly name: string;
  /** Parsed JSON input as the model sent it: untrusted, validate before use. */
  readonly input: unknown;
}

export interface AiToolResult {
  readonly toolCallId: string;
  /** JSON or plain text handed back to the model. */
  readonly content: string;
  readonly isError?: boolean;
}

export type AiMessage =
  | {
      readonly role: 'user';
      readonly text?: string;
      readonly toolResults?: readonly AiToolResult[];
    }
  | {
      readonly role: 'assistant';
      readonly text: string;
      readonly toolCalls: readonly AiToolCall[];
      /**
       * The provider's own content for this turn (e.g. Anthropic content blocks, thinking
       * included). Adapters send it back unchanged; the loop never edits it.
       */
      readonly providerContent: unknown;
    };

/** A tool as the model sees it: an object JSON Schema (`additionalProperties: false`). */
export interface AiToolDef {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface AiTurnRequest {
  readonly model: string;
  /** Frozen per feature (no timestamps or ids), so it caches. */
  readonly system: string;
  /** Fixed order per feature, so it caches. */
  readonly tools: readonly AiToolDef[];
  readonly messages: readonly AiMessage[];
  readonly effort: AiEffort;
  readonly maxTokens: number;
}

export type AiStopReason = 'end' | 'tool_use' | 'max_tokens' | 'refusal' | 'pause' | 'other';

export interface AiTurnResponse {
  readonly text: string;
  readonly toolCalls: readonly AiToolCall[];
  readonly stopReason: AiStopReason;
  readonly providerContent: unknown;
  readonly usage: AiUsage;
  /** The model that served the turn (a fallback may differ from the request). */
  readonly model: string;
  /** Why the model declined, for `refusal`. */
  readonly refusal?: string;
}

export type AiErrorKind =
  | 'auth'
  | 'permission'
  | 'rate-limit'
  | 'network'
  | 'bad-request'
  | 'not-found'
  | 'overloaded'
  | 'server'
  | 'cancelled'
  | 'other';

/** A provider failure with a message the UI can show (never containing the key). */
export class AiProviderError extends Error {
  constructor(
    readonly kind: AiErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'AiProviderError';
  }
}

export interface AiProvider {
  readonly id: AiProviderId;
  /** Current models, from the provider's API. Throws `AiProviderError`. */
  listModels(signal?: AbortSignal): Promise<AiModelInfo[]>;
  /** A cheap authenticated call (no tokens) that throws `AiProviderError` when the key fails. */
  testKey(signal?: AbortSignal): Promise<void>;
  runTurn(request: AiTurnRequest, signal?: AbortSignal): Promise<AiTurnResponse>;
}

// ---- Tool data (what the read-only tools return) ----

export interface AiProcessHit {
  id: number;
  library: string;
  name: string;
  products: string[];
}

export interface AiProcessBrief {
  id: number;
  library: string;
  name: string;
  category: string;
  location?: string;
  products: { name: string; amount: number; unit: string; allocation?: number }[];
  /** The largest technosphere inputs (at most 15). */
  inputs: { name: string; amount: number; unit: string }[];
  elementaryCount: number;
  /** First 600 characters. */
  comment?: string;
}

/** An elementary flow found by `search_substances`. */
export interface AiSubstanceHit {
  list: string;
  name: string;
  context: string;
  unit: string;
  uuid?: string;
  cas?: string;
  synonyms?: string[];
  /** `method`: a flow the method under review characterises; else a stored flow. */
  source: 'method' | 'native' | 'flow';
}

/** A flow to map (a wizard review row or a coverage gap), addressed by `key`. */
export interface AiSourceFlow {
  key: string;
  list: string;
  name: string;
  context: string;
  unit: string;
  uuid?: string;
  cas?: string;
  uses: number;
}

export interface AiCoverage {
  method: string;
  methodId: number;
  library?: string;
  total: number;
  covered: number;
  /** At most 50, most used first. */
  uncovered: AiSourceFlow[];
}

/** A target flow as the model names it (`propose_mapping`). */
export interface AiTargetRef {
  list?: string;
  name: string;
  context: string;
  unit: string;
  uuid?: string;
}

/** One proposal as the model sent it (shape-checked by the loop, meaning by the port). */
export interface AiProposalInput {
  sourceKey: string;
  target: AiTargetRef;
  factor?: number;
  condition: '=' | '~';
  confidence: number;
  rationale: string;
}

/** A flow in a proposal, in its list's wording (the review's `ReviewFlow` shape). */
export interface AiFlowRef {
  list: string;
  name: string;
  uuid?: string;
  context: string;
  unit: string;
  cas?: string;
}

/** A proposal that passed the port's checks. */
export interface AiCheckedProposal {
  sourceKey: string;
  source: AiFlowRef;
  target: AiFlowRef;
  factor: number;
  condition: '=' | '~';
  confidence: number;
  rationale: string;
}

export interface AiProposalCheck {
  sourceKey: string;
  ok: boolean;
  /** Why it was refused, phrased for the model to fix. */
  errors: string[];
  proposal?: AiCheckedProposal;
}

/**
 * The tool backends (main supplies them over SQLite and the import worker). Every method reads;
 * none writes. Methods a feature doesn't use may throw.
 */
export interface AiDataPort {
  searchProcesses(query: string, limit: number): Promise<AiProcessHit[]>;
  searchSubstances(
    query: string,
    opts: { within: 'all' | 'method'; limit: number },
  ): Promise<AiSubstanceHit[]>;
  getProcess(id: number): Promise<AiProcessBrief>;
  methodCoverage(methodId: number, libraryId?: number): Promise<AiCoverage>;
  checkProposals(proposals: readonly AiProposalInput[]): Promise<AiProposalCheck[]>;
}

// ---- Tasks and outcomes ----

export type AiTask =
  | {
      feature: 'suggest';
      method: string;
      /** The rows to map (the wizard's unmatched rows). */
      sources: AiSourceFlow[];
    }
  | { feature: 'search'; text: string }
  | { feature: 'equivalents'; process: AiProcessBrief }
  | { feature: 'map-gaps'; methodId: number; method: string; libraryId?: number; library?: string };

export interface AiRunOptions {
  readonly model: string;
  readonly signal?: AbortSignal;
  /** Default 12. */
  readonly maxIterations?: number;
  /** Stop before a turn once input + output tokens reach this (default 400k). */
  readonly tokenCap?: number;
  /** Called after each turn and each tool call (for progress events). */
  readonly onStep?: (step: AiStep) => void;
}

export interface AiStep {
  iteration: number;
  /** Plain words for the UI, e.g. `Searching substances: "carbon dioxide"`. */
  label: string;
  usage: AiUsage;
}

export type AiRunStatus = 'ok' | 'error' | 'cancelled' | 'refused' | 'limit';

export interface AiRunOutcome {
  status: AiRunStatus;
  /** The final answer text (may hold `[[process:ID]]` markup). */
  text: string;
  /** Valid proposals, last one per source key. */
  proposals: AiCheckedProposal[];
  /** Process ids tool results returned (the only ones the answer may link). */
  processIds: number[];
  usage: AiUsage;
  iterations: number;
  /** The model that served the last turn. */
  model: string;
  /** For `error`, `refused` and `limit`. */
  message?: string;
}
