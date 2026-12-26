/** Messages between the main process (`CalcService`) and a calculation worker. */
import type {
  CalcProgress,
  CalcRequest,
  CalcStage,
  CalcSummary,
  DiagnosticDto,
  ExportRequest,
  ExportResult,
  NetworkDto,
  NetworkQuery,
  ResultTable,
  ResultTableQuery,
  TreeDto,
  TreeQuery,
  UsedParameterDto,
} from '../../shared/dto';

/** Reads the model and answers which input parameters the setup uses, then ends. */
export interface ScanInit {
  readonly task: 'parameters';
  readonly dbPath: string;
  readonly request: Pick<CalcRequest, 'setup' | 'libraries'>;
}

export type FromScan =
  { ok: true; parameters: UsedParameterDto[] } | { ok: false; message: string };

export interface WorkerInit {
  readonly calcId: string;
  readonly dbPath: string;
  readonly request: CalcRequest;
}

export type WorkerQuery =
  | { kind: 'table'; query: ResultTableQuery }
  | { kind: 'network'; query: NetworkQuery }
  | { kind: 'tree'; query: TreeQuery }
  /** `path` is always set by main (dialog or test path). */
  | { kind: 'export'; query: ExportRequest & { path: string } };

export interface QueryResult {
  table: ResultTable;
  network: NetworkDto;
  tree: TreeDto;
  export: ExportResult;
}

export type ToWorker = { type: 'query'; qid: number; query: WorkerQuery };

export type FromWorker =
  | { type: 'progress'; stage: CalcStage; fraction: number; set?: CalcProgress['set'] }
  | { type: 'done'; summary: CalcSummary }
  | { type: 'failed'; message: string; diagnostics: DiagnosticDto[] }
  | { type: 'reply'; qid: number; ok: true; value: unknown }
  | { type: 'reply'; qid: number; ok: false; message: string };
