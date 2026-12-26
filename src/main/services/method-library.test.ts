/** Method references carry their library (setups, project default methods). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CalculationSetup, Method } from '../../core/model';
import { DatabaseService } from './database';
import { MIGRATIONS } from './migrations';
import { findMethod, resolveMethod } from './model-loader';
import {
  goalScopeDoc,
  listLibraries,
  loadCalculationSetup,
  renameLibrary,
  saveCalculationSetup,
  saveMethod,
  setLibraryDefaultMethod,
  upsertLibrary,
} from './repositories';

let dir: string;
const open: DatabaseService[] = [];

function db(file = 'm.db', migrations = MIGRATIONS): DatabaseService {
  const svc = DatabaseService.open(path.join(dir, file), migrations);
  open.push(svc);
  return svc;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-method-lib-'));
});
afterEach(() => {
  for (const s of open.splice(0)) s.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const method = (name: string, nwSets: string[] = []): Method => ({
  name,
  useDamage: false,
  useNormalization: false,
  useWeighting: false,
  useAddition: false,
  impactCategories: [{ name: 'GW', unit: 'kg CO2 eq', factors: [] }],
  damageCategories: [],
  nwSets: nwSets.map((n) => ({ name: n, level: 'impact', normalization: [], weighting: [] })),
});

const setup = (m?: CalculationSetup['method']): CalculationSetup => ({
  name: 'S',
  calculation: 'analyze',
  ...(m && { method: m }),
  products: [],
  perSubCompartment: false,
  excludeInfrastructure: false,
  excludeLongTerm: false,
  chartOptions: {},
});

/** "Methods A" has M (NW set W) and U; "Methods B" has M (no NW set). */
function seedMethods(d: DatabaseService['db']): { project: number; a: number; b: number } {
  const project = upsertLibrary(d, { name: 'Project', kind: 'project' });
  const a = upsertLibrary(d, { name: 'Methods A', kind: 'library' });
  const b = upsertLibrary(d, { name: 'Methods B', kind: 'library' });
  saveMethod(d, a, method('M', ['W']));
  saveMethod(d, a, method('U'));
  saveMethod(d, b, method('M'));
  return { project, a, b };
}

describe('resolveMethod', () => {
  it('finds a library’s method, a unique name, and refuses an ambiguous or missing one', () => {
    const d = db().db;
    seedMethods(d);
    expect(resolveMethod(d, 'M', 'Methods B')).toMatchObject({ library: 'Methods B' });
    expect(resolveMethod(d, 'U')).toMatchObject({ library: 'Methods A' });
    expect(resolveMethod(d, 'M')).toEqual({
      error: 'ambiguous-method',
      message:
        'Several libraries have a method named "M" (Methods A, Methods B). Open the setup and choose one.',
    });
    expect(resolveMethod(d, 'U', 'Methods B')).toEqual({
      error: 'missing-method',
      message: 'Method "U" is not in library "Methods B"',
    });
    expect(resolveMethod(d, 'X')).toMatchObject({ error: 'missing-method' });
    expect(() => findMethod(d, 'M')).toThrow(/Several libraries/);
    expect(findMethod(d, 'M', 'Methods A')?.nwSets.map((n) => n.name)).toEqual(['W']);
  });
});

describe('setup method references', () => {
  it('keep their library, and a name-only reference is pinned when the name is unique', () => {
    const d = db().db;
    const { project } = seedMethods(d);
    const load = (s: CalculationSetup) =>
      loadCalculationSetup(d, saveCalculationSetup(d, project, s)).method;
    expect(load(setup({ method: 'M', nwSet: 'W', library: 'Methods A' }))).toEqual({
      method: 'M',
      nwSet: 'W',
      library: 'Methods A',
    });
    expect(load(setup({ method: 'U' }))).toEqual({ method: 'U', library: 'Methods A' });
    // A file's reference to a name two libraries have stays by name alone.
    expect(load(setup({ method: 'M' }))).toEqual({ method: 'M' });
    expect(load(setup())).toBeUndefined();
  });

  it('follow a library rename, as setup product lines do', () => {
    const d = db().db;
    const { project, a } = seedMethods(d);
    const id = saveCalculationSetup(d, project, setup({ method: 'M', library: 'Methods A' }));
    setLibraryDefaultMethod(d, project, { method: 'M', library: 'Methods A' });
    renameLibrary(d, a, 'Methods A2');
    expect(loadCalculationSetup(d, id).method).toEqual({ method: 'M', library: 'Methods A2' });
    expect(goalScopeDoc(d, project).defaultMethod).toEqual({ method: 'M', library: 'Methods A2' });
  });
});

describe('project default method', () => {
  it('is checked against the chosen library’s method and keeps that library', () => {
    const d = db().db;
    const { project } = seedMethods(d);
    const def = () => listLibraries(d).find((l) => l.id === project)!.defaultMethod;

    setLibraryDefaultMethod(d, project, { method: 'M', nwSet: 'W', library: 'Methods A' });
    expect(def()).toEqual({ method: 'M', nwSet: 'W', library: 'Methods A' });
    // B's M has no NW set W.
    expect(() =>
      setLibraryDefaultMethod(d, project, { method: 'M', nwSet: 'W', library: 'Methods B' }),
    ).toThrow('The method "M" has no NW set named "W"');
    expect(() => setLibraryDefaultMethod(d, project, { method: 'M' })).toThrow(
      'Several libraries have a method named "M". Choose one of them.',
    );
    setLibraryDefaultMethod(d, project, { method: 'U' });
    expect(def()).toEqual({ method: 'U', library: 'Methods A' });
    setLibraryDefaultMethod(d, project, undefined);
    expect(def()).toBeUndefined();
  });
});

describe('migration 10', () => {
  it('pins stored references whose method name is unique, and leaves ambiguous ones by name', () => {
    const v9 = MIGRATIONS.filter((m) => m.id <= 9);
    let svc = db('v9.db', v9);
    const { project } = seedMethods(svc.db);
    // What version 9 stored: names only.
    const insert = svc.db.prepare(
      `INSERT INTO calculation_setups (library_id, name, calculation, method, nw_set,
         per_sub_compartment, exclude_infrastructure, exclude_long_term, chart_options_json)
       VALUES (?, ?, 'analyze', ?, NULL, 0, 0, 0, '{}')`,
    );
    const unique = Number(insert.run(project, 'Unique', 'U').lastInsertRowid);
    const twice = Number(insert.run(project, 'Twice', 'M').lastInsertRowid);
    const gone = Number(insert.run(project, 'Gone', 'No such method').lastInsertRowid);
    svc.db.prepare('UPDATE libraries SET default_method = ? WHERE id = ?').run('U', project);
    svc.close();

    svc = db('v9.db');
    expect(loadCalculationSetup(svc.db, unique).method).toEqual({
      method: 'U',
      library: 'Methods A',
    });
    expect(loadCalculationSetup(svc.db, twice).method).toEqual({ method: 'M' });
    expect(loadCalculationSetup(svc.db, gone).method).toEqual({ method: 'No such method' });
    expect(goalScopeDoc(svc.db, project).defaultMethod).toEqual({
      method: 'U',
      library: 'Methods A',
    });
  });
});
