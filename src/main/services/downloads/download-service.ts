import fs from 'node:fs';
import path from 'node:path';
import type {
  Catalog,
  CatalogEntry,
  CatalogItem,
  DownloadFileState,
  DownloadProgress,
  DownloadStatus,
} from '../../../shared/catalog';
import type { DatabaseService } from '../database';
import type { WriteGate } from '../write-gate';
import {
  listDownloads,
  upsertDownload,
  type DownloadPatch,
  type DownloadRow,
} from '../repositories';
import { downloadFile, isAbortError } from './download-file';

export interface DownloadServiceOptions {
  readonly db: DatabaseService;
  /** Root folder; a catalog entry goes to `<dir>/<catalogId>/`. */
  readonly dir: string;
  readonly catalog: Catalog;
  readonly fetchImpl?: typeof fetch;
  /** Called for every progress or status change (main forwards it to the window). */
  readonly onProgress?: (p: DownloadProgress) => void;
  readonly progressIntervalMs?: number;
  /**
   * While an import holds the database, state writes are queued here and new downloads are
   * refused. Without it, writes go straight to the database.
   */
  readonly gate?: WriteGate;
}

function aggregate(
  entry: CatalogEntry,
  rows: readonly DownloadRow[],
  running: boolean,
): CatalogItem['status'] {
  if (running) return 'downloading';
  if (rows.length === 0) return 'none';
  const done = rows.filter((r) => r.status === 'complete').length;
  if (entry.files.length > 0 && done === entry.files.length) return 'complete';
  if (rows.some((r) => r.status === 'failed')) return 'failed';
  if (rows.some((r) => r.status === 'cancelled')) return 'cancelled';
  // 'downloading' rows without a running task are leftovers of a closed session.
  return 'paused';
}

/**
 * Downloads the files of `direct` catalog entries into the user's data folder, tracks them in the
 * `downloads` table, and refuses to start unless the licence was accepted. Electron-free.
 */
export class DownloadService {
  private readonly active = new Map<string, { abort: AbortController; done: Promise<void> }>();

  constructor(private readonly opts: DownloadServiceOptions) {}

  /** Writes a state row now, or once the gate opens (`key` coalesces progress updates). */
  private save(patch: DownloadPatch, key?: string): void {
    const write = () => void upsertDownload(this.opts.db.db, patch);
    if (this.opts.gate) this.opts.gate.defer(write, key);
    else write();
  }

  entry(id: string): CatalogEntry {
    const e = this.opts.catalog.entries.find((x) => x.id === id);
    if (!e) throw new Error(`Unknown catalog entry "${id}"`);
    return e;
  }

  /** Every catalog entry with its download state. */
  list(): CatalogItem[] {
    const rows = listDownloads(this.opts.db.db);
    return this.opts.catalog.entries.map((entry) => this.item(entry, rows));
  }

  private item(entry: CatalogEntry, all: readonly DownloadRow[]): CatalogItem {
    const rows = all.filter((r) => r.catalogId === entry.id);
    const running = this.active.has(entry.id);
    const files: DownloadFileState[] = rows.map((r) => ({
      file: r.file,
      status: running || r.status !== 'downloading' ? r.status : 'paused',
      bytes: r.bytes,
      ...(r.totalBytes !== undefined && { totalBytes: r.totalBytes }),
      ...(r.path !== undefined && { path: r.path }),
      ...(r.sha256 !== undefined && { sha256: r.sha256 }),
      ...(r.error !== undefined && { error: r.error }),
    }));
    const accepted = rows.find((r) => r.licenceAcceptedAt)?.licenceAcceptedAt;
    return {
      entry,
      status: aggregate(entry, rows, running),
      files,
      ...(accepted !== undefined && { licenceAcceptedAt: accepted }),
    };
  }

