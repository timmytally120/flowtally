import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import type { AiCoverage } from '../../core/ai/types';
import type { FlowDescriptor } from '../../core/mapping';
import type {
  ImportCommitRequest,
  ImportDone,
  ImportPhase,
  ImportPreview,
  ImportProgress,
  ImportResult,
  ImportSessionState,
  SeedRulesResult,
} from '../../shared/dto';
import type { WriteGate } from '../services/write-gate';
import type { FromWorker, QueryResult, ToWorker, WorkerInit, WorkerQuery } from './protocol';

export interface ImportServiceOptions {
  /** The bundled worker (`import-worker.cjs`), or `import-worker.ts` with `execArgv` in tests. */
  readonly workerPath: string;
  readonly execArgv?: string[];
  /** The database file imports write to (the session's current one). */
  readonly dbPath: () => string;
  /** Closed while a worker writes, so main's own writes don't collide with its transaction. */
  readonly gate: WriteGate;
  readonly onProgress: (p: ImportProgress) => void;
  readonly onDone: (d: ImportDone) => void;
  /** After an import was committed (main clears the edit history and tells the screens). */
  readonly onCommitted?: (r: ImportResult) => void;
  /** After rules were seeded. */
  readonly onSeeded?: (r: SeedRulesResult) => void;
  /** A cancelled commit gets this long to roll back before its thread is terminated. */
  readonly cancelGraceMs?: number;
}

/** The message shown when a write is refused while an import is saved. */
export const IMPORT_GATE_REASON = 'An import is being saved.';
const SEED_GATE_REASON = 'Mapping rules are being loaded.';

interface Pending {
  resolve(value: unknown): void;
  reject(e: Error): void;
}

interface Session {
  readonly id: string;
  readonly worker: Worker;
  readonly path: string;
  readonly catalogId?: string;
  phase: ImportPhase;
  fraction?: number;
  preview?: ImportPreview;
  result?: ImportResult;
  error?: string;
  /** The worker has exited or was terminated. */
  ended: boolean;
  /** A cancelled commit didn't answer in time and its thread is being stopped. */
  stopping?: boolean;
  readonly pending: Map<number, Pending>;
}

/**
 * Runs the import wizard's session in a worker thread with its own database connection: one
 * session at a time (a new preview replaces an idle one). While a commit or a rule seeding writes,
 * the write gate is closed. Electron-free.
 */
export class ImportService {
  private session?: Session;
  private seeding = false;
  private nextQid = 1;

  constructor(private readonly opts: ImportServiceOptions) {}

  /** True while a worker writes to the database (a commit or a rule seeding). */
  get writing(): boolean {
    return this.session?.phase === 'saving' || this.seeding;
  }

  /** Starts a session that previews `path`; closes the previous one unless it is saving. */
  preview(path: string, catalog?: { id: string; name: string }): string {
    if (this.writing) {
      throw new Error('An import is being saved. Wait for it before starting another.');
    }
    this.close();
    const id = randomUUID();
    const init: WorkerInit = {
      kind: 'session',
      sessionId: id,
      dbPath: this.opts.dbPath(),
      path,
      ...(catalog && { catalogId: catalog.id, catalogName: catalog.name }),
    };
    const worker = this.spawn(init);
    const s: Session = {
      id,
      worker,
      path,
      ...(catalog && { catalogId: catalog.id }),
      phase: 'reading',
      ended: false,
      pending: new Map(),
    };
    this.session = s;
    worker.on('message', (m: FromWorker) => this.onMessage(s, m));
    worker.on('error', (e: Error) => this.onEnd(s, e.message));
    worker.on('exit', () =>
      this.onEnd(
        s,
        s.stopping
          ? 'The import was stopped while it was being saved. Check the import history to see whether it was stored.'
          : 'The import stopped unexpectedly',
      ),
    );
    this.progress(s);
    return id;
  }

  state(): ImportSessionState | undefined {
    const s = this.session;
    if (!s) return undefined;
    return {
      sessionId: s.id,
      path: s.path,
      phase: s.phase,
      ...(s.fraction !== undefined && { fraction: s.fraction }),
      ...(s.catalogId !== undefined && { catalogId: s.catalogId }),
      ...(s.preview && { preview: s.preview }),
      ...(s.result && { result: s.result }),
      ...(s.error !== undefined && { error: s.error }),
    };
  }

