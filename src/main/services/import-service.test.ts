import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writePackage, type PackageContent } from '../../../test/helpers/jsonld-package';
import { DatabaseService } from './database';
import { importIntoDatabase } from './import-service';
import { getLibraryId, listProcesses, loadProcess, loadUnitTable } from './repositories';

// Made-up packages; names and numbers are invented.

let dir: string;
let svc: DatabaseService;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-import-'));
  svc = DatabaseService.open(path.join(dir, 'test.db'));
});

afterEach(() => {
  svc.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const pack = (name: string, content: PackageContent) =>
  writePackage(path.join(dir, `${name}.zip`), content);

const thing = (amount: number) =>
  pack('Demo', {
    processes: [
      { id: 'zz-1', name: 'Thing', amount, emissions: [{ flow: 'Fume', amount: 2, unit: 'g' }] },
    ],
  });

const methodNames = () =>
  (svc.db.prepare('SELECT name FROM methods ORDER BY id').all() as { name: string }[]).map(
    (m) => m.name,
  );

describe('importIntoDatabase', () => {
  it('stores a package and replaces its processes on re-import', async () => {
    const first = await importIntoDatabase(svc.db, thing(1));
    expect(first.summary.counts).toMatchObject({ process: 1 });
    expect(first.summary.replaced).toBeUndefined();
    const second = await importIntoDatabase(svc.db, thing(3));
    // The re-import replaced the stored process, and the record says so.
    expect(second.summary.replaced).toEqual({ process: 1 });
    const row = svc.db
      .prepare('SELECT replaced_json FROM imports WHERE id = ?')
      .get(second.importId);
    expect(row).toEqual({ replaced_json: '{"process":1}' });

    // The library is named after the file.
    const lib = getLibraryId(svc.db, 'Demo')!;
    const procs = listProcesses(svc.db, lib);
    expect(procs).toHaveLength(1);
    expect(loadProcess(svc.db, procs[0]!.id).products[0]?.amount).toBe(3);
    const imports = svc.db.prepare('SELECT COUNT(*) AS n FROM imports').get() as { n: number };
    expect(imports.n).toBe(2);
  });

  it('stores factors per reference unit, with the units the package brings', async () => {
    expect(loadUnitTable(svc.db).size).toBe(0);
    const { summary } = await importIntoDatabase(
      svc.db,
      pack('Method', {
        methods: [
          {
            id: 'm',
            name: 'Alpha Method',
            category: 'Warmth',
            refUnit: 'W',
            factors: [{ flow: 'Fume', value: 2, unit: 'g' }],
          },
        ],
      }),
    );
    expect(summary.counts).toMatchObject({ method: 1 });
    expect(loadUnitTable(svc.db).size).toBeGreaterThanOrEqual(2);
    const cf = svc.db.prepare('SELECT value_ref, unit_ref FROM cfs').get();
    expect(cf).toEqual({ value_ref: 2000, unit_ref: 'kg' });
  });

  it('keeps two methods of one package that share a name', async () => {
    const twin = (id: string, value: number) => ({
      id,
      name: 'Twin',
      category: 'Warmth',
      refUnit: 'W',
      factors: [{ flow: 'Fume', value, unit: 'g' }],
    });
    const file = pack('Twins', { methods: [twin('m1', 2), twin('m2', 3)] });
    const { summary } = await importIntoDatabase(svc.db, file);
    expect(summary.counts).toMatchObject({ method: 2 });
    expect(summary.diagnosticCounts['duplicate-name']).toBe(1);
    expect(methodNames()).toEqual(['Twin', 'Twin (2)']);
    // Again: both are replaced, none is added.
    expect((await importIntoDatabase(svc.db, file)).summary.replaced).toEqual({ method: 2 });
    expect(methodNames()).toEqual(['Twin', 'Twin (2)']);
  });

  it('refuses a file of no known format', async () => {
    const bad = path.join(dir, 'bad.txt');
    fs.writeFileSync(bad, 'not a known file');
    await expect(importIntoDatabase(svc.db, bad)).rejects.toThrow(/Unrecognised file format/);
    expect(svc.db.inTransaction).toBe(false);
  });

  it('rolls back everything when an import fails', async () => {
    // The import's own record is written last, after the units and the process.
    svc.db.exec(
      "CREATE TRIGGER stop BEFORE INSERT ON imports BEGIN SELECT RAISE(ABORT, 'stopped'); END",
    );
    await expect(importIntoDatabase(svc.db, thing(1))).rejects.toThrow('stopped');
    expect(svc.db.inTransaction).toBe(false);
    for (const table of ['units', 'processes', 'libraries', 'imports']) {
      const { n } = svc.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
      expect(n, table).toBe(0);
    }
  });
});
