import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Parameter } from '../../core/model';
import { DatabaseService } from './database';
import { MIGRATIONS } from './migrations';
import {
  databaseParameterConflicts,
  importDatabaseParameters,
  loadDatabaseParameters,
  loadParameters,
  replaceDatabaseParameters,
} from './repositories';

// Database parameters belong to the whole database, one per name. Made-up values.

let dir: string;
const open: DatabaseService[] = [];

function db(file = 'p.db', migrations = MIGRATIONS): DatabaseService {
  const svc = DatabaseService.open(path.join(dir, file), migrations);
  open.push(svc);
  return svc;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-db-params-'));
});
afterEach(() => {
  for (const s of open.splice(0)) s.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const input = (name: string, value: number, extra: object = {}): Parameter => ({
  kind: 'input',
  scope: 'database',
  name,
  value,
  hidden: false,
  ...extra,
});
const calc = (name: string, expression: string): Parameter => ({
  kind: 'calculated',
  scope: 'database',
  name,
  expression,
});
/** `name = value` or `name = expression`, for short comparisons. */
const brief = (params: readonly Parameter[]) =>
  params.map((p) => `${p.name} = ${p.kind === 'input' ? p.value : p.expression}`);

describe('migration 11', () => {
  /** Stores library parameters as version 10 did, then upgrades. */
  function upgrade(
    libraries: Record<string, readonly (readonly [string, string, number | string, object?])[]>,
  ) {
    let svc = db(
      'v10.db',
      MIGRATIONS.filter((m) => m.id <= 10),
    );
    const lib = svc.db.prepare('INSERT INTO libraries (name, kind) VALUES (?, ?)');
    const par = svc.db.prepare(
      `INSERT INTO parameters (library_id, idx, scope, kind, name, value, expression, dist, comment,
         sd2, min, max)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const ids: Record<string, number> = {};
    for (const [name, params] of Object.entries(libraries)) {
      const id = Number(lib.run(name, 'project').lastInsertRowid);
      ids[name] = id;
      params.forEach(([scope, p, v, extra], i) => {
        const o = (extra ?? {}) as { dist?: string; comment?: string; zeros?: boolean };
        const zero = o.zeros ? 0 : null;
        const isInput = typeof v === 'number';
        par.run(
          id,
          i,
          scope,
          isInput ? 'input' : 'calculated',
          p,
          isInput ? v : null,
          isInput ? null : v,
          o.dist ?? null,
          o.comment ?? null,
          zero,
          zero,
          zero,
        );
      });
    }
    svc.close();
    svc = db('v10.db');
    return {
      database: brief(loadDatabaseParameters(svc.db)),
      of: (name: string) => brief(loadParameters(svc.db, ids[name]!)),
      comment: (name: string, parameter: string) =>
        loadParameters(svc.db, ids[name]!).find((p) => p.name === parameter)?.comment,
      scopes: (svc.db.prepare('SELECT DISTINCT scope FROM parameters').all() as { scope: string }[])
        .map((r) => r.scope)
        .sort(),
    };
  }

  it('moves them out of their libraries and merges the same definition', () => {
    const r = upgrade({
      A: [
        ['database', 'grid', 2, { comment: 'from A' }],
        ['project', 'own', 1],
      ],
      B: [
        ['database', 'GRID', 2, { dist: 'undefined', comment: 'another comment' }],
        ['database', 'loss', 'grid * 0.1'],
      ],
    });
    expect(r.database).toEqual(['grid = 2', 'loss = grid * 0.1']);
    expect(r.of('A')).toEqual(['own = 1']);
    expect(r.of('B')).toEqual([]);
    expect(r.scopes).toEqual(['project']);
  });

  it('keeps the oldest library’s definition; another library keeps its own as a project parameter', () => {
    const r = upgrade({
      A: [['database', 'grid', 2]],
      B: [
        ['database', 'grid', 5],
        ['database', 'same', 1],
      ],
      C: [['database', 'grid', 2]],
    });
    expect(r.database).toEqual(['grid = 2', 'same = 1']);
    expect(r.of('B')).toEqual(['grid = 5']);
    expect(r.comment('B', 'grid')).toMatch(/^Own value, kept when .* which has 2\.$/);
    expect(r.of('C')).toEqual([]);
  });

  it('keeps what that library calculated from its own value', () => {
    // In B, loss was 5 * 0.1. The database's loss sees grid = 2, so B needs its own.
    const r = upgrade({
      A: [['database', 'grid', 2]],
      B: [
        ['database', 'grid', 5],
        ['database', 'loss', 'grid * 0.1'],
      ],
    });
    expect(r.database).toEqual(['grid = 2', 'loss = grid * 0.1']);
    expect(r.of('B')).toEqual(['grid = 5', 'loss = grid * 0.1']);
  });

  it('keeps the result of a formula that would see the library’s project parameter instead', () => {
    // B's loss was 5 * 0.1, from the database's grid; as a project parameter it would be 7 * 0.1.
    // x and y would become a cycle.
    const r = upgrade({
      A: [
        ['database', 'grid', 2],
        ['database', 'x', 1],
      ],
      B: [
        ['project', 'Grid', 7],
        ['project', 'y', 'x * 2'],
        ['database', 'grid', 5],
        ['database', 'loss', 'grid * 0.1'],
        ['database', 'more', 'loss + 1'],
        ['database', 'y', 3],
        ['database', 'x', 'y + 1'],
      ],
    });
    expect(r.database).toEqual([
      'grid = 2',
      'x = 1',
      'loss = grid * 0.1',
      'more = loss + 1',
      'y = 3',
    ]);
    expect(r.of('B')).toEqual(['Grid = 7', 'y = x * 2', 'loss = 0.5', 'more = loss + 1', 'x = 4']);
    expect(r.comment('B', 'loss')).toMatch(
      /which has = grid \* 0\.1\. Was calculated: grid \* 0\.1\./,
    );
  });

  it('compares names as the engine does, and ignores uncertainty fields that aren’t used', () => {
    const r = upgrade({
      A: [
        ['database', 'Énergie', 2],
        ['database', 'same', 1],
      ],
      B: [
        ['database', 'énergie', 2],
        ['database', ' same', 1, { dist: 'undefined', zeros: true }],
      ],
    });
    expect(r.database).toEqual(['Énergie = 2', 'same = 1']);
    expect(r.of('B')).toEqual([]);
  });

  it('drops a definition the library’s own project parameter hid', () => {
    const r = upgrade({
      A: [['database', 'grid', 2]],
      B: [
        ['project', 'Grid', 7],
        ['database', 'grid', 5],
      ],
    });
    expect(r.database).toEqual(['grid = 2']);
    expect(r.of('B')).toEqual(['Grid = 7']);
  });

  it('uses the first of two within one library, as calculations did', () => {
    const r = upgrade({
      A: [
        ['database', 'grid', 2],
        ['database', 'Grid', 9],
      ],
    });
    expect(r.database).toEqual(['grid = 2']);
    expect(r.of('A')).toEqual([]);
  });
});

describe('database parameters', () => {
  it('stores them in order with every field, and refuses two of one name', () => {
    const { db: d } = db();
    const list = [
      input('grid', 2, { uncertainty: { distribution: 'lognormal', sd2: 1.2 }, comment: 'c' }),
      calc('loss', 'grid * 0.1'),
      input('hid', 1, { hidden: true }),
    ];
    replaceDatabaseParameters(d, list);
    expect(loadDatabaseParameters(d)).toEqual(list);
    expect(() => replaceDatabaseParameters(d, [input('a', 1), input('A', 2)])).toThrow(
      /Two database parameters are named "A"/,
    );
    expect(loadDatabaseParameters(d)).toEqual(list);
  });

  it('asks only about names with another definition', () => {
    const { db: d } = db();
    replaceDatabaseParameters(d, [input('grid', 2), input('same', 1), calc('f', 'grid')]);
    const file = [
      input('Grid', 5),
      // Some programs write zeros for a parameter without uncertainty.
      input('same', 1, {
        comment: 'only the comment differs',
        uncertainty: { distribution: 'undefined', sd2: 0, min: 0, max: 0 },
      }),
      input('f', 3), // an input parameter here, a calculated one in the database
      input('new', 4),
      { ...input('grid', 8), scope: 'project' } as Parameter,
    ];
    expect(databaseParameterConflicts(d, file).map((c) => brief([c.current, c.imported]))).toEqual([
      ['grid = 2', 'Grid = 5'],
      ['f = grid', 'f = 3'],
    ]);
  });

  it('skips by default, replaces the chosen ones and always adds new ones', () => {
    const { db: d } = db();
    replaceDatabaseParameters(d, [input('grid', 2), input('loss', 1)]);
    const file = [input('grid', 5), input('loss', 3), input('new', 4)];

    const first = importDatabaseParameters(d, file);
    expect(first.replaced).toBe(0);
    expect(first.kept.map((k) => k.imported.name)).toEqual(['grid', 'loss']);
    expect(brief(loadDatabaseParameters(d))).toEqual(['grid = 2', 'loss = 1', 'new = 4']);

    const second = importDatabaseParameters(d, file, ['GRID']);
    expect(second.replaced).toBe(1);
    expect(second.kept.map((k) => k.imported.name)).toEqual(['loss']);
    expect(brief(loadDatabaseParameters(d))).toEqual(['grid = 5', 'loss = 1', 'new = 4']);

    expect(importDatabaseParameters(d, file, 'all')).toEqual({ replaced: 1, kept: [] });
    expect(brief(loadDatabaseParameters(d))).toEqual(['grid = 5', 'loss = 3', 'new = 4']);
  });

  it('takes the first of a name a file repeats, and reports the other', () => {
    const { db: d } = db();
    const r = importDatabaseParameters(d, [input('a', 1), input('A', 2), input('a', 1)], 'all');
    expect(brief(loadDatabaseParameters(d))).toEqual(['a = 1']);
    expect(r.kept).toHaveLength(1);
  });
});