  query<K extends WorkerQuery['kind']>(
    sessionId: string,
    query: Extract<WorkerQuery, { kind: K }>,
  ): Promise<QueryResult[K]> {
    let s: Session;
    try {
      s = this.live(sessionId);
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    if (s.phase !== 'ready') {
      return Promise.reject(
        new Error(s.phase === 'reading' ? 'The file is still being read' : 'This step is over'),
      );
    }
    const qid = this.nextQid++;
    return new Promise((resolve, reject) => {
      s.pending.set(qid, { resolve, reject });
      s.worker.postMessage({ type: 'query', qid, query } satisfies ToWorker);
    });
  }

  /** Saves the decisions and imports; the outcome arrives through `onDone`. */
  commit(request: ImportCommitRequest): void {
    const s = this.live(request.sessionId);
    if (s.phase !== 'ready') throw new Error('The file is not ready to import');
    if (this.seeding) throw new Error('Mapping rules are being loaded. Try again in a moment.');
    this.opts.gate.close(IMPORT_GATE_REASON);
    s.phase = 'saving';
    delete s.fraction;
    this.progress(s);
    // Everything but the session id: a field added to the request reaches the worker by itself.
    const rest: Omit<ImportCommitRequest, 'sessionId'> & { sessionId?: string } = { ...request };
    delete rest.sessionId;
    s.worker.postMessage({ type: 'commit', request: rest } satisfies ToWorker);
  }

  /** Stops the session: reading stops, a commit rolls back, an idle session closes. */
  cancel(sessionId: string): void {
    const s = this.session;
    if (!s || s.id !== sessionId) return;
    if (s.ended) {
      this.session = undefined;
      return;
    }
    if (s.phase === 'saving') {
      // The worker rolls back and reports `cancelled`; if it doesn't, stop it anyway.
      s.worker.postMessage({ type: 'cancel' } satisfies ToWorker);
      // A worker stuck in a long SQLite call can't read the message: stop the thread, and report
      // (and reopen the gate) only once it has exited, since its transaction ends with it.
      const timer = setTimeout(() => {
        if (s.ended) return;
        s.stopping = true;
        void s.worker.terminate();
      }, this.opts.cancelGraceMs ?? 15_000);
      timer.unref?.();
      return;
    }
    this.finish(s, s.phase === 'reading' ? 'preview' : 'commit', 'cancelled', undefined, true);
  }

  /** Loads FEDEFL mapping files as rules in a worker. */
  seed(files: readonly string[]): Promise<SeedRulesResult> {
    if (this.writing) {
      return Promise.reject(new Error('An import is being saved. Try again when it has finished.'));
    }
    let worker: Worker;
    try {
      worker = this.spawn({
        kind: 'seed',
        sessionId: randomUUID(),
        dbPath: this.opts.dbPath(),
        files,
      });
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    this.seeding = true;
    this.opts.gate.close(SEED_GATE_REASON);
    return new Promise<SeedRulesResult>((resolve, reject) => {
      let settled = false;
      const end = (fn: () => void) => {
        if (settled) return;
        settled = true;
        this.seeding = false;
        this.opts.gate.open();
        void worker.terminate();
        fn();
      };
      worker.on('message', (m: FromWorker) => {
        if (m.type === 'seeded') {
          end(() => {
            this.opts.onSeeded?.(m.result);
            resolve(m.result);
          });
        } else if (m.type === 'failed') {
          end(() => reject(new Error(m.message)));
        }
      });
      worker.on('error', (e: Error) => end(() => reject(e)));
      worker.on('exit', () =>
        end(() => reject(new Error('Loading the rules stopped unexpectedly'))),
      );
    });
  }

  /**
   * The assistant's method coverage, in a worker with a read-only connection. The write gate stays
   * open and a wizard session may be open. `descriptors` maps each `coverage.uncovered[i].key` to
   * the flow's descriptor.
   */
  coverage(
    methodId: number,
    libraryId?: number,
  ): Promise<{ coverage: AiCoverage; descriptors: Record<string, FlowDescriptor> }> {
    let worker: Worker;
    try {
      worker = this.spawn({
        kind: 'coverage',
        sessionId: randomUUID(),
        dbPath: this.opts.dbPath(),
        methodId,
        ...(libraryId !== undefined && { libraryId }),
      });
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const end = (fn: () => void) => {
        if (settled) return;
        settled = true;
        void worker.terminate();
        fn();
      };
      worker.on('message', (m: FromWorker) => {
        if (m.type === 'coverage') {
          end(() => resolve({ coverage: m.result, descriptors: m.descriptors }));
        } else if (m.type === 'failed') {
          end(() => reject(new Error(m.message)));
        } else if (m.type === 'cancelled') {
          end(() => reject(new Error('Cancelled')));
        }
      });
      worker.on('error', (e: Error) => end(() => reject(e)));
      worker.on('exit', () =>
        end(() => reject(new Error('Reading the method coverage stopped unexpectedly'))),
      );
    });
  }

  /** Closes the session unless it is saving (database switch). */
  dispose(): void {
    if (this.session && this.session.phase !== 'saving') this.close();
  }

  /** Stops everything (quit): an unfinished commit is lost with its transaction. */
  shutdown(): void {
    this.close();
  }

  private close(): void {
    const s = this.session;
    if (!s) return;
    this.session = undefined;
    if (!s.ended) {
      s.ended = true;
      void s.worker.terminate();
    }
    this.rejectPending(s, 'The import session was closed');
  }

  private spawn(init: WorkerInit): Worker {
    return new Worker(this.opts.workerPath, {
      workerData: init,
      ...(this.opts.execArgv && { execArgv: this.opts.execArgv }),
    });
  }

  private live(sessionId: string): Session {
    const s = this.session;
    if (!s || s.id !== sessionId || s.ended) {
      throw new Error('This import session is closed. Choose the file again.');
    }
    return s;
  }

  private progress(s: Session): void {
    this.opts.onProgress({
      sessionId: s.id,
      phase: s.phase,
      ...(s.fraction !== undefined && { fraction: s.fraction }),
    });
  }

  private onMessage(s: Session, m: FromWorker): void {
    if (s.ended) return;
    switch (m.type) {
      case 'progress':
        if (m.phase === 'reading' && s.phase !== 'reading') return;
        if (m.phase === 'saving' && s.phase !== 'saving') return;
        if (m.fraction !== undefined) s.fraction = Math.max(s.fraction ?? 0, m.fraction);
        this.progress(s);
        return;
      case 'previewed':
        s.preview = m.preview;
        s.phase = 'ready';
        delete s.fraction;
        this.progress(s);
        this.opts.onDone({ sessionId: s.id, step: 'preview', status: 'ok', preview: m.preview });
        return;
      case 'committed':
        s.result = m.result;
        this.finish(s, 'commit', 'ok');
        return;
      case 'cancelled':
        this.finish(s, s.phase === 'saving' ? 'commit' : 'preview', 'cancelled');
        return;
      case 'failed':
        this.finish(s, s.phase === 'reading' ? 'preview' : 'commit', 'error', m.message);
        return;
      case 'seeded':
      case 'coverage':
        return;
      case 'reply': {
        const p = s.pending.get(m.qid);
        if (!p) return;
        s.pending.delete(m.qid);
        if (m.ok) p.resolve(m.value);
        else p.reject(new Error(m.message));
        return;
      }
    }
  }

  private onEnd(s: Session, message: string): void {
    if (s.ended) return;
    if (s.phase === 'reading' || s.phase === 'saving' || s.phase === 'ready') {
      this.finish(s, s.phase === 'saving' ? 'commit' : 'preview', 'error', message);
    } else {
      s.ended = true;
      this.rejectPending(s, message);
    }
  }

  /**
   * Ends a step: records the outcome, opens the gate after a commit, stops the thread and tells
   * the renderer. A cancelled session is forgotten (`forget`), a finished one stays readable
   * through `state()` until the next preview.
   */
  private finish(
    s: Session,
    step: 'preview' | 'commit',
    status: ImportDone['status'],
    error?: string,
    forget = status === 'cancelled',
  ): void {
    if (s.ended) return;
    s.ended = true;
    const wasSaving = s.phase === 'saving';
    s.phase = status === 'ok' ? 'done' : 'failed';
    if (error !== undefined) s.error = error;
    if (status === 'cancelled') s.error = 'Cancelled';
    delete s.fraction;
    void s.worker.terminate();
    this.rejectPending(s, 'The import session was closed');
    if (wasSaving) this.opts.gate.open();
    if (forget && this.session === s) this.session = undefined;
    this.progress(s);
    this.opts.onDone({
      sessionId: s.id,
      step,
      status,
      ...(s.result && step === 'commit' && status === 'ok' && { result: s.result }),
      ...(error !== undefined && { error }),
    });
    if (status === 'ok' && step === 'commit' && s.result) this.opts.onCommitted?.(s.result);
  }

  private rejectPending(s: Session, message: string): void {
    for (const p of s.pending.values()) p.reject(new Error(message));
    s.pending.clear();
  }
}
