/**
 * Copying a process or product stage leaves every calculation as it was, and the
 * copy gives the original's numbers.
 *
 * Golden: fixtures B28 and B30 (`test/fixtures/golden-synthetic/`), stored in a database. In B30,
 * with the copy changed to 5 kg CO2 and stored under another name, 1 kg B30-U
 * still gives 2 kg.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  expectInventory,
  loadFixture,
  type ExpectedCase,
} from '../../../test/helpers/golden-synthetic';
import * as api from './data-api';
import { DatabaseService } from './database';
import { EditHistory } from './edit-history';
import { loadModel } from './model-loader';
import { saveProcess, saveProductStage, saveUnits, upsertLibrary } from './repositories';

const PROJECT = 'EXAMPLE';
const open: { svc: DatabaseService; dir: string }[] = [];
afterEach(() => {
  for (const { svc, dir } of open.splice(0)) {
    svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function store(folder: string) {
  const { model, cases } = loadFixture(folder);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-copy-'));
  const svc = DatabaseService.open(path.join(dir, 'm.db'));
  open.push({ svc, dir });
  saveUnits(svc.db, [...model.units.values()]);
  const projectId = upsertLibrary(svc.db, { name: PROJECT, kind: 'project' });
  const ids = new Map<string, number>();
  for (const p of model.libraries[0]!.processes) ids.set(p.name, saveProcess(svc.db, projectId, p));
  for (const s of model.libraries[0]!.stages)
    ids.set(s.products[0]!.name, saveProductStage(svc.db, projectId, s));
  const ctx: api.DataContext = {
    db: svc.db,
    history: new EditHistory(() => svc.db),
    changed: () => {},
  };
  const id = (name: string): number => ids.get(name)!;
  const check = (c: ExpectedCase) => expectInventory(loadModel(svc.db, [PROJECT]), c, model.units);
  return { ctx, projectId, id, cases, check };
}

describe('golden: a copied process', () => {
  it('B28: every result stays as it was, and the copy has a product name of its own', () => {
    const { ctx, projectId, id, cases, check } = store('b28');
    const copy = api.processCopy(ctx, id('B28 plate'), projectId);
    expect(copy.process.products[0]!.name).toBe('B28 plate (copy)');
    for (const c of cases) check(c);
  });

  it('B30: a copy changed to 5 kg leaves the process that uses the original at 2 kg', () => {
    const { ctx, projectId, id, cases, check } = store('b30');
    check(cases.find((c) => c.experiment === 'B30-before')!);
    const copy = api.processCopy(ctx, id('B30-P'), projectId);
    api.processSave(ctx, copy.id, {
      ...copy.process,
      elementary: copy.process.elementary.map((e) => ({ ...e, amount: 5 })),
    });
    check(cases.find((c) => c.experiment === 'B30-after')!);
  });

  it('B30: the copy can’t be saved under the original’s product name', () => {
    const { ctx, projectId, id, cases, check } = store('b30');
    const copy = api.processCopy(ctx, id('B30-P'), projectId);
    const renamed = {
      ...copy.process,
      products: copy.process.products.map((p) => ({ ...p, name: 'B30-P', category: 'other' })),
    };
    expect(() => api.processSave(ctx, copy.id, renamed)).toThrow(/"B30-P" is already used/);
    check(cases.find((c) => c.experiment === 'B30-after')!);
  });
});

describe('golden: a copied product stage', () => {
  it.each(['B28 AS', 'B28 LC'])('the copy of %s gives the original’s inventory', (name) => {
    const { ctx, projectId, id, cases, check } = store('b28');
    const copy = api.stageCopy(ctx, id(name), projectId);
    expect(copy.stage.products[0]!.name).toBe(`${name} (copy)`);
    const c = cases.find((x) => x.product === name)!;
    check({ ...c, product: `${name} (copy)` });
    for (const x of cases) check(x);
  });
});
