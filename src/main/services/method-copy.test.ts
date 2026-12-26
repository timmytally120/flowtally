/**
 * A method copied into a project calculates exactly as the original, and its edited
 * characterisation factors are used as stored.
 *
 * Golden: fixture B22's made-up method and model (`test/fixtures/golden-synthetic/b22/`). The copy
 * must give the reference numbers for every B22 case. The edits are checked against values worked
 * out by hand from B22-P's inventory (CO2 1 kg high. pop. and 2 kg low. pop., methane 0.1 kg, SO2
 * 0.5 kg; GW factors CO2 10 / 1 / 5 unspecified, methane 28; damage x2, normalisation x0.5,
 * weighting x10):
 * - CO2 low. pop. 1 -> 3: GW 18.8, damage 37.6, normalisation 18.8, single score 188 Pt;
 * - then SO2, air, (unspecified), 4: GW 20.8, single score 208 Pt;
 * - methane deleted from an unedited copy: GW 12, single score 120 Pt.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CalculationSetup, Method } from '../../core/model';
import type { EditChanged, MethodFactorInput } from '../../shared/dto';
import { expectSubstanceContribution, loadFixture } from '../../../test/helpers/golden-synthetic';
import { CalcJob } from '../calc/job';
import * as api from './data-api';
import { DatabaseService } from './database';
import { EditHistory } from './edit-history';
import {
  copyMethod,
  getMethodFactors,
  getMethodId,
  loadMethod,
  loadUnitTable,
  saveMethod,
  saveProcess,
  saveUnits,
  upsertLibrary,
} from './repositories';

const { model, cases, method } = loadFixture('b22');
const original = method!;
const PROJECT = 'EXAMPLE';
const COPY = 'B22-M (copy)';

let dir: string;
let dbPath: string;
let svc: DatabaseService;
let history: EditHistory;
let ctx: api.DataContext;
let projectId: number;
let originalId: number;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-method-copy-'));
  dbPath = path.join(dir, 'm.db');
  svc = DatabaseService.open(dbPath);
  const db = svc.db;
  saveUnits(db, [...model.units.values()]);
  projectId = upsertLibrary(db, { name: PROJECT, kind: 'project' });
  for (const p of model.libraries[0]!.processes) saveProcess(db, projectId, p);
  const methods = upsertLibrary(db, { name: 'Methods', kind: 'library' });
  saveMethod(db, methods, original, loadUnitTable(db));
  originalId = getMethodId(db, methods, original.name)!;
  history = new EditHistory(() => svc.db);
  const events: EditChanged[] = [];
  ctx = { db, history, changed: (e) => events.push(e) };
});
afterEach(() => {
  svc.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const setup = (methodName: string): CalculationSetup => ({
  name: 'B22 copy',
  calculation: 'analyze',
  method: { method: methodName, library: PROJECT, nwSet: 'B22-NW' },
  products: [{ amount: 1, unit: 'kg', product: 'B22-P', project: PROJECT }],
  perSubCompartment: false,
  excludeInfrastructure: false,
  excludeLongTerm: false,
  chartOptions: {},
});

/** The Total column's steps, calculated in a worker-style job from the database. */
function steps(methodName = COPY) {
  const job = CalcJob.run({
    calcId: 'c',
    dbPath,
    request: { setup: setup(methodName), libraries: [PROJECT] },
  });
  const i = job.result.columns[0]!.impacts!;
  return {
    gw: i.characterization[0]!,
    damage: i.damage![0]!,
    normalization: i.normalization![0]!,
    singleScore: i.singleScore!,
  };
}

const copy = (): number => api.methodCopy(ctx, originalId, projectId, COPY).id;

function factorId(methodId: number, substance: string, sub: string): number {
  const row = getMethodFactors(svc.db, methodId, 'B22-GW').rows.find(
    (r) => r.substance === substance && r.subCompartment === sub,
  );
  expect(row, `${substance} ${sub}`).toBeDefined();
  return row!.id;
}

const co2Low: MethodFactorInput = {
  compartment: 'air',
  subCompartment: 'low. pop.',
  substance: 'Carbon dioxide, fossil',
  value: 3,
  unit: 'kg',
};
const so2: MethodFactorInput = {
  compartment: 'air',
  subCompartment: '(unspecified)',
  substance: 'Sulfur dioxide',
  value: 4,
  unit: 'kg',
};

describe('a copied method gives the B22 numbers', () => {
  it('is stored exactly as the original, apart from its name', () => {
    const id = copyMethod(svc.db, originalId, projectId, COPY, loadUnitTable(svc.db));
    const copied: Method = loadMethod(svc.db, id);
    expect(copied).toEqual({ ...loadMethod(svc.db, originalId), name: COPY });
    expect(copied).toEqual({ ...original, name: COPY });
  });

  it.each(cases.filter((c) => c.indicator !== undefined).map((c) => [c.indicator, c] as const))(
    '%s, as the original',
    (_label, c) => {
      const id = copy();
      expectSubstanceContribution(model, loadMethod(svc.db, id), 'B22-NW', c, model.units);
    },
  );

  it('calculates from the database to the B22 single score (148 Pt)', () => {
    copy();
    const s = steps();
    expect(s.gw).toBeCloseTo(14.8, 12);
    expect(s.damage).toBeCloseTo(29.6, 12);
    expect(s.normalization).toBeCloseTo(14.8, 12);
    expect(s.singleScore).toBeCloseTo(148, 12);
  });
});

