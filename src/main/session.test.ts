import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseService } from './services/database';
import { MIGRATIONS } from './services/migrations';
import { AppSession } from './session';

let dir: string;
let session: AppSession | undefined;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-session-'));
});

afterEach(() => {
  session?.close();
  session = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

function start(): AppSession {
  session = new AppSession(
    {
      userData: dir,
      appVersion: '0.0.0-test',
      catalog: { checkedOn: '2026-01-01', entries: [] },
      onDownloadProgress: () => undefined,
    },
    path.join(dir, 'start.db'),
  );
  return session;
}

function makeDb(name: string): string {
  const file = path.join(dir, name);
  DatabaseService.open(file).close();
  return file;
}

describe('AppSession opening databases', () => {
  it('creates the startup database on first run', () => {
    const s = start();
    expect(s.info().dbPath).toBe(path.join(dir, 'start.db'));
    expect(s.recent()).toEqual([path.join(dir, 'start.db')]);
  });

  it('drops a recent database that was moved, and keeps the open one', () => {
    const s = start();
    const other = makeDb('other.db');
    s.open(other);
    expect(s.recent()).toEqual([other, path.join(dir, 'start.db')]);
    s.open(path.join(dir, 'start.db'));
    fs.renameSync(other, path.join(dir, 'moved.db'));

    expect(() => s.open(other)).toThrow(/was not found/);
    expect(fs.existsSync(other)).toBe(false);
    expect(s.recent()).toEqual([path.join(dir, 'start.db')]);
    expect(s.info().dbPath).toBe(path.join(dir, 'start.db'));
  });

  it('keeps the open database when the other file is refused', () => {
    const s = start();
    const foreign = path.join(dir, 'foreign.sqlite');
    const db = new Database(foreign);
    db.exec('CREATE TABLE t (x)');
    db.close();
    expect(() => s.open(foreign)).toThrow(/not a Flowtally database/);
    expect(s.info().dbPath).toBe(path.join(dir, 'start.db'));
    expect(s.database.db.open).toBe(true);
  });

  it('says that a database was upgraded, and leaves the open one when the user declines', () => {
    const old = path.join(dir, 'old.db');
    DatabaseService.open(old, MIGRATIONS.slice(0, 4)).close();
    let answer = false;
    session = new AppSession(
      {
        userData: dir,
        appVersion: '0.0.0-test',
        catalog: { checkedOn: '2026-01-01', entries: [] },
        onDownloadProgress: () => undefined,
        upgrades: { confirmUpgrade: () => answer },
      },
      path.join(dir, 'start.db'),
    );
    expect(session.upgrade).toBeUndefined();
    expect(() => session!.open(old)).toThrow(/was not upgraded/);
    expect(session.info().dbPath).toBe(path.join(dir, 'start.db'));
    answer = true;
    session.open(old);
    expect(session.upgrade?.from).toBe(4);
    expect(fs.existsSync(session.upgrade!.copyPath)).toBe(true);
  });

  it('New database… refuses an existing database, even the open one', () => {
    const s = start();
    const other = makeDb('other.db');
    expect(() => s.open(other, 'create')).toThrow(/Choose a new file name/);
    expect(() => s.open(path.join(dir, 'start.db'), 'create')).toThrow(/Choose a new file name/);
    const fresh = path.join(dir, 'new.db');
    expect(s.open(fresh, 'create').dbPath).toBe(fresh);
  });
});
