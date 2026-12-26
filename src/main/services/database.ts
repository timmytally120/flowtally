import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { APP_NAME } from '../../shared/app-info';
import { MIGRATIONS, type Migration } from './migrations';
import { FIRST_MIGRATION } from './migrations/0001_init';

export const DB_FILE_NAME = 'flowtally.db';

/**
 * How a file may be opened: `open` needs an existing database (Open database…, Recent…),
 * `create` needs a new or empty file (New database…), `openOrCreate` takes either (the startup
 * database, scripts and tests).
 */
export type OpenMode = 'open' | 'create' | 'openOrCreate';

/** What a file holds, found without writing to it. */
export type DatabaseInfo =
  | { readonly kind: 'missing' | 'empty' | 'foreign' }
  | { readonly kind: 'ours' | 'newer'; readonly stored: number };

export type DatabaseOpenErrorKind =
  | 'not-found'
  | 'foreign'
  | 'newer'
  | 'exists'
  /** The copy that is made before an upgrade failed, or the user declined the upgrade. */
  | 'no-copy'
  | 'cancelled';

/** An upgrade of an existing database, and the copy of it as it was. */
export interface DatabaseUpgrade {
  readonly from: number;
  readonly to: number;
  readonly copyPath: string;
}

export interface OpenOptions {
  readonly mode?: OpenMode;
  /** `false` upgrades without a copy: only for a file that is itself a throwaway copy. */
  readonly keepCopy?: boolean;
  /** Asked before the copy of an older database is made; false leaves the file as it was. */
  readonly confirmUpgrade?: (file: string, bytes: number) => boolean;
}

/** A file the app refuses to open; nothing was written to it. */
export class DatabaseOpenError extends Error {
  constructor(
    readonly kind: DatabaseOpenErrorKind,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'DatabaseOpenError';
  }
}

const highestId = (migrations: readonly Migration[]): number =>
  Math.max(0, ...migrations.map((m) => m.id));

/**
 * Looks at `filePath` on a read-only connection (a missing file is not created). A 0-byte file, or
 * SQLite with no schema objects and no `application_id`/`user_version` stamp, is `empty`; one
 * with only views, triggers or a stamp belongs to another program. Every Flowtally database has
 * recorded `FIRST_MIGRATION` with id 1: `ours`, or `newer` when a stored id is above every id this
 * build knows. Anything else, or a file that isn't SQLite, is `foreign`.
 */
export function inspectDatabase(
  filePath: string,
  migrations: readonly Migration[] = MIGRATIONS,
): DatabaseInfo {
  if (!fs.existsSync(filePath)) return { kind: 'missing' };
  if (fs.statSync(filePath).size === 0) return { kind: 'empty' };
  let db: Database.Database;
  try {
    db = new Database(filePath, { readonly: true, fileMustExist: true });
  } catch {
    return { kind: 'foreign' };
  }
  try {
    const objects = db.prepare('SELECT type, name FROM sqlite_master').all() as {
      type: string;
      name: string;
    }[];
    if (objects.length === 0) {
      const stamped =
        db.pragma('application_id', { simple: true }) !== 0 ||
        db.pragma('user_version', { simple: true }) !== 0;
      return { kind: stamped ? 'foreign' : 'empty' };
    }
    if (!objects.some((o) => o.type === 'table' && o.name === 'schema_migrations')) {
      return { kind: 'foreign' };
    }
    const rows = db.prepare('SELECT id, name FROM schema_migrations').all() as {
      id: unknown;
      name: unknown;
    }[];
    if (!rows.some((r) => r.id === 1 && r.name === FIRST_MIGRATION)) return { kind: 'foreign' };
    const stored = Math.max(...rows.map((r) => (typeof r.id === 'number' ? r.id : 0)));
    return { kind: stored > highestId(migrations) ? 'newer' : 'ours', stored };
  } catch {
    return { kind: 'foreign' }; // "file is not a database", or a table of another shape
  } finally {
    db.close();
  }
}

/** Throws a `DatabaseOpenError` unless `mode` may open a file like this. */
function checkOpenable(
  filePath: string,
  info: DatabaseInfo,
  mode: OpenMode,
  migrations: readonly Migration[],
): void {
  switch (info.kind) {
    case 'missing':
      if (mode === 'open') {
        throw new DatabaseOpenError(
          'not-found',
          `The database ${filePath} was not found. It may have been moved or renamed.`,
        );
      }
      return;
    case 'empty':
      if (mode === 'open') {
        throw new DatabaseOpenError(
          'foreign',
          `${filePath} is empty, not a ${APP_NAME} database. It was left unchanged; use New ` +
            `database… to start one.`,
        );
      }
      return;
    case 'foreign':
      throw new DatabaseOpenError(
        'foreign',
        `${filePath} is not a ${APP_NAME} database. It was left unchanged.`,
      );
    case 'newer':
      throw new DatabaseOpenError(
        'newer',
        `The database ${filePath} was last used by a newer version of ${APP_NAME} (schema ` +
          `${info.stored}; ` +
          `this version knows up to ${highestId(migrations)}). Update the app, or open a copy.`,
      );
    case 'ours':
      if (mode === 'create') {
        throw new DatabaseOpenError(
          'exists',
          `${filePath} already exists. Choose a new file name, or use Open database… to open it.`,
        );
      }
      return;
  }
}

