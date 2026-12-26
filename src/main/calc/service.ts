import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import type {
  CalcDone,
  CalcProgress,
  CalcRequest,
  CalcSummary,
  DiagnosticDto,
  UsedParameterDto,
} from '../../shared/dto';
import type {
  FromScan,
  FromWorker,
  QueryResult,
  ScanInit,
  ToWorker,
  WorkerInit,
  WorkerQuery,
} from './protocol';

export interface CalcServiceOptions {
  /** The bundled worker (`calc-worker.cjs`), or `calc-worker.ts` with `execArgv` loading tsx in tests. */
  readonly workerPath: string;
  readonly execArgv?: string[];
  /** The database file calculations read (the session's current one). */
  readonly dbPath: () => string;
  readonly onProgress: (p: CalcProgress) => void;
  readonly onDone: (d: CalcDone) => void;
  /** A finished result can't be asked for any more; not called by `cancel` or `dispose`. */
  readonly onDropped?: (calcId: string) => void;
  /** Finished results kept for queries; older ones are dropped. Default 5. */
  readonly keep?: number;
  /**
   * Calculations the kept results may hold together: a result with parameter sets has one per set,
   * each with its own matrices. The newest result stays whatever it holds. Default 20.
   */
  readonly keepCalculations?: number;
  /** Calculations allowed to run at once. Default 3. */
  readonly maxRunning?: number;
}

interface Pending {
  resolve(value: unknown): void;
  reject(e: Error): void;
}

interface Entry {
  readonly id: string;
  readonly worker: Worker;
  status: 'running' | 'ok' | 'ended';
  fraction: number;
  summary?: CalcSummary;
  readonly pending: Map<number, Pending>;
}

/**
 * Runs each calculation in its own worker thread (main stays responsive), reports progress, and
 * keeps the worker of a finished calculation alive to answer result queries. Cancel = terminate.
 */
export class CalcService {
  private readonly entries = new Map<string, Entry>();
  /** Parameter scans under way, with what ends each one's promise. */
  private readonly scans = new Map<Worker, (e: Error) => void>();
  private nextQid = 1;

  constructor(private readonly opts: CalcServiceOptions) {}

  run(request: CalcRequest): string {
    const calcId = randomUUID();
    // Each worker loads the whole model, so a few at a time is plenty.
    if (this.running() >= (this.opts.maxRunning ?? 3)) {
      throw new Error('Several calculations are already running. Wait for one to finish.');
    }
    const init: WorkerInit = { calcId, dbPath: this.opts.dbPath(), request };
    const worker = this.start(init);
    const entry: Entry = { id: calcId, worker, status: 'running', fraction: 0, pending: new Map() };
    this.entries.set(calcId, entry);
    this.opts.onProgress({ calcId, stage: 'queued', fraction: 0 });

    worker.on('message', (m: FromWorker) => this.onMessage(entry, m));
    worker.on('error', (e: Error) => this.finish(entry, { status: 'error', message: e.message }));
    worker.on('exit', () => {
      if (entry.status === 'running') {
        this.finish(entry, { status: 'error', message: 'The calculation stopped unexpectedly' });
      }
      const finished = entry.status === 'ok';
      entry.status = 'ended';
      for (const p of entry.pending.values())
        p.reject(new Error('The result is no longer available'));
      entry.pending.clear();
      if (this.entries.get(calcId) !== entry) return; // dropped on purpose
      this.entries.delete(calcId);
      if (finished) this.opts.onDropped?.(calcId);
    });
    return calcId;
  }