describe('edited factors of a project method (hand-computed)', () => {
  it('uses a changed factor, an added one, and undoes and redoes each', () => {
    const id = copy();
    api.methodFactorSave(ctx, id, 'B22-GW', co2Low, factorId(id, co2Low.substance, 'low. pop.'));
    let s = steps();
    expect(s.gw).toBeCloseTo(18.8, 12);
    expect(s.damage).toBeCloseTo(37.6, 12);
    expect(s.normalization).toBeCloseTo(18.8, 12);
    expect(s.singleScore).toBeCloseTo(188, 12);

    api.methodFactorSave(ctx, id, 'B22-GW', so2);
    s = steps();
    expect(s.gw).toBeCloseTo(20.8, 12);
    expect(s.singleScore).toBeCloseTo(208, 12);

    history.undo();
    expect(steps().singleScore).toBeCloseTo(188, 12);
    history.undo();
    expect(steps().singleScore).toBeCloseTo(148, 12);
    history.redo();
    expect(steps().singleScore).toBeCloseTo(188, 12);
    history.redo();
    expect(steps().gw).toBeCloseTo(20.8, 12);
    expect(steps().singleScore).toBeCloseTo(208, 12);
  });

  it('drops a deleted factor, and Undo brings it back', () => {
    const id = copy();
    api.methodFactorDelete(ctx, id, 'B22-GW', factorId(id, 'Methane, fossil', '(unspecified)'));
    let s = steps();
    expect(s.gw).toBeCloseTo(12, 12);
    expect(s.singleScore).toBeCloseTo(120, 12);
    history.undo();
    s = steps();
    expect(s.gw).toBeCloseTo(14.8, 12);
    expect(s.singleScore).toBeCloseTo(148, 12);
    expect(loadMethod(svc.db, id)).toEqual({ ...original, name: COPY });
  });

  it('leaves the original untouched', () => {
    const id = copy();
    api.methodFactorSave(ctx, id, 'B22-GW', co2Low, factorId(id, co2Low.substance, 'low. pop.'));
    expect(loadMethod(svc.db, originalId)).toEqual(original);
  });

  it('undoes the copy, and redoes it as it was, edits included', () => {
    const id = copy();
    api.methodFactorSave(ctx, id, 'B22-GW', so2);
    history.undo();
    history.undo();
    expect(() => loadMethod(svc.db, id)).toThrow();
    history.redo();
    expect(loadMethod(svc.db, id)).toEqual({ ...original, name: COPY });
    history.redo();
    expect(steps().singleScore).toBeCloseTo(168, 12);
  });
});

describe('what copying and editing refuse', () => {
  it('edits only project methods: a library method is copied first', () => {
    const id = factorId(originalId, co2Low.substance, 'low. pop.');
    expect(() => api.methodFactorSave(ctx, originalId, 'B22-GW', co2Low, id)).toThrow(
      'This method is in a read-only library. Copy it to a project to edit it.',
    );
    expect(() => api.methodDelete(ctx, originalId)).toThrow(/read-only library/);
  });

  it('copies only into a project, under a name no method has', () => {
    const methods = getMethodId(svc.db, projectId, COPY);
    expect(methods).toBeUndefined();
    const library = upsertLibrary(svc.db, { name: 'Other library', kind: 'library' });
    expect(() => api.methodCopy(ctx, originalId, library, COPY)).toThrow(/read-only/);
    expect(() => api.methodCopy(ctx, originalId, projectId, original.name)).toThrow(
      'A method named "B22-M" already exists. Choose another name.',
    );
    expect(() => api.methodCopy(ctx, originalId, projectId, '  ')).toThrow('A method needs a name');
    copy();
    expect(() => api.methodCopy(ctx, originalId, projectId, ` ${COPY} `)).toThrow(/already exists/);
  });

  it('refuses a second factor for the same substance, compartment and sub-compartment', () => {
    const id = copy();
    expect(() =>
      api.methodFactorSave(ctx, id, 'B22-GW', {
        ...co2Low,
        substance: ' carbon dioxide, FOSSIL ',
        subCompartment: 'Low. pop.',
      }),
    ).toThrow(/already has a factor for/);
    // Editing a row onto its own key is fine.
    api.methodFactorSave(ctx, id, 'B22-GW', co2Low, factorId(id, co2Low.substance, 'low. pop.'));
  });

  it('needs a known unit, a number and a compartment; a blank sub-compartment is (unspecified)', () => {
    const id = copy();
    expect(() => api.methodFactorSave(ctx, id, 'B22-GW', { ...so2, unit: 'Kg' })).toThrow(
      'Unknown unit "Kg": choose one from the Units table',
    );
    expect(() => api.methodFactorSave(ctx, id, 'B22-GW', { ...so2, value: Number.NaN })).toThrow(
      'The factor must be a number',
    );
    expect(() => api.methodFactorSave(ctx, id, 'B22-GW', { ...so2, compartment: 'sky' })).toThrow(
      'Choose a compartment',
    );
    const out = api.methodFactorSave(ctx, id, 'B22-GW', { ...so2, subCompartment: ' ' });
    expect(out.rows.at(-1)).toMatchObject({
      substance: 'Sulfur dioxide',
      subCompartment: '(unspecified)',
    });
    expect(() => api.methodFactorSave(ctx, id, 'No such', so2)).toThrow(
      'The method has no impact category "No such"',
    );
  });

  it('deletes a project method, and Undo brings it back under the same id', () => {
    const id = copy();
    api.methodDelete(ctx, id);
    expect(() => loadMethod(svc.db, id)).toThrow();
    expect(history.state().undoLabel).toBe(`Delete method "${COPY}"`);
    history.undo();
    expect(loadMethod(svc.db, id)).toEqual({ ...original, name: COPY });
    expect(steps().singleScore).toBeCloseTo(148, 12);
  });
});
