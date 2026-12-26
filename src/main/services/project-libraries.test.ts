import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EngineError, calculate, type EngineDiagnostic } from '../../core/engine';
import type { CalculationSetup, Process, Unit } from '../../core/model';
import type { EditChanged } from '../../shared/dto';
import { withLibraryHints } from '../calc/library-hints';
import * as api from './data-api';
import { DatabaseService } from './database';
import { EditHistory } from './edit-history';
import { defaultLibraries, loadModel } from './model-loader';
import {
  deleteLibrary,
  loadProjectLibraries,
  providersByName,
  replaceProjectLibraries,
  saveProcess,
  saveUnits,
  upsertLibrary,
} from './repositories';

/**
 * The libraries a calculation links to by default. A made-up model with hand-computed results:
 * project P's "Use" makes 1 kg Service from 1 kg Part; LibA's Part emits 1 kg CO2, LibB's 2 kg; the
 * aggregated library Agg has no Part.
 */

let dir: string;
let svc: DatabaseService;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-projlibs-'));
  svc = DatabaseService.open(path.join(dir, 'test.db'));
});
afterEach(() => {
  svc.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const kg: Unit = {
  name: 'kg',
  factor: 1,
  referenceUnit: 'kg',
  quantity: 'Mass',
  metric: true,
  calculate: true,
  edit: false,
};

const proc = (name: string, product: string, p: Partial<Process> = {}): Process => ({
  kind: 'unit',
  categoryType: 'Material',
  name,
  infrastructure: false,
  metadata: {},
  externalDocuments: [],
  literatureReferences: [],
  products: [
    {
      name: product,
      amount: 1,
      unit: 'kg',
      allocation: 100,
      wasteType: 'not defined',
      category: '',
    },
  ],
  technosphere: [],
  elementary: [],
  wasteFractions: [],
  parameters: [],
  ...p,
});

const co2 = (amount: number): Partial<Process> => ({
  elementary: [
    {
      section: 'emissionsToAir',
      substance: 'CO2',
      subCompartment: '(unspecified)',
      amount,
      unit: 'kg',
    },
  ],
});

const setupFor = (...projects: string[]): CalculationSetup => ({
  name: 'Run',
  calculation: 'analyze',
  products: projects.map((project) => ({ amount: 1, unit: 'kg', product: 'Service', project })),
  perSubCompartment: false,
  excludeInfrastructure: false,
  excludeLongTerm: false,
  chartOptions: {},
});

/** The ids of P, Agg, LibA, LibB, P2. */
function seed() {
  const db = svc.db;
  saveUnits(db, [kg]);
  const p = upsertLibrary(db, { name: 'P', kind: 'project' });
  const agg = upsertLibrary(db, { name: 'Agg', kind: 'aggregated' });
  const libA = upsertLibrary(db, { name: 'LibA', kind: 'library' });
  const libB = upsertLibrary(db, { name: 'LibB', kind: 'library' });
  const p2 = upsertLibrary(db, { name: 'P2', kind: 'project' });
  saveProcess(
    db,
    p,
    proc('Use', 'Service', {
      technosphere: [{ section: 'materialsFuels', name: 'Part', amount: 1, unit: 'kg' }],
    }),
  );
  saveProcess(db, libA, proc('Part A', 'Part', co2(1)));
  saveProcess(db, libB, proc('Part B', 'Part', co2(2)));
  return { p, agg, libA, libB, p2 };
}

/** The inventory's CO2 (kg) of 1 kg Service, linked over `libraries`. */
function co2Of(libraries: readonly string[], setup = setupFor('P')): number {
  const r = calculate(loadModel(svc.db, libraries), setup, undefined);
  const i = r.system.flows.findIndex((f) => f.substance === 'CO2');
  return i < 0 ? 0 : r.columns[0]!.inventory[i]!;
}

describe('default link libraries', () => {
  it("without saved lists: the products' projects in line order, then every aggregated library", () => {
    seed();
    expect(defaultLibraries(svc.db, setupFor('P'))).toEqual(['P', 'Agg']);
    expect(defaultLibraries(svc.db, setupFor('P2', 'P'))).toEqual(['P2', 'P', 'Agg']);
  });

  it('without saved lists, Part is in no loaded library: missing provider', () => {
    seed();
    let error: unknown;
    try {
      calculate(
        loadModel(svc.db, defaultLibraries(svc.db, setupFor('P'))),
        setupFor('P'),
        undefined,
      );
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(EngineError);
    expect((error as EngineError).diagnostics.map((d) => d.code)).toContain('missing-provider');
  });

  it('links to the earliest library of the order: LibA 1 kg CO2, LibB 2 kg', () => {
    seed();
    expect(co2Of(['P', 'LibA'])).toBeCloseTo(1, 12);
    expect(co2Of(['P', 'LibB', 'LibA'])).toBeCloseTo(2, 12);
    expect(co2Of(['P', 'LibA', 'LibB'])).toBeCloseTo(1, 12);
  });

  it("the consumer's own library wins over the order", () => {
    const { p, agg } = seed();
    saveProcess(svc.db, p, proc('Own part', 'Part', co2(5)));
    saveProcess(svc.db, agg, proc('Agg part', 'Part', co2(7)));
    expect(co2Of(['Agg', 'P'])).toBeCloseTo(5, 12);
  });
});

describe('project library lists', () => {
  it('a saved list replaces the aggregated default; the order decides the provider', () => {
    const { p, libA, libB } = seed();
    replaceProjectLibraries(svc.db, p, [libA]);
    const one = defaultLibraries(svc.db, setupFor('P'));
    expect(one).toEqual(['P', 'LibA']);
    expect(co2Of(one)).toBeCloseTo(1, 12);

    replaceProjectLibraries(svc.db, p, [libB, libA]);
    const two = defaultLibraries(svc.db, setupFor('P'));
    expect(two).toEqual(['P', 'LibB', 'LibA']);
    expect(co2Of(two)).toBeCloseTo(2, 12);
    expect(loadProjectLibraries(svc.db, p).map((l) => l.name)).toEqual(['LibB', 'LibA']);
  });

  it('an empty saved list is the default', () => {
    const { p, libA } = seed();
    replaceProjectLibraries(svc.db, p, [libA]);
    replaceProjectLibraries(svc.db, p, []);
    expect(loadProjectLibraries(svc.db, p)).toEqual([]);
    expect(defaultLibraries(svc.db, setupFor('P'))).toEqual(['P', 'Agg']);
  });

  it('several projects: projects first, then each list in line order, without duplicates', () => {
    const { p, p2, libA, libB, agg } = seed();
    replaceProjectLibraries(svc.db, p2, [libB, agg]);
    replaceProjectLibraries(svc.db, p, [libA, libB]);
    expect(defaultLibraries(svc.db, setupFor('P2', 'P'))).toEqual([
      'P2',
      'P',
      'LibB',
      'Agg',
      'LibA',
    ]);
  });

  it('a library that is not a project gets the aggregated default', () => {
    seed();
    expect(defaultLibraries(svc.db, setupFor('LibA'))).toEqual(['LibA', 'Agg']);
  });

  it('deleting a listed library removes it from the list; renaming keeps it', () => {
    const { p, libA, libB } = seed();
    replaceProjectLibraries(svc.db, p, [libA, libB]);
    svc.db.prepare("UPDATE libraries SET name = 'LibA2' WHERE id = ?").run(libA);
    deleteLibrary(svc.db, libB);
    expect(loadProjectLibraries(svc.db, p).map((l) => l.name)).toEqual(['LibA2']);
  });

  it('a project cannot list itself', () => {
    const { p } = seed();
    expect(() => replaceProjectLibraries(svc.db, p, [p])).toThrow(/CHECK/);
  });

  it('providersByName names every library that provides a product', () => {
    seed();
    expect([...providersByName(svc.db, ['part ', 'Service', 'Nothing', ''])]).toEqual([
      ['part ', ['LibA', 'LibB']],
      ['Service', ['P']],
      ['Nothing', []],
    ]);
  });
});

describe('project-libraries IPC API, resolve and hints', () => {
  const context = () => {
    const events: EditChanged[] = [];
    const history = new EditHistory(() => svc.db, 5);
    const ctx: api.DataContext = { db: svc.db, history, changed: (e) => events.push(e) };
    return { ctx, events, history };
  };

  it('gets the default, saves a list as one undo step, undoes and redoes it', () => {
    const { p, libA, libB } = seed();
    const doc = api.projectLibrariesGet(svc.db, p);
    expect(doc).toMatchObject({ library: 'P', kind: 'project', editable: true, isDefault: true });
    expect(doc.linked.map((l) => l.name)).toEqual(['Agg']);
    expect(doc.available.map((l) => l.name)).toEqual(['Agg', 'LibA', 'LibB', 'P2']);

    const { ctx, events, history } = context();
    const saved = api.projectLibrariesSave(ctx, p, [libB, libA]);
    expect(saved.isDefault).toBe(false);
    expect(saved.linked.map((l) => l.name)).toEqual(['LibB', 'LibA']);
    expect(events.at(-1)?.changed).toEqual([{ kind: 'project-libraries', id: p, libraryId: p }]);
    expect(history.state().undoLabel).toBe('Edit libraries of "P"');

    history.undo();
    expect(api.projectLibrariesGet(svc.db, p).isDefault).toBe(true);
    history.redo();
    expect(api.projectLibrariesGet(svc.db, p).linked.map((l) => l.name)).toEqual(['LibB', 'LibA']);
  });

  it('undo leaves out a listed library deleted since', () => {
    const { p, libA, libB } = seed();
    const { ctx, history } = context();
    api.projectLibrariesSave(ctx, p, [libA]);
    api.projectLibrariesSave(ctx, p, [libA, libB]);
    deleteLibrary(svc.db, libA);
    history.undo();
    expect(loadProjectLibraries(svc.db, p)).toEqual([]);
  });

  it('refuses a non-project, itself, duplicates, unknown ids and bad input', () => {
    const { p, libA, agg } = seed();
    const { ctx } = context();
    expect(() => api.projectLibrariesSave(ctx, libA, [agg])).toThrow(/Only a project/);
    expect(() => api.projectLibrariesSave(ctx, p, [p])).toThrow(/cannot list itself/);
    expect(() => api.projectLibrariesSave(ctx, p, [libA, libA])).toThrow(/listed twice/);
    expect(() => api.projectLibrariesSave(ctx, p, [9999])).toThrow(/No library with id 9999/);
    expect(() => api.projectLibrariesSave(ctx, p, 'x')).toThrow(/Invalid/);
    expect(() => api.projectLibrariesSave(ctx, p, [1.5])).toThrow(/Invalid library id/);
    expect(api.projectLibrariesGet(svc.db, libA)).toMatchObject({
      editable: false,
      isDefault: true,
    });
  });

  it('search:resolve with a library names the libraries outside its link order', () => {
    const { p, libA } = seed();
    const names = ['Part', 'Service', 'Nothing'];
    expect(api.resolveNameList(svc.db, { names })).toEqual({ unlinked: ['Nothing'] });
    expect(api.resolveNameList(svc.db, { names, libraryId: p })).toEqual({
      unlinked: ['Nothing'],
      elsewhere: [{ name: 'Part', libraries: ['LibA', 'LibB'] }],
    });
    replaceProjectLibraries(svc.db, p, [libA]);
    expect(api.resolveNameList(svc.db, { names, libraryId: p }).elsewhere).toEqual([]);
  });

  it('search:resolve reads the product names once, not once per answer', () => {
    const { p } = seed();
    const prepare = vi.spyOn(svc.db, 'prepare');
    try {
      api.resolveNameList(svc.db, { names: ['Part', 'Nothing'], libraryId: p });
      const lookups = prepare.mock.calls.filter(([sql]) =>
        sql.includes('lca_product_key(pp.name)'),
      );
      expect(lookups).toHaveLength(1);
    } finally {
      prepare.mockRestore();
    }
  });

  it('a missing provider in an unloaded library gets a hint naming it', () => {
    seed();
    const libraries = defaultLibraries(svc.db, setupFor('P'));
    let diagnostics: readonly EngineDiagnostic[] = [];
    try {
      calculate(loadModel(svc.db, libraries), setupFor('P'), undefined);
    } catch (e) {
      diagnostics = (e as EngineError).diagnostics;
    }
    const missing = withLibraryHints(svc.db, diagnostics, libraries).find(
      (d) => d.code === 'missing-provider',
    );
    expect(missing?.product).toBe('Part');
    expect(missing?.message).toBe(
      'No process provides "Part"; it is in "LibA", "LibB", which this calculation doesn\'t use. ' +
        "Add it to the project's Libraries (Explorer > project > Libraries).",
    );
    // A waste scenario's missing destination gets it too.
    saveProcess(
      svc.db,
      upsertLibrary(svc.db, { name: 'P', kind: 'project' }),
      proc('Scenario', '', {
        categoryType: 'Waste scenario',
        products: [],
        wasteOutput: {
          kind: 'scenario',
          name: 'Service waste',
          amount: 1,
          unit: 'kg',
          wasteType: 'All waste types',
          category: '',
        },
        wasteFractions: [{ section: 'remainingWaste', destination: 'Part', percentage: 100 }],
      }),
    );
    const run = setupFor('P');
    let scenario: readonly EngineDiagnostic[] = [];
    try {
      calculate(
        loadModel(svc.db, libraries),
        { ...run, products: [{ ...run.products[0]!, product: 'Service waste' }] },
        undefined,
      );
    } catch (e) {
      scenario = (e as EngineError).diagnostics;
    }
    const errors = withLibraryHints(svc.db, scenario, libraries).filter(
      (d) => d.severity === 'error',
    );
    expect(errors.map((d) => d.message)).toEqual([
      expect.stringMatching(/^No waste treatment or .* "Part"; it is in "LibA", "LibB", which/),
    ]);
    // Nothing to add when no library has it.
    const none = withLibraryHints(
      svc.db,
      [{ severity: 'error', code: 'missing-provider', message: 'x', product: 'Nothing' }],
      libraries,
    );
    expect(none[0]?.message).toBe('x');
  });
});