const COPY_INFIX = ' (before upgrade from schema ';
/** Another name for the copy of an upgrade that stopped halfway, so later upgrades never delete it. */
const UNFINISHED_INFIX = ' (before unfinished upgrade from schema ';

/** `work.db` → `work (before upgrade from schema 10, 2026-12-25 140312).db`, next to it. */
function upgradeCopyPath(filePath: string, stored: number, now: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  const date = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join('-');
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join('');
  const { dir, name, ext } = path.parse(filePath);
  for (let n = 1; ; n++) {
    const again = n === 1 ? '' : ` ${n}`;
    const p = path.join(dir, `${name}${COPY_INFIX}${stored}, ${date} ${time}${again})${ext}`);
    if (!fs.existsSync(p)) return p;
  }
}

/**
 * Copies the database as it is, including what is still in its `-wal`, before an upgrade changes
 * it. The copy gets its name only when it is complete.
 */
function copyBeforeUpgrade(filePath: string, stored: number): string {
  const copyPath = upgradeCopyPath(filePath, stored, new Date());
  const partial = `${copyPath}.part`;
  try {
    const db = new Database(filePath, { readonly: true, fileMustExist: true });
    try {
      // The name is longer than the database's: the `\\?\` form passes Windows' 260-character
      // limit.
      db.prepare('VACUUM INTO ?').run(path.toNamespacedPath(partial));
    } finally {
      db.close();
    }
    fs.renameSync(partial, copyPath);
  } catch (err) {
    removeQuietly(partial);
    throw new DatabaseOpenError(
      'no-copy',
      `The database ${filePath} must be upgraded for this version of ${APP_NAME}, and the copy ` +
        `that is made of it first failed: ${(err as Error).message}. It was left unchanged. Make ` +
        `sure that its folder can be written to and has room for the copy, then try again.`,
      { cause: err },
    );
  }
  return copyPath;
}

function removeQuietly(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // Open in another program: the next upgrade tries again.
  }
}

/**
 * Deletes the copies that earlier upgrades of `filePath` left, once `newest` is there. A copy that
 * was opened since then, by any version, stays: it may hold someone's work now.
 */
function removeOlderCopies(filePath: string, newest: string): void {
  const { dir, name, ext } = path.parse(filePath);
  const prefix = `${name}${COPY_INFIX}`;
  let files: string[];
  try {
    files = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const f of files) {
    if (!f.startsWith(prefix)) continue;
    const m = /^\d+, \d{4}-\d\d-\d\d \d{6}(?: \d+)?\)(.*)$/.exec(f.slice(prefix.length));
    if (!m) continue;
    const full = path.join(dir, f);
    if (m[1] === `${ext}.part`) removeQuietly(full);
    if (m[1] === ext && full !== newest && !wasOpened(full)) removeQuietly(full);
  }
}

/**
 * Whether the app has opened a copy that `VACUUM INTO` made: opening a database puts it in WAL
 * mode, which its header keeps (byte 18 is 2; a fresh copy has 1).
 */
function wasOpened(copy: string): boolean {
  try {
    const fd = fs.openSync(copy, 'r');
    try {
      const header = Buffer.alloc(20);
      fs.readSync(fd, header, 0, 20, 0);
      return header[18] !== 1;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return true; // can't tell: leave it
  }
}

/** Applies every migration not yet recorded; returns the ids it applied. */
export function runMigrations(db: Database.Database, migrations: readonly Migration[]): number[] {
  migrations.forEach((m, i) => {
    const prev = migrations[i - 1];
    if (!Number.isInteger(m.id) || m.id < 1 || (prev && m.id <= prev.id)) {
      throw new Error(`Migrations must have strictly increasing positive ids (at "${m.name}")`);
    }
  });

  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);
  const rows = db.prepare('SELECT id FROM schema_migrations').all() as { id: number }[];
  const applied = new Set(rows.map((r) => r.id));
  const record = db.prepare(
    'INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)',
  );

  const done: number[] = [];
  for (const m of migrations) {
    if (applied.has(m.id)) continue;
    const apply = db.transaction(() => {
      db.exec(m.sql);
      m.run?.(db);
      record.run(m.id, m.name, new Date().toISOString());
    });
    try {
      apply();
    } catch (err) {
      throw new Error(`Migration ${m.id} "${m.name}" failed: ${(err as Error).message}`, {
        cause: err,
      });
    }
    done.push(m.id);
  }
  return done;
}