  /**
   * Starts downloading every file of a `direct` entry in the background and returns at once.
   * Throws unless `licenceAccepted` is `true`. Files already complete are skipped; partial
   * ones are resumed. Follow the progress through `onProgress` or `list()`.
   */
  start(id: string, opts: { licenceAccepted: boolean }): CatalogItem {
    const entry = this.entry(id);
    if (opts.licenceAccepted !== true) {
      throw new Error(
        `The licence of "${entry.name}" (${entry.licence.name}, ${entry.licence.url}) must be accepted before downloading.`,
      );
    }
    if (entry.access !== 'direct') {
      const how =
        entry.access === 'convert-in-openLCA'
          ? 'It is only offered as an openLCA database; convert it in openLCA'
          : entry.access === 'login'
            ? 'It needs an account'
            : 'It has no stable direct download link';
      throw new Error(
        `"${entry.name}" cannot be downloaded automatically. ${how}. Download it manually from ${entry.landingUrl}.`,
      );
    }
    if (this.active.has(id)) throw new Error(`"${entry.name}" is already downloading`);
    this.opts.gate?.assertOpen();

    const now = new Date().toISOString();
    const db = this.opts.db.db;
    const stored = listDownloads(db, id);
    for (const f of entry.files) {
      const complete = stored.find((r) => r.file === f.name)?.status === 'complete';
      this.save({
        catalogId: id,
        file: f.name,
        url: f.url!,
        licenceUrl: entry.licence.url,
        licenceAcceptedAt: now,
        ...(f.size !== undefined && { totalBytes: f.size }),
        ...(!complete && { status: 'pending' as const, error: null }),
      });
    }
    const abort = new AbortController();
    // run() records failures itself; a failure while recording (e.g. a database error) must not
    // become an unhandled rejection in the main process.
    const done = this.run(entry, abort.signal)
      .catch((err: unknown) => console.error(`Download ${id} failed:`, err))
      .finally(() => this.active.delete(id));
    this.active.set(id, { abort, done });
    return this.item(entry, listDownloads(db));
  }

  /** Aborts a running download; partial files are kept so `start` resumes them. */
  cancel(id: string): CatalogItem {
    const entry = this.entry(id);
    this.active.get(id)?.abort.abort();
    return this.item(entry, listDownloads(this.opts.db.db));
  }

  /** Resolves when the entry's background task (if any) has finished. */
  async whenIdle(id: string): Promise<void> {
    await this.active.get(id)?.done;
  }

  private emit(
    id: string,
    file: string,
    status: DownloadStatus,
    bytes: number,
    total?: number,
    error?: string,
  ): void {
    this.opts.onProgress?.({
      id,
      file,
      bytes,
      status,
      ...(total !== undefined && { total }),
      ...(error !== undefined && { error }),
    });
  }

  private async run(entry: CatalogEntry, signal: AbortSignal): Promise<void> {
    const db = this.opts.db.db;
    for (const f of entry.files) {
      const url = f.url!;
      const key = { catalogId: entry.id, file: f.name, url } as const;
      const existing = listDownloads(db, entry.id).find((r) => r.file === f.name);
      if (existing?.status === 'complete' && existing.path && fs.existsSync(existing.path))
        continue;
      if (signal.aborted) {
        this.save({ ...key, status: 'cancelled' });
        this.emit(entry.id, f.name, 'cancelled', existing?.bytes ?? 0, f.size);
        continue;
      }
      const dest = path.join(this.opts.dir, entry.id, f.name);
      this.save({
        ...key,
        path: dest,
        status: 'downloading',
        error: null,
        startedAt: new Date().toISOString(),
        completedAt: null,
      });
      let lastBytes = 0;
      let lastTotal: number | undefined = f.size;
      try {
        const res = await downloadFile({
          url,
          dest,
          signal,
          ...(f.sha256 && { expectedSha256: f.sha256 }),
          ...(this.opts.fetchImpl && { fetchImpl: this.opts.fetchImpl }),
          ...(this.opts.progressIntervalMs !== undefined && {
            progressIntervalMs: this.opts.progressIntervalMs,
          }),
          onProgress: (p) => {
            lastBytes = p.bytes;
            lastTotal = p.total ?? lastTotal;
            this.save(
              { ...key, bytes: p.bytes, totalBytes: lastTotal ?? null },
              `progress:${entry.id}:${f.name}`,
            );
            this.emit(entry.id, f.name, 'downloading', p.bytes, lastTotal);
          },
        });
        this.save({
          ...key,
          status: 'complete',
          bytes: res.bytes,
          totalBytes: res.bytes,
          sha256: res.sha256,
          etag: res.etag ?? null,
          completedAt: new Date().toISOString(),
        });
        this.emit(entry.id, f.name, 'complete', res.bytes, res.bytes);
      } catch (err) {
        const cancelled = isAbortError(err) || signal.aborted;
        const message = (err as Error).message;
        this.save({
          ...key,
          status: cancelled ? 'cancelled' : 'failed',
          error: cancelled ? null : message,
        });
        this.emit(
          entry.id,
          f.name,
          cancelled ? 'cancelled' : 'failed',
          lastBytes,
          lastTotal,
          cancelled ? undefined : message,
        );
        if (!cancelled) return; // later files stay 'pending'
      }
    }
  }
}