  /**
   * The input parameters the setup's products use, read in a worker of its own: it loads
   * the whole model.
   */
  usedParameters(request: ScanInit['request']): Promise<UsedParameterDto[]> {
    if (this.scans.size > 0) {
      // A newer question replaces the one before: two whole models at once are of no use.
      this.stopScans('Replaced by a newer search');
    }
    const worker = this.start({ task: 'parameters', dbPath: this.opts.dbPath(), request });
    return new Promise<UsedParameterDto[]>((resolve, reject) => {
      this.scans.set(worker, reject);
      worker.once('message', (m: FromScan) =>
        m.ok ? resolve(m.parameters) : reject(new Error(m.message)),
      );
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('The search stopped unexpectedly')));
    }).finally(() => {
      this.scans.delete(worker);
      void worker.terminate();
    });
  }

  private stopScans(reason: string): void {
    for (const reject of this.scans.values()) reject(new Error(reason));
    this.scans.clear();
  }

  private start(init: WorkerInit | ScanInit): Worker {
    return new Worker(this.opts.workerPath, {
      workerData: init,
      ...(this.opts.execArgv && { execArgv: this.opts.execArgv }),
    });
  }

  /** Calculations still running. */
  running(): number {
    return [...this.entries.values()].filter((e) => e.status === 'running').length;
  }

  cancel(calcId: string): void {
    const e = this.entries.get(calcId);
    if (!e) return;
    if (e.status === 'running') {
      this.finish(e, { status: 'cancelled' });
    }
    this.drop(e);
  }

  summary(calcId: string): CalcSummary | undefined {
    return this.entries.get(calcId)?.summary;
  }

  query<K extends WorkerQuery['kind']>(
    calcId: string,
    query: Extract<WorkerQuery, { kind: K }>,
  ): Promise<QueryResult[K]> {
    const e = this.entries.get(calcId);
    if (!e || e.status !== 'ok') {
      return Promise.reject(
        new Error('This result is no longer available. Run the calculation again.'),
      );
    }
    const qid = this.nextQid++;
    return new Promise((resolve, reject) => {
      e.pending.set(qid, { resolve, reject });
      e.worker.postMessage({ type: 'query', qid, query } satisfies ToWorker);
    });
  }

  /** Stops every calculation and drops every result (database switch, quit). */
  dispose(): void {
    this.stopScans('Another database was opened');
    for (const e of [...this.entries.values()]) {
      if (e.status === 'running') this.finish(e, { status: 'cancelled' });
      this.drop(e);
    }
  }

  private onMessage(e: Entry, m: FromWorker): void {
    switch (m.type) {
      case 'progress':
        if (e.status !== 'running' || m.fraction < e.fraction) return;
        e.fraction = m.fraction;
        this.opts.onProgress({
          calcId: e.id,
          stage: m.stage,
          fraction: m.fraction,
          ...(m.set && { set: m.set }),
        });
        return;
      case 'done':
        // A result that arrives after a cancel is ignored.
        if (e.status !== 'running') return;
        e.summary = m.summary;
        this.opts.onProgress({ calcId: e.id, stage: 'done', fraction: 1 });
        this.finish(e, { status: 'ok', summary: m.summary });
        this.evict();
        return;
      case 'failed':
        this.finish(e, { status: 'error', message: m.message, diagnostics: m.diagnostics });
        this.drop(e);
        return;
      case 'reply': {
        const p = e.pending.get(m.qid);
        if (!p) return;
        e.pending.delete(m.qid);
        if (m.ok) p.resolve(m.value);
        else p.reject(new Error(m.message));
        return;
      }
    }
  }

  private finish(
    e: Entry,
    outcome:
      | { status: 'ok'; summary: CalcSummary }
      | { status: 'error'; message: string; diagnostics?: DiagnosticDto[] }
      | { status: 'cancelled' },
  ): void {
    if (e.status !== 'running') return;
    e.status = outcome.status === 'ok' ? 'ok' : 'ended';
    const done: CalcDone =
      outcome.status === 'ok'
        ? { calcId: e.id, status: 'ok', summary: outcome.summary }
        : outcome.status === 'cancelled'
          ? { calcId: e.id, status: 'cancelled' }
          : {
              calcId: e.id,
              status: 'error',
              error: { message: outcome.message, diagnostics: outcome.diagnostics ?? [] },
            };
    this.opts.onDone(done);
  }

  private drop(e: Entry): void {
    this.entries.delete(e.id);
    void e.worker.terminate();
  }

  /** Keeps the newest `keep` finished results, fewer when they hold many calculations. */
  private evict(): void {
    const { keep = 5, keepCalculations = 20 } = this.opts;
    const finished = [...this.entries.values()].filter((x) => x.status === 'ok');
    let first = finished.length;
    let calculations = 0;
    while (first > 0 && finished.length - first < keep) {
      calculations += finished[first - 1]!.summary?.parameterSets?.sets.length ?? 1;
      if (calculations > keepCalculations && first < finished.length) break;
      first--;
    }
    for (const old of finished.slice(0, first)) {
      this.drop(old);
      this.opts.onDropped?.(old.id);
    }
  }
}
