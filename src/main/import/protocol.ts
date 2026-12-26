/** Messages between the main process (`ImportService`) and an import worker. */
import type {
  AiCoverage,
  AiProposalCheck,
  AiProposalInput,
  AiSourceFlow,
} from '../../core/ai/types';
import type { FlowDescriptor } from '../../core/mapping';
import type {
  AiMappingProposal,
  ImportCommitRequest,
  ImportPreview,
  DatabaseParameterConflict,
  ImportReplacements,
  ImportResult,
  MappingReview,
  ReviewFlow,
  SeedRulesResult,
} from '../../shared/dto';

export type WorkerInit =
  /** A wizard session: preview `path`, then answer review queries, then commit or close. */
  | {
      readonly kind: 'session';
      readonly sessionId: string;
      readonly dbPath: string;
      readonly path: string;
      readonly catalogId?: string;
      /** The catalog entry's name: the default library for its packages. */
      readonly catalogName?: string;
    }
  /** Loads FEDEFL mapping files as rules, then exits. */
  | {
      readonly kind: 'seed';
      readonly sessionId: string;
      readonly dbPath: string;
      readonly files: readonly string[];
    }
  /**
   * The assistant's `get_method_coverage`: which flows of a library a method can't characterise
   * (read only; the gate stays open), then exits.
   */
  | {
      readonly kind: 'coverage';
      readonly sessionId: string;
      readonly dbPath: string;
      readonly methodId: number;
      readonly libraryId?: number;
    };

export type WorkerQuery =
  | { kind: 'review'; methodId: number }
  | { kind: 'targets'; text: string; limit?: number }
  /** What importing into the library named `library` would replace there. */
  | { kind: 'replacements'; library: string }
  /** The file's database parameters that the database defines differently. */
  | { kind: 'databaseParameters' }
  /** The assistant's view of review rows (from the last review of `methodId`). */
  | { kind: 'aiRows'; methodId: number; keys: string[] }
  /** `propose_mapping`'s checks, against the last review of `methodId` and the file's units. */
  | { kind: 'aiCheck'; methodId: number; proposals: AiProposalInput[] }
  /** Keeps checked proposals on the session; the next review shows them as suggested rows. */
  | { kind: 'aiAttach'; methodId: number; proposals: AiMappingProposal[] };

export interface QueryResult {
  review: MappingReview;
  targets: ReviewFlow[];
  replacements: ImportReplacements;
  databaseParameters: DatabaseParameterConflict[];
  aiRows: AiSourceFlow[];
  aiCheck: AiProposalCheck[];
  /** Proposals attached. */
  aiAttach: number;
}

export type ToWorker =
  | { type: 'query'; qid: number; query: WorkerQuery }
  | { type: 'commit'; request: Omit<ImportCommitRequest, 'sessionId'> }
  /** Stops reading or saving at the next record; a commit is rolled back. */
  | { type: 'cancel' };

export type FromWorker =
  | { type: 'progress'; phase: 'reading' | 'saving'; fraction?: number }
  | { type: 'previewed'; preview: ImportPreview }
  | { type: 'committed'; result: ImportResult }
  | { type: 'seeded'; result: SeedRulesResult }
  /** `descriptors` maps each `result.uncovered[i].key` to the flow's descriptor. */
  | { type: 'coverage'; result: AiCoverage; descriptors: Record<string, FlowDescriptor> }
  | { type: 'cancelled' }
  | { type: 'failed'; message: string }
  | { type: 'reply'; qid: number; ok: true; value: unknown }
  | { type: 'reply'; qid: number; ok: false; message: string };
