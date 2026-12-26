import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ImportSummary } from '../../core/model';
import { buildDemoDatabase, DEMO } from '../../../test/helpers/demo-db';
import { DatabaseService } from './database';
import {
  libraryCreate,
  libraryDelete,
  libraryRename,
  librarySetDefaultMethod,
} from './library-api';
import {
  getImport,
  getLibraryId,
  listImportDiagnostics,
  listImports,
  listLibraries,
  saveImport,
  upsertLibrary,
} from './repositories';

let dir: string;
let svc: DatabaseService;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-hist-'));
  buildDemoDatabase(path.join(dir, 't.db'));
  svc = DatabaseService.open(path.join(dir, 't.db'));
});
afterEach(() => {
  svc.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function summary(over: Partial<ImportSummary> = {}): ImportSummary {
  return {
    format: 'olca-jsonld',
    frontEnd: 'zip',
    kind: 'processes',
    project: 'P',
    truncated: false,
    lastRow: 10,
    counts: { processes: 3 },
    diagnosticCounts: { 'bad-unit': 5, 'odd-name': 2, note: 1 },
    diagnostics: [
      { severity: 'error', code: 'bad-unit', row: 4, item: 'Steel_100%', message: 'Unknown unit' },
      { severity: 'error', code: 'bad-unit', row: 9, item: 'Iron', message: 'Unknown unit' },
      { severity: 'warning', code: 'odd-name', message: 'Odd name here' },
      { severity: 'info', code: 'note', message: 'Just a note' },
    ],
    ...over,
  } as ImportSummary;
}

describe('import history', () => {
  it('lists newest first with library names, severity sums and a deleted library', () => {
    const db = svc.db;
    const lib = upsertLibrary(db, { name: 'Imported', kind: 'library' });
    const a = saveImport(
      db,
      'C:/data/a.zip'.replaceAll('/', String.fromCharCode(92)),
      summary(),
      lib,
    );
    const b = saveImport(db, '/tmp/b.xlsx', summary({ truncated: true, incompleteItem: 'X' }));
    const list = listImports(db);
    expect(list.map((i) => i.id)).toEqual([b, a]);
    expect(list[1]).toMatchObject({
      fileName: 'a.zip',
      library: 'Imported',
      errors: 5,
      warnings: 2,
      truncated: false,
    });
    expect(list[0]).toMatchObject({ fileName: 'b.xlsx', truncated: true, incompleteItem: 'X' });
    expect(list[0]!.library).toBeUndefined();
    libraryDelete(db, { id: lib });
    const after = listImports(db).find((i) => i.id === a)!;
    expect(after.library).toBeUndefined();
    expect(after.libraryId).toBeUndefined();
  });

  it('gets one import and rejects unknown ids', () => {
    const id = saveImport(svc.db, 'f.zip', summary());
    expect(getImport(svc.db, id)).toMatchObject({
      lastRow: 10,
      keptDiagnostics: 4,
    });
    expect(() => getImport(svc.db, 9999)).toThrow(/does not exist/);
  });

  it('filters, pages and escapes diagnostics', () => {
    const id = saveImport(svc.db, 'f.zip', summary());
    const all = listImportDiagnostics(svc.db, { importId: id });
    expect(all.total).toBe(4);
    expect(all.items[0]).toMatchObject({ code: 'bad-unit', row: 4 });
    expect(listImportDiagnostics(svc.db, { importId: id, severity: 'error' }).total).toBe(2);
    expect(listImportDiagnostics(svc.db, { importId: id, code: 'note' }).items).toHaveLength(1);
    expect(listImportDiagnostics(svc.db, { importId: id, text: 'ODD NAME' }).total).toBe(1);
    expect(listImportDiagnostics(svc.db, { importId: id, text: 'iron' }).total).toBe(1);
    expect(listImportDiagnostics(svc.db, { importId: id, text: '%' }).total).toBe(1);
    expect(listImportDiagnostics(svc.db, { importId: id, text: 'S__el' }).total).toBe(0);
    expect(listImportDiagnostics(svc.db, { importId: id, text: '100%' }).total).toBe(1);
    const page = listImportDiagnostics(svc.db, { importId: id, offset: 1, limit: 2 });
    expect(page.total).toBe(4);
    expect(page.items).toHaveLength(2);
    expect(page.items[0]!.row).toBe(9);
  });
});

describe('library rename and delete', () => {
  it('trims, enforces uniqueness and updates setup products', () => {
    const db = svc.db;
    const id = getLibraryId(db, DEMO.project)!;
    const other = getLibraryId(db, DEMO.background)!;
    const count = (p: string) =>
      (
        db.prepare('SELECT COUNT(*) AS n FROM setup_products WHERE project = ?').get(p) as {
          n: number;
        }
      ).n;
    const setup = db.prepare('SELECT id FROM calculation_setups LIMIT 1').get() as { id: number };
    db.prepare('UPDATE setup_products SET project = ? WHERE setup_id = ?').run(
      DEMO.project,
      setup.id,
    );
    expect(() => libraryRename(db, { id, name: '  ' })).toThrow(/empty/);
    expect(() => libraryRename(db, { id, name: 'x'.repeat(201) })).toThrow(/at most/);
    expect(() => libraryRename(db, { id, name: DEMO.background.toUpperCase() })).toThrow(
      /already exists/,
    );
    const info = libraryRename(db, { id, name: '  Renamed  ' });
    expect(info.name).toBe('Renamed');
    expect(count('Renamed')).toBeGreaterThan(0);
    expect(
      (
        db
          .prepare('SELECT COUNT(*) AS n FROM setup_products WHERE project = ?')
          .get(DEMO.project) as { n: number }
      ).n,
    ).toBe(0);
    expect(libraryRename(db, { id, name: 'renamed' }).name).toBe('renamed');
    expect(getLibraryId(db, DEMO.background)).toBe(other);
  });

  it('delete cascades contents and keeps history rows', () => {
    const db = svc.db;
    const id = getLibraryId(db, DEMO.project)!;
    const imp = saveImport(db, 'f.zip', summary(), id);
    libraryDelete(db, { id });
    expect(listLibraries(db).some((l) => l.id === id)).toBe(false);
    const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
    expect(n(`SELECT COUNT(*) AS n FROM calculation_setups WHERE library_id = ${id}`)).toBe(0);
    expect(n(`SELECT COUNT(*) AS n FROM processes WHERE library_id = ${id}`)).toBe(0);
    expect(getImport(db, imp).library).toBeUndefined();
    expect(() => libraryDelete(db, { id })).toThrow(/does not exist/);
  });
});

describe('library default method', () => {
  it('sets, keeps over a rename, and clears', () => {
    const db = svc.db;
    const id = getLibraryId(db, DEMO.project)!;
    expect(listLibraries(db).find((l) => l.id === id)!.defaultMethod).toBeUndefined();
    const info = librarySetDefaultMethod(db, {
      id,
      method: { method: DEMO.method, nwSet: DEMO.nwSet },
    });
    // A name-only reference to a uniquely named method is pinned to its library.
    const pinned = { method: DEMO.method, nwSet: DEMO.nwSet, library: DEMO.methods };
    expect(info.defaultMethod).toEqual(pinned);
    expect(libraryRename(db, { id, name: 'Renamed' }).defaultMethod).toEqual(pinned);
    expect(
      librarySetDefaultMethod(db, { id, method: { method: DEMO.method } }).defaultMethod,
    ).toEqual({ method: DEMO.method, library: DEMO.methods });
    expect(librarySetDefaultMethod(db, { id }).defaultMethod).toBeUndefined();
  });

  it('refuses unknown methods and NW sets, and libraries that are not projects', () => {
    const db = svc.db;
    const id = getLibraryId(db, DEMO.project)!;
    expect(() => librarySetDefaultMethod(db, { id, method: { method: 'No such method' } })).toThrow(
      /no method named/,
    );
    expect(() =>
      librarySetDefaultMethod(db, { id, method: { method: DEMO.method, nwSet: 'No such set' } }),
    ).toThrow(/no NW set/);
    const bg = getLibraryId(db, DEMO.background)!;
    expect(() => librarySetDefaultMethod(db, { id: bg, method: { method: DEMO.method } })).toThrow(
      /Only a project library/,
    );
    expect(() => librarySetDefaultMethod(db, { id: 99999 })).toThrow(/does not exist/);
    expect(listLibraries(db).find((l) => l.id === id)!.defaultMethod).toBeUndefined();
  });
});

describe('library create', () => {
  it('creates an empty project with the rename rules for its name', () => {
    const db = svc.db;
    const before = listLibraries(db).length;
    const info = libraryCreate(db, { name: '  PET bottle study  ', comment: ' Made up ' });
    expect(info).toMatchObject({
      name: 'PET bottle study',
      kind: 'project',
      editable: true,
      comment: 'Made up',
      counts: { processes: 0, stages: 0, setups: 0, methods: 0 },
    });
    expect(info.defaultMethod).toBeUndefined();
    expect(listLibraries(db)).toHaveLength(before + 1);
    expect(libraryCreate(db, { name: 'No comment', comment: '  ' }).comment).toBeUndefined();
  });

  it('refuses empty, long and clashing names (any kind, ignoring case) and bad input', () => {
    const db = svc.db;
    const before = listLibraries(db).length;
    expect(() => libraryCreate(db, { name: '   ' })).toThrow(/empty/);
    expect(() => libraryCreate(db, { name: 'x'.repeat(201) })).toThrow(/at most/);
    expect(() => libraryCreate(db, { name: DEMO.background.toLowerCase() })).toThrow(
      new RegExp(`"${DEMO.background}" already exists`),
    );
    expect(() => libraryCreate(db, { name: ` ${DEMO.project.toUpperCase()} ` })).toThrow(
      /already exists/,
    );
    expect(() => libraryCreate(db, { name: 7 } as never)).toThrow(/name is required/);
    expect(() => libraryCreate(db, undefined as never)).toThrow(/name is required/);
    expect(() => libraryCreate(db, { name: 'A', comment: 3 } as never)).toThrow(/Invalid comment/);
    expect(() => libraryCreate(db, { name: 'A', comment: 'x'.repeat(2001) })).toThrow(/at most/);
    expect(listLibraries(db)).toHaveLength(before);
  });

  it('accepts a name of exactly 200 characters, and a new project works as a project', () => {
    const db = svc.db;
    const info = libraryCreate(db, { name: 'p'.repeat(200) });
    expect(info.name).toHaveLength(200);
    expect(
      librarySetDefaultMethod(db, { id: info.id, method: { method: DEMO.method } }),
    ).toMatchObject({ defaultMethod: { method: DEMO.method } });
  });
});
