import fs from 'node:fs';
import path from 'node:path';
import type { AppInfo } from '../shared/ipc';
import type { Catalog, DownloadProgress } from '../shared/catalog';
import {
  DatabaseOpenError,
  DatabaseService,
  type DatabaseUpgrade,
  type OpenMode,
  type OpenOptions,
} from './services/database';
import { DownloadService } from './services/downloads';
import type { WriteGate } from './services/write-gate';

const RECENT_FILE = 'recent-databases.json';
const MAX_RECENT = 10;

export interface SessionOptions {
  readonly userData: string;
  readonly appVersion: string;
  readonly catalog: Catalog;
  readonly onDownloadProgress: (p: DownloadProgress) => void;
  /** Download state writes wait behind it while an import holds the database. */
  readonly gate?: WriteGate;
  /** How a database of an older version is upgraded when it is opened. */
  readonly upgrades?: Pick<OpenOptions, 'keepCopy' | 'confirmUpgrade'>;
}

/**
 * The open database and the services bound to it. Opening another file closes the old
 * connection and tells every listener (edit history, calculations, the renderer).
 */
export class AppSession {
  private current: DatabaseService;
  private dl: DownloadService;
  private readonly listeners: ((info: AppInfo) => void)[] = [];

  constructor(
    private readonly opts: SessionOptions,
    initialPath: string,
  ) {
    // The startup database is created on first run.
    this.current = DatabaseService.open(initialPath, undefined, {
      ...opts.upgrades,
      mode: 'openOrCreate',
    });
    this.dl = this.makeDownloads(this.current);
    this.remember(initialPath);
  }

  get database(): DatabaseService {
    return this.current;
  }

  /** Set when opening the current database upgraded it. */
  get upgrade(): DatabaseUpgrade | undefined {
    return this.current.upgrade;
  }

  get downloads(): DownloadService {
    return this.dl;
  }

  info(): AppInfo {
    return {
      appVersion: this.opts.appVersion,
      dbPath: this.current.path,
      schemaVersion: this.current.schemaVersion,
    };
  }

  /** Called after another database was opened. */
  onSwitch(listener: (info: AppInfo) => void): void {
    this.listeners.push(listener);
  }

  /**
   * Opens (and migrates) `filePath`; the previous database is closed only once this succeeds.
   * `mode` is `open` for Open database… and Recent…, `create` for New database…. A database that
   * was not found is dropped from the recent list.
   */
  open(filePath: string, mode: OpenMode = 'open'): AppInfo {
    const resolved = path.resolve(filePath);
    if (mode !== 'create' && samePath(resolved, this.current.path)) return this.info();
    if (this.dl.list().some((i) => i.status === 'downloading')) {
      throw new Error(
        'A download is running. Cancel it or wait for it before opening another database.',
      );
    }
    let next: DatabaseService;
    try {
      next = DatabaseService.open(resolved, undefined, { ...this.opts.upgrades, mode });
    } catch (err) {
      if (err instanceof DatabaseOpenError && err.kind === 'not-found') this.forget(resolved);
      throw err;
    }
    const old = this.current;
    this.current = next;
    this.dl = this.makeDownloads(next);
    old.close();
    this.remember(resolved);
    const info = this.info();
    for (const l of this.listeners) l(info);
    return info;
  }

  recent(): string[] {
    try {
      const raw = JSON.parse(
        fs.readFileSync(path.join(this.opts.userData, RECENT_FILE), 'utf8'),
      ) as unknown;
      return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }

  close(): void {
    this.current.close();
  }

  private remember(filePath: string): void {
    this.writeRecent(
      [filePath, ...this.recent().filter((p) => p !== filePath)].slice(0, MAX_RECENT),
    );
  }

  private forget(filePath: string): void {
    this.writeRecent(this.recent().filter((p) => p !== filePath));
  }

  private writeRecent(list: readonly string[]): void {
    try {
      fs.writeFileSync(path.join(this.opts.userData, RECENT_FILE), JSON.stringify(list, null, 2));
    } catch {
      // The recent list is a convenience; a read-only profile must not stop the app.
    }
  }

  private makeDownloads(db: DatabaseService): DownloadService {
    return new DownloadService({
      db,
      dir: path.join(this.opts.userData, 'downloads'),
      catalog: this.opts.catalog,
      onProgress: this.opts.onDownloadProgress,
      ...(this.opts.gate && { gate: this.opts.gate }),
    });
  }
}

/** Windows paths are case-insensitive: `C:\x.db` and `c:\X.db` are one file. */
function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}