/** Copies a database this build would upgrade; undefined when there is nothing to upgrade. */
function prepareUpgrade(
  filePath: string,
  info: DatabaseInfo,
  migrations: readonly Migration[],
  confirmUpgrade: OpenOptions['confirmUpgrade'],
): DatabaseUpgrade | undefined {
  const to = highestId(migrations);
  if (info.kind !== 'ours' || info.stored >= to) return undefined;
  const wal = fs.statSync(`${filePath}-wal`, { throwIfNoEntry: false })?.size ?? 0;
  if (confirmUpgrade?.(filePath, fs.statSync(filePath).size + wal) === false) {
    throw new DatabaseOpenError(
      'cancelled',
      `The database ${filePath} was not upgraded, so it can't be opened. It was left unchanged.`,
    );
  }
  return { from: info.stored, to, copyPath: copyBeforeUpgrade(filePath, info.stored) };
}

/**
 * What is left of the copy when an upgrade fails, and the error to report. If nothing was upgraded,
 * the copy adds nothing and each try would leave another one, so it goes. If some migrations went
 * through, an older version can't open the database any more: the copy is the only way back, stays
 * until the user deletes it, and is named in the error.
 */
function afterFailedUpgrade(
  filePath: string,
  upgrade: DatabaseUpgrade,
  migrations: readonly Migration[],
  err: unknown,
): unknown {
  const now = inspectDatabase(filePath, migrations);
  if (now.kind === 'ours' && now.stored === upgrade.from) {
    removeQuietly(upgrade.copyPath);
    return err;
  }
  let kept = upgrade.copyPath;
  const { dir, base } = path.parse(kept);
  const at = base.lastIndexOf(COPY_INFIX);
  const renamed = path.join(
    dir,
    base.slice(0, at) + UNFINISHED_INFIX + base.slice(at + COPY_INFIX.length),
  );
  try {
    fs.renameSync(kept, renamed);
    kept = renamed;
  } catch {
    // It keeps its first name.
  }
  return new Error(
    `${(err as Error).message}. The database was upgraded only in part. A copy of it as it was ` +
      `is kept: ${kept}`,
    { cause: err },
  );
}

/** The app's SQLite database: one file under userData, migrated on open. */
export class DatabaseService {
  private constructor(
    readonly path: string,
    readonly db: Database.Database,
    /** Set when opening the file upgraded it. */
    readonly upgrade?: DatabaseUpgrade,
  ) {}

  /**
   * Opens and migrates `filePath`. The file is looked at read-only first: `open` needs one of the
   * app's own databases that this build knows, `create` a missing or empty file, `openOrCreate`
   * either. Otherwise a `DatabaseOpenError` is thrown and the file is left exactly as it was:
   * journal mode and migrations come only after the check.
   *
   * A database of an older version is copied before it is upgraded, because an older
   * version can't open it afterwards. Only the newest copy of each database is kept.
   */
  static open(
    filePath: string,
    migrations: readonly Migration[] = MIGRATIONS,
    { mode = 'openOrCreate', keepCopy = true, confirmUpgrade }: OpenOptions = {},
  ): DatabaseService {
    const info = inspectDatabase(filePath, migrations);
    checkOpenable(filePath, info, mode, migrations);
    const upgrade = keepCopy
      ? prepareUpgrade(filePath, info, migrations, confirmUpgrade)
      : undefined;
    const db = new Database(filePath, { fileMustExist: info.kind !== 'missing' });
    try {
      db.pragma('journal_mode = WAL');
      db.pragma('foreign_keys = ON');
      // Bookkeeping writes (the assistant's audit rows) wait out a worker's short writes.
      db.pragma('busy_timeout = 5000');
      runMigrations(db, migrations);
    } catch (err) {
      db.close();
      throw upgrade ? afterFailedUpgrade(filePath, upgrade, migrations, err) : err;
    }
    if (upgrade) removeOlderCopies(filePath, upgrade.copyPath);
    return new DatabaseService(filePath, db, upgrade);
  }

  /** Highest applied migration id (0 if none). */
  get schemaVersion(): number {
    const row = this.db.prepare('SELECT MAX(id) AS v FROM schema_migrations').get() as {
      v: number | null;
    };
    return row.v ?? 0;
  }

  close(): void {
    if (this.db.open) this.db.close();
  }
}
