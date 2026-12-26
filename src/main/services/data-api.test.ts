import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CalculationSetup, Process } from '../../core/model';
import type { EditChanged } from '../../shared/dto';
import { buildDemoDatabase, DEMO } from '../../../test/helpers/demo-db';
import * as api from './data-api';
import { DatabaseService } from './database';
import { EditHistory } from './edit-history';
import {
  copyProcess,
  getMethodInfo,
  listLibraries,
  listMethods,
  MAX_METHOD_FACTORS,
  listProcessSummaries,
  listSetups,
  listStageSummaries,
  listUnits,
  loadParameters,
  loadProcess,
  loadProductStage,
  processCategories,
  renameLibrary,
  replaceProcess,
  saveCalculationSetup,
  replaceLibraryParameters,
  saveProcess,
  saveProductStage,
  searchProcesses,
  searchProducts,
  upsertLibrary,
} from './repositories';

let dir: string;
let svc: DatabaseService;
let ids: ReturnType<typeof buildDemoDatabase>;
let history: EditHistory;
let events: EditChanged[];
let ctx: api.DataContext;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-data-api-'));
  const file = path.join(dir, 'demo.db');
  ids = buildDemoDatabase(file);
  svc = DatabaseService.open(file);
  history = new EditHistory(() => svc.db, 5);
  events = [];
  ctx = { db: svc.db, history, changed: (e) => events.push(e) };
});
afterEach(() => {
  svc.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const ftsNames = (text: string): string[] => searchProcesses(svc.db, text).map((h) => h.name);

describe('browse repositories', () => {
  it('lists libraries with counts, project first', () => {
    const libs = listLibraries(svc.db);
    expect(libs.map((l) => l.name)).toEqual([DEMO.project, DEMO.background, DEMO.methods]);
    expect(libs[0]).toMatchObject({
      editable: true,
      counts: { processes: 2, stages: 1, setups: 2, methods: 0 },
    });
    expect(libs[1]?.editable).toBe(false);
    expect(libs[2]?.counts.methods).toBe(1);
  });

  it('pages and filters process summaries', () => {
    const all = listProcessSummaries(svc.db, {});
    expect(all.total).toBe(4);
    expect(all.items.map((p) => p.name)).toEqual([
      'Electricity, demo grid',
      DEMO.box,
      'Steel, demo',
      DEMO.widget,
    ]);
    const w = all.items.find((p) => p.name === DEMO.widget);
    expect(w).toMatchObject({
      category: 'Demo\\Products',
      products: ['Widget'],
      library: DEMO.project,
    });

    expect(listProcessSummaries(svc.db, { kind: 'system' }).total).toBe(2);
    expect(listProcessSummaries(svc.db, { libraryId: ids.libraries.project }).total).toBe(2);
    expect(listProcessSummaries(svc.db, { category: 'demo/pro' }).total).toBe(0);
    expect(listProcessSummaries(svc.db, { category: 'demo/products' }).total).toBe(1);
    expect(listProcessSummaries(svc.db, { category: 'DEMO' }).total).toBe(2);
    // Exact: only processes filed in that folder, not its sub-folders; '' = no category.
    expect(listProcessSummaries(svc.db, { category: 'demo', exactCategory: true }).total).toBe(0);
    expect(
      listProcessSummaries(svc.db, { category: 'Demo/Products/', exactCategory: true }).total,
    ).toBe(1);
    expect(listProcessSummaries(svc.db, { category: '', exactCategory: true }).total).toBe(0);
    expect(listProcessSummaries(svc.db, { text: 'widg' }).items.map((p) => p.name)).toEqual([
      DEMO.widget,
    ]);
    const page = listProcessSummaries(svc.db, { limit: 2, offset: 3 });
    expect(page).toMatchObject({ total: 4, offset: 3 });
    expect(page.items).toHaveLength(1);
  });

  it('counts categories', () => {
    const c = processCategories(svc.db, ids.libraries.project);
    expect(c).toEqual([
      { categoryType: 'Material', category: 'Demo\\Packaging', count: 1 },
      { categoryType: 'Material', category: 'Demo\\Products', count: 1 },
    ]);
  });

  it('lists stages, setups, units, products and method info', () => {
    expect(listStageSummaries(svc.db, { text: 'kit' })[0]).toMatchObject({
      name: DEMO.stage,
      stageType: 'assembly',
    });
    expect(listStageSummaries(svc.db, { text: 'nothing' })).toEqual([]);
    expect(listSetups(svc.db).map((s) => s.name)).toEqual([DEMO.analyzeSetup, DEMO.compareSetup]);
    expect(listSetups(svc.db, ids.libraries.project)[1]?.productCount).toBe(2);
    expect(listUnits(svc.db).some((u) => u.name === 'kWh' && u.referenceUnit === 'MJ')).toBe(true);

    const refs = searchProducts(svc.db, 'steel demo', 10);
    expect(refs.map((r) => r.product)).toContain('Steel, demo');
    const w = searchProducts(svc.db, 'widget', 10);
    expect(w.map((r) => [r.source, r.product])).toEqual(
      expect.arrayContaining([
        ['process', 'Widget'],
        ['stage', DEMO.stage],
      ]),
    );
    expect(w[0]?.libraryKind).toBe('project');
    expect(searchProducts(svc.db, '  ', 10)).toEqual([]);

    const info = getMethodInfo(svc.db, listMethods(svc.db)[0]!.id);
    expect(info.name).toBe(DEMO.method);
    expect(info.impactCategories.length).toBeGreaterThan(0);
    expect(info.impactCategories.every((c) => c.factorCount > 0)).toBe(true);
    expect(info.damageCategories).toHaveLength(3);
    expect(info.nwSets[0]?.name).toBe(DEMO.nwSet);
  });

  // The read-only factor view.
  it("gives damage factors, NW values and one category's characterisation factors", () => {
    const id = listMethods(svc.db)[0]!.id;
    const info = api.methodGet(svc.db, id);
    // A library method is read-only; a project copy is editable.
    expect(info.editable).toBe(false);
    expect(info.damageCategories.map((d) => [d.name, d.factors])).toEqual([
      ['Human health', [{ impactCategory: 'Climate change', factor: 1e-6 }]],
      ['Ecosystems', [{ impactCategory: 'Acidification', factor: 2e-7 }]],
      ['Resources', [{ impactCategory: 'Fossil depletion', factor: 0.5 }]],
    ]);
    expect(info.nwSets).toEqual([
      {
        name: DEMO.nwSet,
        level: 'damage',
        values: [
          { category: 'Human health', normalization: 40, weighting: 400 },
          { category: 'Ecosystems', normalization: 1000, weighting: 400 },
          { category: 'Resources', normalization: 0.05, weighting: 200 },
        ],
      },
    ]);

    const cc = api.methodFactors(svc.db, { id, impactCategory: 'Climate change' });
    expect(cc).toEqual({
      impactCategory: 'Climate change',
      unit: 'kg CO2 eq',
      rows: [
        {
          id: expect.any(Number) as number,
          substance: 'Carbon dioxide',
          compartment: 'air',
          subCompartment: '(unspecified)',
          value: 1,
          unit: 'kg',
        },
        {
          id: expect.any(Number) as number,
          substance: 'Methane',
          compartment: 'air',
          subCompartment: '(unspecified)',
          value: 28,
          unit: 'kg',
        },
      ],
      total: 2,
      truncated: false,
    });
    expect(() => api.methodFactors(svc.db, { id, impactCategory: 'Nope' })).toThrow(
      /no impact category "Nope"/,
    );
    expect(() => api.methodFactors(svc.db, { id: -1, impactCategory: 'Climate change' })).toThrow(
      /Invalid id/,
    );
    expect(() => api.methodFactors(svc.db, { id, impactCategory: 3 as unknown as string })).toThrow(
      /Invalid impact category/,
    );
  });

  it('stops a large category at MAX_METHOD_FACTORS and says so', () => {
    const id = listMethods(svc.db)[0]!.id;
    const ic = svc.db
      .prepare("SELECT id FROM impact_categories WHERE method_id = ? AND name = 'Acidification'")
      .get(id) as { id: number };
    const insert = svc.db.prepare(
      `INSERT INTO cfs (impact_category_id, compartment, sub_compartment, substance, value, unit)
       VALUES (?, 'air', '(unspecified)', ?, 1, 'kg')`,
    );
    svc.db.transaction(() => {
      for (let i = 0; i < MAX_METHOD_FACTORS; i++) insert.run(ic.id, `S${i}`);
    })();
    const f = api.methodFactors(svc.db, { id, impactCategory: 'Acidification' });
    expect(f.total).toBe(MAX_METHOD_FACTORS + 1);
    expect(f.rows).toHaveLength(MAX_METHOD_FACTORS);
    expect(f.truncated).toBe(true);
    expect(f.rows[0]!.substance).toBe('Sulfur dioxide');
  });

  it('keeps weighting-only categories after the normalisation rows', () => {
    const id = listMethods(svc.db)[0]!.id;
    const set = svc.db.prepare('SELECT id FROM nw_sets WHERE method_id = ?').get(id) as {
      id: number;
    };
    svc.db
      .prepare(
        "INSERT INTO nw_values (nw_set_id, step, idx, category, value) VALUES (?, 'weighting', 99, 'Extra', 7)",
      )
      .run(set.id);
    expect(api.methodGet(svc.db, id).nwSets[0]!.values.at(-1)).toEqual({
      category: 'Extra',
      weighting: 7,
    });
  });
});

describe('Explorer search', () => {
  it('filters by library before the limit', () => {
    const big = upsertLibrary(svc.db, { name: 'Big', kind: 'aggregated' });
    const base = loadProcess(svc.db, ids.processes.steel);
    svc.db.transaction(() => {
      for (let i = 0; i < 150; i++) {
        saveProcess(svc.db, big, {
          ...base,
          name: `Widget bulk ${i}`,
          products: base.products.map((p) => ({ ...p, name: `Widget bulk ${i}` })),
          technosphere: [],
          elementary: [],
        });
      }
    })();
    const all = api.searchExplorer(svc.db, { text: 'widget', limit: 100 });
    expect(all.processes).toHaveLength(100);
    expect(all.processTotal).toBe(151);

    const mine = api.searchExplorer(svc.db, {
      text: 'widget',
      limit: 100,
      libraryId: ids.libraries.project,
    });
    expect(mine.processes.map((p) => p.name)).toEqual([DEMO.widget]);
    expect(mine.processTotal).toBe(1);
  });

  it('lists product stages by name, with their type, within the library', () => {
    const hit = api.searchExplorer(svc.db, { text: 'kit' });
    expect(hit.stages).toEqual([
      expect.objectContaining({ name: DEMO.stage, stageType: 'assembly', library: DEMO.project }),
    ]);
    expect(hit.stageTotal).toBe(1);
    expect(hit.processes).toEqual([]);
    const elsewhere = api.searchExplorer(svc.db, {
      text: 'kit',
      libraryId: ids.libraries.background,
    });
    expect(elsewhere).toEqual({ stages: [], stageTotal: 0, processes: [], processTotal: 0 });
    // Nothing to match on: no hits (the stage filter would otherwise match every stage).
    expect(api.searchExplorer(svc.db, { text: ' , ' }).stageTotal).toBe(0);
  });
});

describe('process write functions', () => {
  it('replaceProcess keeps the id and library and updates the FTS index', () => {
    const id = ids.processes.widget;
    const orig = loadProcess(svc.db, id);
    const next: Process = {
      ...orig,
      name: 'Gadget production',
      products: orig.products.map((p) => ({ ...p, name: 'Gadget' })),
    };
    replaceProcess(svc.db, id, next);
    expect(loadProcess(svc.db, id)).toEqual(next);
    expect(ftsNames('Gadget')).toEqual(['Gadget production']);
    expect(ftsNames('Widget')).toEqual([]);
    const row = svc.db.prepare('SELECT library_id FROM processes WHERE id = ?').get(id) as {
      library_id: number;
    };
    expect(row.library_id).toBe(ids.libraries.project);

    replaceProcess(svc.db, id, orig);
    expect(loadProcess(svc.db, id)).toEqual(orig);
    expect(() => replaceProcess(svc.db, 99999, orig)).toThrow(/No process/);
  });

  it('copyProcess drops the identifier and renames on a clash', () => {
    const src = { ...loadProcess(svc.db, ids.processes.steel), identifier: 'abc-123' };
    const other = upsertLibrary(svc.db, { name: 'Other project', kind: 'project' });
    const a = saveProcess(svc.db, other, src);
    const copy1 = copyProcess(svc.db, a, ids.libraries.project);
    expect(loadProcess(svc.db, copy1).identifier).toBeUndefined();
    expect(loadProcess(svc.db, copy1).name).toBe('Steel, demo');
    const copy2 = copyProcess(svc.db, a, ids.libraries.project);
    expect(loadProcess(svc.db, copy2).name).toBe('Steel, demo (copy)');
    expect(loadProcess(svc.db, copy2).products[0]!.name).toBe(`${src.products[0]!.name} (copy)`);
  });
});

describe('product names are unique in a project', () => {
  const project = () => ids.libraries.project;
  const widget = () => api.processGet(svc.db, ids.processes.widget).process;
  const kit = () => api.stageGet(svc.db, ids.stage).stage;
  const named = <T extends { products: readonly { name: string }[] }>(x: T, name: string): T => ({
    ...x,
    products: x.products.map((p, i) => (i === 0 ? { ...p, name } : p)),
  });

  it('refuses a new process or product stage with a name in use, in any case or kind', () => {
    const w = widget().products[0]!.name;
    const k = kit().products[0]!.name;
    const refused = /is already used by .* in this project/;
    expect(() => api.processCreate(ctx, project(), widget())).toThrow(refused);
    expect(() => api.processCreate(ctx, project(), named(widget(), k))).toThrow(/a product stage/);
    expect(() => api.stageCreate(ctx, project(), named(kit(), ` ${w.toUpperCase()} `))).toThrow(
      refused,
    );
    expect(() => api.stageSave(ctx, ids.stage, named(kit(), w))).toThrow(refused);
    expect(history.state().canUndo).toBe(false);
  });

  it('allows a name that only another library has', () => {
    const steel = loadProcess(svc.db, ids.processes.steel).products[0]!.name;
    expect(() => api.processCreate(ctx, project(), named(widget(), steel))).not.toThrow();
  });

  it('an item that already shares its name can still be edited, but not take another one', () => {
    const twin = saveProcess(svc.db, project(), { ...widget(), name: 'Twin' });
    const saved = api.processSave(ctx, twin, { ...widget(), name: 'Twin, edited' });
    expect(saved.process.name).toBe('Twin, edited');
    expect(() => api.processSave(ctx, twin, named(widget(), kit().products[0]!.name))).toThrow(
      /already used/,
    );
  });

  it('an imported process with one name twice can still be saved and copied, not worsened', () => {
    const p = named(widget(), 'Same');
    const two = { ...p, name: 'Twice', products: [p.products[0]!, p.products[0]!] };
    const id = saveProcess(svc.db, project(), two);
    expect(() => api.processSave(ctx, id, { ...two, name: 'Twice, edited' })).not.toThrow();
    const three = { ...two, products: [...two.products, p.products[0]!] };
    expect(() => api.processSave(ctx, id, three)).toThrow(/Two products here/);
    const copy = api.processCopy(ctx, id, project());
    expect(() => api.processSave(ctx, copy.id, { ...copy.process, name: 'Other' })).not.toThrow();
  });

  it('the copy of a process that uses its own product uses the copy', () => {
    const w = named(widget(), 'Power');
    const loss = { section: 'electricityHeat' as const, name: 'power', amount: 0.05, unit: 'p' };
    const p = {
      ...w,
      identifier: 'id-1',
      technosphere: [
        { ...loss, provider: 'id-1' },
        { ...loss, provider: 'id-2' },
        ...w.technosphere,
      ],
    };
    const id = saveProcess(svc.db, project(), p);
    const copy = api.processCopy(ctx, id, project()).process;
    expect(copy.technosphere).toEqual([
      { ...loss, name: 'Power (copy)' },
      { ...loss, provider: 'id-2' },
      ...w.technosphere,
    ]);
  });

  it('a copy in another project says which parameters are missing or differ there', () => {
    const other = upsertLibrary(svc.db, { name: 'Other project', kind: 'project' });
    const par = (name: string, value: number) =>
      ({ kind: 'input', scope: 'project', name, value, hidden: false }) as const;
    const from = upsertLibrary(svc.db, { name: 'From', kind: 'project' });
    replaceLibraryParameters(svc.db, from, [par('mass', 2), par('same', 1), par('gone', 3)]);
    replaceLibraryParameters(svc.db, other, [par('mass', 10), par('same', 1)]);
    const lines = ['Mass * same', 'gone + own', 1].map((amount) => ({
      ...kit().lines[0]!,
      amount,
    }));
    const own = { ...par('own', 1), scope: 'process' as const };
    const id = saveProductStage(svc.db, from, { ...kit(), lines, parameters: [own] });
    expect(api.stageCopy(ctx, id, from).note).toBeUndefined();
    expect(api.stageCopy(ctx, id, other).note).toBe(
      '"Other project" doesn\'t have the parameters its amounts use: "gone"; ' +
        'these parameters have another value in "Other project": "mass"',
    );
  });

  it('Used by names the other item when a product name is shared (from an import)', () => {
    const twin = saveProcess(svc.db, project(), { ...widget(), name: 'Twin' });
    const found = api.processDependents(svc.db, ids.processes.widget);
    expect(found.users).toEqual([]);
    expect(found.shared).toEqual([
      { index: 0, name: 'Widget', usedBy: { kind: 'process', id: twin, name: 'Twin' } },
    ]);
  });

  it('refuses two products of one process with the same name', () => {
    const p = named(widget(), 'Same');
    const two = { ...p, products: [...p.products, { ...p.products[0]!, name: 'same' }] };
    expect(() => api.processCreate(ctx, project(), two)).toThrow(/Two products here/);
  });

  it('namesTaken gives the index and what uses it', () => {
    const w = widget();
    const name = w.products[0]!.name;
    const names = ['Free', name, ''];
    expect(api.namesTaken(svc.db, { libraryId: project(), names })).toEqual([
      { index: 1, name, usedBy: { kind: 'process', id: ids.processes.widget, name: w.name } },
    ]);
    const item = { kind: 'process' as const, id: ids.processes.widget };
    expect(api.namesTaken(svc.db, { libraryId: project(), names, item })).toEqual([]);
    expect(() => api.namesTaken(svc.db, { libraryId: project(), names: [1 as never] })).toThrow();
  });

  it('copies a product stage in one undo step, and keeps a name that is free', () => {
    const k = kit();
    const copy = api.stageCopy(ctx, ids.stage, project());
    expect(copy.stage).toEqual(named(k, `${k.products[0]!.name} (copy)`));
    history.undo();
    expect(() => loadProductStage(svc.db, copy.id)).toThrow();
    history.redo();
    expect(loadProductStage(svc.db, copy.id)).toEqual(copy.stage);

    const other = upsertLibrary(svc.db, { name: 'Other project', kind: 'project' });
    expect(api.stageCopy(ctx, ids.stage, other)).toMatchObject({ stage: k, libraryId: other });
    expect(() => api.stageCopy(ctx, ids.stage, ids.libraries.background)).toThrow();
    expect(() => api.stageCopy(ctx, 99999, project())).toThrow(/No product stage/);
  });
});

describe('objectsExist', () => {
  it('says which processes, stages and setups still exist, in order', () => {
    const id = ids.processes.widget;
    expect(
      api.objectsExist(svc.db, [
        { kind: 'process', id },
        { kind: 'process', id: 99999 },
        { kind: 'stage', id: 99999 },
        { kind: 'setup', id: 99999 },
      ]),
    ).toEqual([true, false, false, false]);
    api.stageDelete(ctx, ids.stage); // it uses the widget
    api.processDelete(ctx, id);
    expect(api.objectsExist(svc.db, [{ kind: 'process', id }])).toEqual([false]);
  });

  it('refuses anything else', () => {
    expect(() => api.objectsExist(svc.db, 'x')).toThrow(/expected a list/);
    expect(() => api.objectsExist(svc.db, [{ kind: 'libraries', id: 1 }])).toThrow(/Invalid ref/);
    expect(() => api.objectsExist(svc.db, [{ kind: 'process', id: -1 }])).toThrow(/Invalid id/);
  });
});

describe('delete of what is in use', () => {
  it('is refused, naming what uses it, and changes nothing', () => {
    const { box, widget } = ids.processes;
    expect(() => api.processDelete(ctx, box)).toThrow(
      '"Packaging" can\'t be deleted: used by "Widget production"',
    );
    expect(() => api.processDelete(ctx, widget)).toThrow(/used by "Widget kit"/);
    const set = api.stageCreate(ctx, ids.libraries.project, {
      ...api.stageGet(svc.db, ids.stage).stage,
      products: [{ name: 'Set', amount: 1, unit: 'p', category: '' }],
      lines: [{ section: 'materialsAssemblies', name: DEMO.stage, amount: 1, unit: 'p' }],
    });
    expect(() => api.stageDelete(ctx, ids.stage)).toThrow(/"Widget kit" can't .* used by "Set"/);
    expect(api.stageDependents(svc.db, ids.stage).users.map((u) => u.id)).toEqual([set.id]);
    expect(loadProcess(svc.db, box).name).toBe(DEMO.box);
    expect(history.state().undoLabel).toBe('Create product stage "Set"');
    expect(events).toHaveLength(1);
  });

  it('works once its users are gone, although setups name it; Undo restores it', () => {
    const { box, widget } = ids.processes;
    api.stageDelete(ctx, ids.stage);
    expect(api.processDependents(svc.db, widget)).toMatchObject({
      users: [],
      setups: [{ name: DEMO.analyzeSetup }, { name: DEMO.compareSetup }],
    });
    api.processDelete(ctx, widget);
    api.processDelete(ctx, box);
    history.undo();
    history.undo();
    expect(api.processDependents(svc.db, box).users.map((u) => u.id)).toEqual([widget]);
  });
});

describe('edit history round trips', () => {
  it('process: edit, create, delete with undo and redo', () => {
    const id = ids.processes.widget;
    const orig = api.processGet(svc.db, id).process;
    const edited = { ...orig, name: 'Widget v2' };

    api.processSave(ctx, id, edited);
    expect(history.state()).toMatchObject({ canUndo: true, undoLabel: 'Edit process "Widget v2"' });
    expect(events.at(-1)?.changed).toEqual([
      { kind: 'process', id, libraryId: ids.libraries.project },
    ]);
    history.undo();
    expect(loadProcess(svc.db, id)).toEqual(orig);
    expect(history.state().redoLabel).toBe('Edit process "Widget v2"');
    history.redo();
    expect(loadProcess(svc.db, id).name).toBe('Widget v2');
    history.undo();

    const doc = api.processCreate(ctx, ids.libraries.project, {
      ...orig,
      name: 'New one',
      products: orig.products.map((p) => ({ ...p, name: 'New product' })),
    });
    const newId = doc.id;
    expect(ftsNames('New one')).toEqual(['New one']);
    const undone = history.undo();
    expect(undone.changed).toEqual([
      { kind: 'process', id: newId, libraryId: ids.libraries.project, deleted: true },
    ]);
    expect(ftsNames('New one')).toEqual([]);
    expect(listProcessSummaries(svc.db, {}).total).toBe(4);
    history.redo();
    expect(loadProcess(svc.db, newId).name).toBe('New one');

    // The new one: the kit uses the widget itself.
    const stored = loadProcess(svc.db, newId);
    api.processDelete(ctx, newId);
    expect(() => loadProcess(svc.db, newId)).toThrow();
    history.undo();
    expect(loadProcess(svc.db, newId)).toEqual(stored);
    expect(ftsNames('New one')).toEqual(['New one']);
    history.redo();
    expect(() => loadProcess(svc.db, newId)).toThrow();
  });

  it('stage, setup and parameters round trip', () => {
    const stage = api.stageGet(svc.db, ids.stage).stage;
    api.stageSave(ctx, ids.stage, { ...stage, unverified: true });
    expect(loadProductStage(svc.db, ids.stage).unverified).toBe(true);
    history.undo();
    expect(loadProductStage(svc.db, ids.stage)).toEqual(stage);
    api.stageDelete(ctx, ids.stage);
    history.undo();
    expect(loadProductStage(svc.db, ids.stage)).toEqual(stage);

    const setup = api.setupGet(svc.db, ids.setups.analyze).setup;
    api.setupSave(ctx, {
      id: ids.setups.analyze,
      libraryId: ids.libraries.project,
      setup: { ...setup, comment: 'changed' },
    });
    expect(api.setupGet(svc.db, ids.setups.analyze).setup.comment).toBe('changed');
    history.undo();
    expect(api.setupGet(svc.db, ids.setups.analyze).setup).toEqual(setup);
    api.setupDelete(ctx, ids.setups.analyze);
    history.undo();
    expect(api.setupGet(svc.db, ids.setups.analyze).setup).toEqual(setup);

    const created = api.setupSave(ctx, {
      libraryId: ids.libraries.project,
      setup: { ...setup, name: 'Fresh setup' },
    });
    history.undo();
    expect(listSetups(svc.db).map((s) => s.id)).not.toContain(created.id);
    history.redo();
    expect(listSetups(svc.db).map((s) => s.id)).toContain(created.id);

    const params = loadParameters(svc.db, ids.libraries.project);
    api.parametersSave(ctx, ids.libraries.project, [
      ...params,
      { kind: 'input', scope: 'project', name: 'extra', value: 2, hidden: false },
    ]);
    expect(loadParameters(svc.db, ids.libraries.project)).toHaveLength(params.length + 1);
    history.undo();
    expect(loadParameters(svc.db, ids.libraries.project)).toEqual(params);
    history.redo();
    expect(loadParameters(svc.db, ids.libraries.project)).toHaveLength(params.length + 1);
  });

  it('a setup keeps its parameter sets, which follow a renamed library', () => {
    const { setup } = api.setupGet(svc.db, ids.setups.analyze);
    const save = (parameterSets: unknown) =>
      api.setupSave(ctx, {
        id: ids.setups.analyze,
        libraryId: ids.libraries.project,
        setup: { ...setup, parameterSets } as CalculationSetup,
      }).setup;
    const sets = {
      parameters: [
        { level: 'project', library: DEMO.project, name: 'steel_mass' },
        { level: 'process', library: DEMO.background, owner: 'Steel, demo', name: 'x' },
      ],
      sets: [{ name: 'Low', values: [0.2, 1] }],
    };
    expect(save(sets).parameterSets).toEqual(sets);
    expect(() => save({ ...sets, sets: [{ name: ' ', values: [1, 1] }] })).toThrow(
      'Parameter set 1: Enter a name',
    );
    expect(() => save({ ...sets, parameters: [{ level: 'process' }] })).toThrow(
      /Invalid parameter sets/,
    );
    renameLibrary(svc.db, ids.libraries.project, 'New name');
    expect(
      api
        .setupGet(svc.db, ids.setups.analyze)
        .setup.parameterSets?.parameters.map((p) => p.library),
    ).toEqual(['New name', DEMO.background]);
    renameLibrary(svc.db, ids.libraries.project, DEMO.project);
    // A parameter left over from a deleted library of the new name would be there twice.
    const steel = (library: string) => ({ level: 'project', library, name: 'steel_mass' });
    save({
      parameters: [steel('Gone'), steel(DEMO.project)],
      sets: [{ name: 'Low', values: [9, 0.2] }],
    });
    renameLibrary(svc.db, ids.libraries.project, 'Gone');
    expect(api.setupGet(svc.db, ids.setups.analyze).setup.parameterSets).toEqual({
      parameters: [steel('Gone')],
      sets: [{ name: 'Low', values: [0.2] }],
    });
    renameLibrary(svc.db, ids.libraries.project, DEMO.project);
    history.undo();
    history.undo();
    expect(api.setupGet(svc.db, ids.setups.analyze).setup).toEqual(setup);
    // Nothing chosen and no sets is a setup without sets.
    expect(save({ parameters: [], sets: [] })).toEqual(setup);
  });

  it('says what the parameters of a set are now', () => {
    const { process } = api.processGet(svc.db, ids.processes.widget);
    api.processSave(ctx, ids.processes.widget, {
      ...process,
      parameters: [
        { kind: 'input', scope: 'process', name: 'Own', value: 7, hidden: false },
        { kind: 'calculated', scope: 'process', name: 'twice', expression: 'own*2' },
      ],
    });
    const { stage } = api.stageGet(svc.db, ids.stage);
    api.stageSave(ctx, ids.stage, {
      ...stage,
      parameters: [{ kind: 'input', scope: 'process', name: 'own', value: 8, hidden: false }],
    });
    api.databaseParametersSave(ctx, [
      { kind: 'input', scope: 'database', name: 'grid', value: 9, hidden: false },
    ]);
    const library = DEMO.project;
    expect(
      api.parametersStored(svc.db, [
        { level: 'project', library, name: 'STEEL_mass' },
        { level: 'process', library, owner: 'widget ', name: 'own' },
        { level: 'process', library, owner: 'Widget', name: 'twice' },
        { level: 'stage', library, owner: DEMO.stage, name: 'own' },
        { level: 'process', library, owner: DEMO.stage, name: 'own' },
        { level: 'database', name: 'Grid' },
        { level: 'project', library: 'Nope', name: 'own' },
        {
          level: 'process',
          library,
          owner: 'Widget',
          name: 'own',
          process: { identifier: 'x', name: 'X' },
        },
      ]),
    ).toEqual([
      { value: 0.4 },
      { value: 7 },
      { problem: 'calculated' },
      { value: 8 },
      { problem: 'missing' },
      { value: 9 },
      { problem: 'missing' },
      { problem: 'missing' },
    ]);
    expect(() => api.parametersStored(svc.db, 'all')).toThrow(/Invalid parameter sets/);
  });

  it('database parameters are saved outside the libraries, with undo', () => {
    const grid = (value: number) =>
      [{ kind: 'input', scope: 'database', name: 'grid', value, hidden: false }] as const;
    api.databaseParametersSave(ctx, [...grid(2)]);
    expect(events.at(-1)?.changed).toEqual([{ kind: 'database-parameters', id: 0, libraryId: 0 }]);
    api.databaseParametersSave(ctx, [...grid(5)]);
    // Every library's document lists them, also a read-only one's.
    for (const id of [ids.libraries.project, ids.libraries.background]) {
      const doc = api.parametersGet(svc.db, id);
      expect(doc.database).toEqual(grid(5));
      expect(doc.parameters.some((p) => p.scope === 'database')).toBe(false);
    }
    expect(history.undo().changed).toEqual([{ kind: 'database-parameters', id: 0, libraryId: 0 }]);
    expect(api.databaseParametersGet(svc.db).parameters).toEqual(grid(2));
    history.undo();
    expect(api.databaseParametersGet(svc.db).parameters).toEqual([]);
    history.redo();
    expect(api.databaseParametersGet(svc.db).parameters).toEqual(grid(2));

    // Each list takes only its own scope.
    expect(() => api.parametersSave(ctx, ids.libraries.project, [...grid(1)])).toThrow(
      /belong to the whole database/,
    );
    expect(() => api.databaseParametersSave(ctx, [{ ...grid(1)[0], scope: 'project' }])).toThrow(
      /database parameters only/,
    );
  });

  it('limits the stack, clears redo on record and on clear()', () => {
    const orig = api.processGet(svc.db, ids.processes.widget).process;
    for (let i = 0; i < 8; i++) {
      api.processSave(ctx, ids.processes.widget, { ...orig, name: `W${i}` });
    }
    let n = 0;
    while (history.state().canUndo) {
      history.undo();
      n++;
    }
    expect(n).toBe(5);
    expect(history.state().canRedo).toBe(true);
    api.processSave(ctx, ids.processes.widget, orig);
    expect(history.state().canRedo).toBe(false);
    history.clear();
    expect(history.state()).toEqual({ canUndo: false, canRedo: false });
    expect(() => history.undo()).toThrow(/Nothing to undo/);
  });

  it('throws a clear error and drops the entry when the library is gone', () => {
    const project = upsertLibrary(svc.db, { name: 'Scratch', kind: 'project' });
    const orig = api.processGet(svc.db, ids.processes.widget).process;
    const doc = api.processCreate(ctx, project, { ...orig, name: 'Temp' });
    api.processDelete(ctx, doc.id);
    svc.db.prepare('DELETE FROM libraries WHERE id = ?').run(project);
    expect(() => history.undo()).toThrow(/Cannot undo "Delete process "Temp"": The library/);
    expect(history.state().redoLabel).toBeUndefined();
    expect(history.state().undoLabel).toBe('Create process "Temp"');
  });
});

describe('edit history: a fixable failure keeps the entry', () => {
  it('lets the user retry an undo blocked by a setup name clash', () => {
    const doc = api.setupGet(svc.db, ids.setups.analyze);
    api.setupSave(ctx, {
      id: doc.id,
      libraryId: doc.libraryId,
      setup: { ...doc.setup, name: 'Renamed' },
    });
    // Outside the history: another setup takes the old name.
    const clash = saveCalculationSetup(svc.db, doc.libraryId, {
      ...doc.setup,
      name: DEMO.analyzeSetup,
    });
    expect(() => history.undo()).toThrow(/Cannot undo/);
    expect(history.state().canUndo).toBe(true);
    svc.db.prepare('DELETE FROM calculation_setups WHERE id = ?').run(clash);
    history.undo();
    expect(api.setupGet(svc.db, ids.setups.analyze).setup.name).toBe(DEMO.analyzeSetup);
  });
});

describe('validation and read-only refusal', () => {
  it('refuses writes into non-project libraries', () => {
    const steel = ids.processes.steel;
    const p = loadProcess(svc.db, steel);
    expect(() => api.processSave(ctx, steel, p)).toThrow(/read-only/);
    expect(() => api.processDelete(ctx, steel)).toThrow(/read-only/);
    expect(() => api.processCreate(ctx, ids.libraries.background, p)).toThrow(/read-only/);
    expect(() => api.processCopy(ctx, ids.processes.widget, ids.libraries.background)).toThrow(
      /read-only/,
    );
    expect(() => api.parametersSave(ctx, ids.libraries.methods, [])).toThrow(/read-only/);
    expect(history.state().canUndo).toBe(false);
    expect(events).toEqual([]);
  });

  it('copies a read-only process into a project', () => {
    const doc = api.processCopy(ctx, ids.processes.steel, ids.libraries.project);
    expect(doc.editable).toBe(true);
    expect(doc.process.name).toBe('Steel, demo');
    history.undo();
    expect(listProcessSummaries(svc.db, { libraryId: ids.libraries.project }).total).toBe(2);
  });

  it('validates search filters and name lists', () => {
    expect(() => api.searchProductList(svc.db, { text: 'w', kinds: ['nope' as 'stage'] })).toThrow(
      /Invalid kinds/,
    );
    expect(() =>
      api.searchProductList(svc.db, { text: 'w', stageTypes: ['x' as 'reuse'] }),
    ).toThrow(/Invalid stage types/);
    expect(() => api.resolveNameList(svc.db, { names: 'a' as unknown as string[] })).toThrow(
      /Invalid names/,
    );
    expect(() => api.resolveNameList(svc.db, { names: Array<string>(501).fill('a') })).toThrow(
      /Too many/,
    );
    expect(() => api.searchExplorer(svc.db, { text: 'w', libraryId: 0 })).toThrow(/Invalid/);
  });

  it('validates ids, text and shapes', () => {
    expect(() => api.processGet(svc.db, 0)).toThrow(/Invalid id/);
    expect(() => api.processGet(svc.db, 1.5)).toThrow(/Invalid id/);
    expect(() => api.processGet(svc.db, '3' as unknown as number)).toThrow(/Invalid id/);
    expect(() => api.searchProductList(svc.db, { text: 'x'.repeat(501) })).toThrow(/too long/);
    expect(() => api.searchProductList(svc.db, { text: 5 as unknown as string })).toThrow(
      /expected text/,
    );
    expect(() => api.processCreate(ctx, ids.libraries.project, {} as Process)).toThrow(/name/);
    expect(() =>
      api.processCreate(ctx, ids.libraries.project, {
        ...loadProcess(svc.db, ids.processes.box),
        technosphere: null,
      } as unknown as Process),
    ).toThrow(/must be a list/);
    expect(() =>
      api.setupSave(ctx, {
        libraryId: ids.libraries.project,
        setup: { name: 'x', calculation: 'other', products: [] } as unknown as CalculationSetup,
      }),
    ).toThrow(/calculation type/);
    expect(api.processList(svc.db, { limit: 5000 }).items.length).toBe(4);
  });

  it('refuses a duplicate setup name on create and on rename', () => {
    const setup = api.setupGet(svc.db, ids.setups.analyze).setup;
    expect(() => api.setupSave(ctx, { libraryId: ids.libraries.project, setup })).toThrow(
      'A setup named Widget analysis already exists in this library',
    );
    expect(() =>
      api.setupSave(ctx, {
        id: ids.setups.compare,
        libraryId: ids.libraries.project,
        setup: { ...setup, name: DEMO.analyzeSetup },
      }),
    ).toThrow(/already exists/);
    expect(api.setupGet(svc.db, ids.setups.compare).setup.name).toBe(DEMO.compareSetup);
  });
});

describe('performance', () => {
  it('lists a 18k-process library quickly', () => {
    const lib = upsertLibrary(svc.db, { name: 'Big', kind: 'aggregated' });
    const base = loadProcess(svc.db, ids.processes.steel);
    svc.db.transaction(() => {
      for (let i = 0; i < 18000; i++) {
        saveProcess(svc.db, lib, {
          ...base,
          name: `Bulk process ${i}`,
          products: base.products.map((p) => ({ ...p, name: `Bulk product ${i}` })),
          technosphere: [],
          elementary: [],
        });
      }
    })();
    const t0 = performance.now();
    const page = listProcessSummaries(svc.db, { libraryId: lib, limit: 200 });
    const hit = listProcessSummaries(svc.db, { libraryId: lib, text: 'bulk 17999' });
    const cat = listProcessSummaries(svc.db, { libraryId: lib, category: 'material' });
    const prods = searchProducts(svc.db, 'bulk product 123', 20);
    const elapsed = performance.now() - t0;
    expect(page.total).toBe(18000);
    expect(hit.total).toBe(1);
    expect(cat.total).toBe(18000);
    expect(prods.length).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(3000);
  });
});

describe('goal and scope', () => {
  const rows = () =>
    (svc.db.prepare('SELECT COUNT(*) AS n FROM project_descriptions').get() as { n: number }).n;

  it('starts empty, saves compacted fields, and shows the default method', () => {
    const lib = ids.libraries.project;
    expect(api.goalScopeGet(svc.db, lib)).toMatchObject({
      libraryId: lib,
      library: DEMO.project,
      editable: true,
      fields: {},
    });
    const doc = api.goalScopeSave(ctx, lib, {
      date: '2026-11-07',
      author: 'GS-author-1',
      goal: 'Compare two made-up widgets\nover their life cycle',
      comparativeAssertion: 'no',
      practitioner: '   ',
    });
    expect(doc.fields).toEqual({
      date: '2026-11-07',
      author: 'GS-author-1',
      goal: 'Compare two made-up widgets\nover their life cycle',
      comparativeAssertion: 'no',
    });
    expect(api.goalScopeGet(svc.db, lib).fields).toEqual(doc.fields);
    expect(history.state().undoLabel).toBe(`Edit goal and scope of "${DEMO.project}"`);
    expect(events.at(-1)?.changed).toEqual([{ kind: 'goal-scope', id: lib, libraryId: lib }]);

    svc.db
      .prepare('UPDATE libraries SET default_method = ?, default_nw_set = ? WHERE id = ?')
      .run(DEMO.method, DEMO.nwSet, lib);
    expect(api.goalScopeGet(svc.db, lib).defaultMethod).toEqual({
      method: DEMO.method,
      nwSet: DEMO.nwSet,
    });
  });

  it('undo and redo restore the text; saving it all blank removes the row', () => {
    const lib = ids.libraries.project;
    api.goalScopeSave(ctx, lib, { functionalUnit: '1 widget' });
    api.goalScopeSave(ctx, lib, { functionalUnit: '2 widgets', limitations: 'Made up' });
    history.undo();
    expect(api.goalScopeGet(svc.db, lib).fields).toEqual({ functionalUnit: '1 widget' });
    history.redo();
    expect(api.goalScopeGet(svc.db, lib).fields).toEqual({
      functionalUnit: '2 widgets',
      limitations: 'Made up',
    });
    api.goalScopeSave(ctx, lib, { functionalUnit: '' });
    expect(rows()).toBe(0);
    history.undo();
    expect(rows()).toBe(1);
    history.undo();
    history.undo();
    expect(rows()).toBe(0);
    expect(api.goalScopeGet(svc.db, lib).fields).toEqual({});
  });

  it('keeps a free-text LCA type of an older database until it is changed to a list value', () => {
    const lib = ids.libraries.project;
    svc.db
      .prepare('INSERT INTO project_descriptions (library_id, fields) VALUES (?, ?)')
      .run(lib, JSON.stringify({ lcaType: 'Cradle-to-gate screening', author: 'A' }));
    expect(api.goalScopeGet(svc.db, lib).fields.lcaType).toBe('Cradle-to-gate screening');
    const kept = api.goalScopeSave(ctx, lib, { lcaType: 'Cradle-to-gate screening', author: 'B' });
    expect(kept.fields).toEqual({ lcaType: 'Cradle-to-gate screening', author: 'B' });
    expect(() => api.goalScopeSave(ctx, lib, { lcaType: 'Other text' })).toThrow(
      /LCA type: Not one of the choices/,
    );
    const chosen = api.goalScopeSave(ctx, lib, { lcaType: 'Screening for internal use' });
    expect(chosen.fields).toEqual({ lcaType: 'Screening for internal use' });
    expect(() => api.goalScopeSave(ctx, lib, { lcaType: 'Cradle-to-gate screening' })).toThrow(
      /Not one of the choices/,
    );
  });

  it('refuses unknown fields, bad values and libraries that are not projects', () => {
    const lib = ids.libraries.project;
    expect(() => api.goalScopeSave(ctx, lib, { nope: 'x' })).toThrow(
      /Unknown goal and scope field/,
    );
    expect(() => api.goalScopeSave(ctx, lib, { author: 3 })).toThrow(/Author: expected text/);
    expect(() => api.goalScopeSave(ctx, lib, { date: '2026-02-30' })).toThrow(/Date: Enter a date/);
    expect(() => api.goalScopeSave(ctx, lib, { author: 'a\nb' })).toThrow(/One line only/);
    expect(() => api.goalScopeSave(ctx, lib, { comparativeAssertion: 'maybe' })).toThrow(
      /Not one of the choices/,
    );
    expect(() => api.goalScopeSave(ctx, lib, { goal: 'x'.repeat(20001) })).toThrow(/At most/);
    expect(() => api.goalScopeSave(ctx, lib, ['x'])).toThrow(/expected an object/);
    expect(() => api.goalScopeSave(ctx, ids.libraries.background, {})).toThrow(/Only a project/);
    expect(() => api.goalScopeSave(ctx, 99999, {})).toThrow(/No library/);
    expect(() => api.goalScopeGet(svc.db, 0)).toThrow(/Invalid library id/);
    expect(api.goalScopeGet(svc.db, ids.libraries.background).editable).toBe(false);
    expect(history.state().canUndo).toBe(false);
    expect(events).toEqual([]);
  });

  it('is deleted with its library; an undo afterwards reports the library gone', () => {
    const project = upsertLibrary(svc.db, { name: 'Scratch', kind: 'project' });
    api.goalScopeSave(ctx, project, { goal: 'Temporary' });
    svc.db.prepare('DELETE FROM libraries WHERE id = ?').run(project);
    expect(rows()).toBe(0);
    expect(() => history.undo()).toThrow(/The library no longer exists/);
    expect(history.state().canUndo).toBe(false);
  });

  it('reads stored JSON leniently (unknown keys, non-text values, broken JSON)', () => {
    const lib = ids.libraries.project;
    const put = (fields: string) =>
      svc.db
        .prepare('INSERT OR REPLACE INTO project_descriptions (library_id, fields) VALUES (?, ?)')
        .run(lib, fields);
    put(JSON.stringify({ goal: 'Kept', later: 'dropped', author: 5, date: '  ' }));
    expect(api.goalScopeGet(svc.db, lib).fields).toEqual({ goal: 'Kept' });
    put('{not json');
    expect(api.goalScopeGet(svc.db, lib).fields).toEqual({});
  });
});

describe('interpretation', () => {
  const rows = () =>
    (svc.db.prepare('SELECT COUNT(*) AS n FROM project_interpretations').get() as { n: number }).n;

  it('starts empty, saves compacted fields apart from the goal and scope, and undoes', () => {
    const lib = ids.libraries.project;
    expect(api.interpretationGet(svc.db, lib)).toEqual({
      libraryId: lib,
      library: DEMO.project,
      editable: true,
      fields: {},
    });
    api.goalScopeSave(ctx, lib, { limitations: 'Of the scope' });
    const doc = api.interpretationSave(ctx, lib, {
      summary: 'Widget B is better\nin every category',
      limitations: 'Made-up data',
      anomalies: '  ',
    });
    expect(doc.fields).toEqual({
      summary: 'Widget B is better\nin every category',
      limitations: 'Made-up data',
    });
    expect(api.goalScopeGet(svc.db, lib).fields).toEqual({ limitations: 'Of the scope' });
    expect(history.state().undoLabel).toBe(`Edit interpretation of "${DEMO.project}"`);
    expect(events.at(-1)?.changed).toEqual([{ kind: 'interpretation', id: lib, libraryId: lib }]);

    history.undo();
    expect(rows()).toBe(0);
    expect(api.goalScopeGet(svc.db, lib).fields).toEqual({ limitations: 'Of the scope' });
    history.redo();
    expect(api.interpretationGet(svc.db, lib).fields).toEqual(doc.fields);
    api.interpretationSave(ctx, lib, { summary: ' ' });
    expect(rows()).toBe(0);
  });

  it('refuses unknown fields, bad values and libraries that are not projects', () => {
    const lib = ids.libraries.project;
    expect(() => api.interpretationSave(ctx, lib, { goal: 'x' })).toThrow(
      /Unknown interpretation field/,
    );
    expect(() => api.interpretationSave(ctx, lib, { summary: 3 })).toThrow(/expected text/);
    expect(() => api.interpretationSave(ctx, ids.libraries.background, {})).toThrow(
      /Only a project has an interpretation/,
    );
    expect(() => api.interpretationSave(ctx, 99999, {})).toThrow(/No library/);
    expect(() => api.interpretationGet(svc.db, 0)).toThrow(/Invalid library id/);
    expect(api.interpretationGet(svc.db, ids.libraries.background).editable).toBe(false);
    expect(history.state().canUndo).toBe(false);
  });

  it('is deleted with its library', () => {
    const project = upsertLibrary(svc.db, { name: 'Scratch', kind: 'project' });
    api.interpretationSave(ctx, project, { summary: 'Temporary' });
    svc.db.prepare('DELETE FROM libraries WHERE id = ?').run(project);
    expect(rows()).toBe(0);
    expect(() => history.undo()).toThrow(/The library no longer exists/);
  });
});
