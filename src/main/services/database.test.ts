import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import {
  DatabaseOpenError,
  DatabaseService,
  inspectDatabase,
  runMigrations,
  type OpenMode,
} from './database';
import { MIGRATIONS, type Migration } from './migrations';
import { FIRST_MIGRATION } from './migrations/0001_init';
import {
  loadCalculationSetup,
  loadProjectTexts,
  replaceProjectTexts,
  replaceSetup,
  upsertLibrary,
} from './repositories';

const LATEST = MIGRATIONS.at(-1)!.id;
let dir: string;
let file: string;
const open: DatabaseService[] = [];

function openDb(migrations?: readonly Migration[]): DatabaseService {
  const svc = DatabaseService.open(file, migrations);
  open.push(svc);
  return svc;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-db-'));
  file = path.join(dir, 'test.db');
});

afterEach(() => {
  for (const svc of open.splice(0)) svc.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const tableNames = (svc: DatabaseService) =>
  (
    svc.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
      name: string;
    }[]
  ).map((r) => r.name);

describe('DatabaseService', () => {
  it('applies all migrations on a new file', () => {
    const svc = openDb();
    expect(svc.schemaVersion).toBe(LATEST);
    expect(svc.db.prepare('SELECT id, name FROM schema_migrations').all()).toEqual(
      MIGRATIONS.map((m) => ({ id: m.id, name: m.name })),
    );
    expect(svc.db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(svc.db.pragma('foreign_keys', { simple: true })).toBe(1);
  });

  it('upgrades a version 11 database, keeping what its projects hold', () => {
    const v11 = openDb(MIGRATIONS.filter((m) => m.id <= 11));
    expect(v11.schemaVersion).toBe(11);
    const project = upsertLibrary(v11.db, { name: 'Study', kind: 'project' });
    replaceProjectTexts(v11.db, 'goal-scope', project, { goal: 'Kept' });
    v11.close();
    const svc = openDb();
    expect(svc.schemaVersion).toBe(LATEST);
    expect(loadProjectTexts(svc.db, 'goal-scope', project)).toEqual({ goal: 'Kept' });
    expect(loadProjectTexts(svc.db, 'interpretation', project)).toEqual({});
    replaceProjectTexts(svc.db, 'interpretation', project, { summary: 'New' });
    expect(loadProjectTexts(svc.db, 'interpretation', project)).toEqual({ summary: 'New' });
  });

  it('upgrades a version 11 database with calculation setups, which have no sets', () => {
    const v11 = openDb(MIGRATIONS.filter((m) => m.id <= 11));
    const project = upsertLibrary(v11.db, { name: 'Study', kind: 'project' });
    v11.db
      .prepare(
        `INSERT INTO calculation_setups (id, library_id, name, calculation, per_sub_compartment,
           exclude_infrastructure, exclude_long_term, chart_options_json)
         VALUES (7, ?, 'Old', 'analyze', 0, 1, 0, '{}')`,
      )
      .run(project);
    v11.close();
    const svc = openDb();
    expect(svc.schemaVersion).toBe(LATEST);
    const old = loadCalculationSetup(svc.db, 7);
    expect(old).toMatchObject({ name: 'Old', excludeInfrastructure: true });
    expect(old).not.toHaveProperty('parameterSets');
    const parameterSets = {
      parameters: [{ level: 'project', library: 'Study', name: 'a' }],
      sets: [{ name: 'One', values: [1.5] }],
    } as const;
    replaceSetup(svc.db, 7, { ...old, parameterSets });
    expect(loadCalculationSetup(svc.db, 7)).toEqual({ ...old, parameterSets });
  });

  it('applies nothing when reopened', () => {
    openDb().close();
    const svc = openDb();
    expect(runMigrations(svc.db, MIGRATIONS)).toEqual([]);
    expect(svc.db.prepare('SELECT id FROM schema_migrations').all()).toHaveLength(LATEST);
  });

  it('rolls back a failing migration', () => {
    const bad: Migration = {
      id: LATEST + 1,
      name: 'bad',
      sql: 'CREATE TABLE t(x); SELECT * FROM no_such_table',
    };
    expect(() => openDb([...MIGRATIONS, bad])).toThrow(/bad/);
    const svc = openDb(MIGRATIONS);
    expect(tableNames(svc)).not.toContain('t');
    expect(svc.schemaVersion).toBe(LATEST);
  });

  it('rejects non-increasing migration ids', () => {
    const m = (id: number): Migration => ({ id, name: `m${id}`, sql: '' });
    expect(() => openDb([m(2), m(1)])).toThrow();
    expect(() => openDb([m(1), m(1)])).toThrow();
  });
});

describe('DatabaseService.open checks the file first', () => {
  const bytes = (f: string) => fs.readFileSync(f);
  const sideFiles = (f: string) => ['-wal', '-shm', '-journal'].filter((s) => fs.existsSync(f + s));

  function foreignFile(): string {
    const f = path.join(dir, 'other.sqlite');
    const db = new Database(f);
    db.exec('CREATE TABLE t (x); INSERT INTO t VALUES (1)');
    db.close();
    return f;
  }

  /** The `DatabaseOpenError` that `open` throws (fails the test if it opens). */
  function refusal(file: string, mode: OpenMode): DatabaseOpenError {
    try {
      DatabaseService.open(file, MIGRATIONS, { mode }).close();
    } catch (err) {
      expect(err).toBeInstanceOf(DatabaseOpenError);
      return err as DatabaseOpenError;
    }
    throw new Error(`${file} opened in ${mode} mode`);
  }

  it('refuses a missing file in open mode and creates nothing', () => {
    const err = refusal(file, 'open');
    expect(err.kind).toBe('not-found');
    expect(err.message).toMatch(/was not found\. It may have been moved or renamed/);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('opens an existing database in open mode', () => {
    openDb().close();
    const svc = DatabaseService.open(file, MIGRATIONS, { mode: 'open' });
    open.push(svc);
    expect(svc.schemaVersion).toBe(LATEST);
  });

  it('refuses another program’s SQLite file and leaves it as it was', () => {
    const f = foreignFile();
    const before = bytes(f);
    for (const mode of ['open', 'openOrCreate', 'create'] as const) {
      const err = refusal(f, mode);
      expect(err.kind).toBe('foreign');
      expect(err.message).toMatch(/is not a Flowtally database\. It was left unchanged/);
    }
    expect(bytes(f).equals(before)).toBe(true);
    expect(sideFiles(f)).toEqual([]);
    const db = new Database(f, { readonly: true });
    expect(db.pragma('journal_mode', { simple: true })).toBe('delete');
    db.close();
  });

  it('refuses a database whose migrations another program recorded, and leaves it as it was', () => {
    // Same migrations table, same ids: only the first one's name tells them apart.
    openDb([{ id: 1, name: 'init', sql: 'CREATE TABLE t (x)' }]).close();
    const before = bytes(file);
    for (const mode of ['open', 'openOrCreate', 'create'] as const) {
      expect(refusal(file, mode).kind).toBe('foreign');
    }
    expect(bytes(file).equals(before)).toBe(true);
  });

  it('marks its own databases in the first migration', () => {
    openDb().close();
    const db = new Database(file, { readonly: true });
    expect(db.prepare('SELECT name FROM schema_migrations WHERE id = 1').pluck().get()).toBe(
      'flowtally-init',
    );
    db.close();
    expect(inspectDatabase(file)).toEqual({ kind: 'ours', stored: LATEST });
  });

  it('refuses a file that is not SQLite', () => {
    const f = path.join(dir, 'notes.db');
    fs.writeFileSync(f, 'just some text, renamed to .db');
    expect(refusal(f, 'open').kind).toBe('foreign');
    expect(fs.readFileSync(f, 'utf8')).toBe('just some text, renamed to .db');
  });

  it('refuses a database a newer version has migrated', () => {
    const later: Migration = { id: 99, name: 'from the future', sql: 'CREATE TABLE future (x)' };
    openDb([...MIGRATIONS, later]).close();
    const before = bytes(file);
    const err = refusal(file, 'open');
    expect(err.kind).toBe('newer');
    expect(err.message).toBe(
      `The database ${file} was last used by a newer version of Flowtally (schema 99; this version ` +
        `knows up to ${LATEST}). Update the app, or open a copy.`,
    );
    expect(bytes(file).equals(before)).toBe(true);
  });

  it('opens and upgrades a database of an older version (v0.1.0 knew migrations 1-4)', () => {
    openDb(MIGRATIONS.slice(0, 4)).close();
    expect(inspectDatabase(file)).toEqual({ kind: 'ours', stored: 4 });
    const svc = DatabaseService.open(file, MIGRATIONS, { mode: 'open' });
    open.push(svc);
    expect(svc.schemaVersion).toBe(LATEST);
  });

  describe('a copy before an upgrade', () => {
    const copies = (): string[] =>
      fs.readdirSync(dir).filter((f) => /before (unfinished )?upgrade/.test(f));
    const m = (id: number): Migration => ({
      id,
      name: `m${id}`,
      sql: `CREATE TABLE t${id} (x); INSERT INTO t${id} VALUES (${id})`,
    });
    const init: Migration = { id: 1, name: FIRST_MIGRATION, sql: 'CREATE TABLE t (x)' };
    const at = (id: number): Migration[] => [
      init,
      ...Array.from({ length: id - 1 }, (_, i) => m(i + 2)),
    ];

    it('keeps the database as it was, next to it, and names the copy', () => {
      const old = openDb(at(2));
      old.db.exec('INSERT INTO t VALUES (42)');
      // Another connection still holds the file, so the row is only in the -wal.
      const svc = openDb(at(3));
      expect(svc.schemaVersion).toBe(3);
      expect(svc.upgrade).toMatchObject({ from: 2, to: 3 });
      expect(copies()).toEqual([path.basename(svc.upgrade!.copyPath)]);
      expect(copies()[0]).toMatch(
        /^test \(before upgrade from schema 2, \d{4}-\d\d-\d\d \d{6}\)\.db$/,
      );
      const copy = new Database(svc.upgrade!.copyPath, { readonly: true });
      expect(copy.prepare('SELECT x FROM t').pluck().all()).toEqual([42]);
      expect(copy.prepare('SELECT MAX(id) FROM schema_migrations').pluck().get()).toBe(2);
      expect(copy.pragma('integrity_check', { simple: true })).toBe('ok');
      copy.close();
    });

    it('makes none for a new database or one that is up to date', () => {
      expect(openDb(at(3)).upgrade).toBeUndefined();
      expect(openDb(at(3)).upgrade).toBeUndefined();
      expect(copies()).toEqual([]);
    });

    it('keeps only the newest, and never one that was opened or belongs to another database', () => {
      openDb(at(2)).close();
      const first = openDb(at(3));
      first.close();
      const other = path.join(dir, 'test 2.db');
      DatabaseService.open(other, at(2)).close();
      const others = DatabaseService.open(other, at(3));
      others.close();

      const second = openDb(at(4));
      second.close();
      expect(copies().sort()).toEqual(
        [others, second].map((s) => path.basename(s.upgrade!.copyPath)).sort(),
      );

      // Someone goes back to the copy with the version it belongs to, and works in it.
      DatabaseService.open(second.upgrade!.copyPath, at(3)).close();
      const third = openDb(at(5));
      third.close();
      expect(copies().sort()).toEqual(
        [others, second, third].map((s) => path.basename(s.upgrade!.copyPath)).sort(),
      );
    });

    it('does not upgrade when the copy fails, and says why', () => {
      openDb(at(2)).close();
      const before = bytes(file);
      const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
        throw new Error('disk full');
      });
      try {
        expect(() => openDb(at(3))).toThrow(
          /must be upgraded.*copy.*failed: disk full\. It was left unchanged/,
        );
      } finally {
        rename.mockRestore();
      }
      expect(bytes(file).equals(before)).toBe(true);
      expect(copies()).toEqual([]);
      expect(openDb(at(3)).schemaVersion).toBe(3);
    });

    it('an upgrade that fails leaves no copy behind when nothing was upgraded', () => {
      openDb(at(2)).close();
      openDb(at(3)).close();
      const kept = copies();
      const bad: Migration = { id: 4, name: 'bad', sql: 'SELECT * FROM no_such_table' };
      expect(() => openDb([...at(3), bad])).toThrow(/bad/);
      expect(copies()).toEqual(kept);
      // Migration 4 went through before 5 failed: the copy is the only way back.
      const half = [...at(4), { ...bad, id: 5 }];
      expect(() => openDb(half)).toThrow(
        /bad.*upgraded only in part.*test \(before unfinished upgrade from schema 3, /,
      );
      expect(copies()).toHaveLength(2);
      const wayBack = copies().find((f) => f.includes('unfinished'))!;
      // Neither another failure nor the upgrade that works in the end deletes it.
      expect(() => openDb(half)).toThrow(/bad/);
      expect(copies()).toHaveLength(2);
      const done = openDb(at(5));
      expect(copies().sort()).toEqual([wayBack, path.basename(done.upgrade!.copyPath)].sort());
      expect(inspectDatabase(path.join(dir, wayBack), at(5))).toEqual({ kind: 'ours', stored: 3 });
    });

    it('works in a deep folder, where the longer name passes 260 characters', () => {
      let deep = dir;
      while (deep.length < 215) deep = path.join(deep, 'x'.repeat(10));
      fs.mkdirSync(deep, { recursive: true });
      const f = path.join(deep, 'work.db');
      DatabaseService.open(f, at(2)).close();
      const svc = DatabaseService.open(f, at(3));
      svc.close();
      expect(`${svc.upgrade!.copyPath}.part`.length).toBeGreaterThan(260);
      expect(fs.existsSync(svc.upgrade!.copyPath)).toBe(true);
    });

    it('asks first when told to, and leaves the file alone on No', () => {
      openDb(at(2)).close();
      const before = bytes(file);
      const asked: [string, number][] = [];
      const ask = (yes: boolean) => (f: string, size: number) => {
        asked.push([f, size]);
        return yes;
      };
      try {
        DatabaseService.open(file, at(3), { confirmUpgrade: ask(false) }).close();
        throw new Error('opened');
      } catch (err) {
        expect((err as DatabaseOpenError).kind).toBe('cancelled');
      }
      expect(asked).toEqual([[file, before.length]]);
      expect(bytes(file).equals(before)).toBe(true);
      expect(copies()).toEqual([]);
      const svc = DatabaseService.open(file, at(3), { confirmUpgrade: ask(true) });
      open.push(svc);
      expect(svc.schemaVersion).toBe(3);
    });

    it('a throwaway copy is upgraded without another one', () => {
      openDb(at(2)).close();
      const svc = DatabaseService.open(file, at(3), { keepCopy: false });
      open.push(svc);
      expect(svc.upgrade).toBeUndefined();
      expect(copies()).toEqual([]);
    });
  });

  it('creates on a new path or an empty file, and refuses an existing database', () => {
    const svc = DatabaseService.open(file, MIGRATIONS, { mode: 'create' });
    open.push(svc);
    expect(svc.schemaVersion).toBe(LATEST);
    svc.close();
    const err = refusal(file, 'create');
    expect(err.kind).toBe('exists');
    expect(err.message).toMatch(/already exists\. Choose a new file name, or use Open database…/);
    const blank = path.join(dir, 'blank.db');
    fs.writeFileSync(blank, '');
    const fresh = DatabaseService.open(blank, MIGRATIONS, { mode: 'create' });
    open.push(fresh);
    expect(fresh.schemaVersion).toBe(LATEST);
  });

  it('open mode refuses an empty file, which create and openOrCreate start a database in', () => {
    fs.writeFileSync(file, '');
    const err = refusal(file, 'open');
    expect(err.kind).toBe('foreign');
    expect(err.message).toMatch(/is empty, not a Flowtally database.*New database…/);
    expect(fs.statSync(file).size).toBe(0);
    const svc = DatabaseService.open(file, MIGRATIONS, { mode: 'openOrCreate' });
    open.push(svc);
    expect(svc.schemaVersion).toBe(LATEST);
  });

  it('treats a SQLite file with only views, triggers or a stamp as another program’s', () => {
    const viewOnly = path.join(dir, 'view.db');
    let db = new Database(viewOnly);
    db.exec('CREATE VIEW v AS SELECT 1 AS x');
    db.close();
    const stamped = path.join(dir, 'stamped.db');
    db = new Database(stamped);
    db.pragma('application_id = 1234');
    db.close();
    for (const f of [viewOnly, stamped]) {
      expect(inspectDatabase(f)).toEqual({ kind: 'foreign' });
      const before = bytes(f);
      expect(refusal(f, 'create').kind).toBe('foreign');
      expect(bytes(f).equals(before)).toBe(true);
    }
  });
  it('classifies files without writing to them', () => {
    expect(inspectDatabase(file)).toEqual({ kind: 'missing' });
    expect(fs.existsSync(file)).toBe(false);
    const noTables = path.join(dir, 'no-tables.db');
    new Database(noTables).close();
    expect(inspectDatabase(noTables)).toEqual({ kind: 'empty' });
    expect(inspectDatabase(foreignFile())).toEqual({ kind: 'foreign' });
    // A schema_migrations table without migration 1 "init" is someone else's.
    const lookalike = path.join(dir, 'lookalike.db');
    const db = new Database(lookalike);
    db.exec(
      "CREATE TABLE schema_migrations (id INTEGER, name TEXT); INSERT INTO schema_migrations VALUES (1, 'other')",
    );
    db.close();
    expect(inspectDatabase(lookalike)).toEqual({ kind: 'foreign' });
  });
});
