import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { calculate } from '../../core/engine';
import type { CalculationSetup, Method, Process, Unit } from '../../core/model';
import { DatabaseService } from './database';
import { findMethod, findSetup, loadModel } from './model-loader';
import {
  saveCalculationSetup,
  saveMethod,
  saveParameters,
  saveProcess,
  saveUnits,
  upsertLibrary,
} from './repositories';

let dir: string;
let svc: DatabaseService;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-model-'));
  svc = DatabaseService.open(path.join(dir, 'test.db'));
});
afterEach(() => {
  svc.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const unit = (name: string, factor: number, referenceUnit: string, quantity: string): Unit => ({
  name,
  factor,
  referenceUnit,
  quantity,
  metric: true,
  calculate: true,
  edit: false,
});
const proc = (name: string, p: Partial<Process>): Process => ({
  kind: 'unit',
  categoryType: 'Material',
  name,
  infrastructure: false,
  metadata: {},
  externalDocuments: [],
  literatureReferences: [],
  products: [],
  technosphere: [],
  elementary: [],
  wasteFractions: [],
  parameters: [],
  ...p,
});
const method: Method = {
  name: 'M',
  useDamage: false,
  useNormalization: false,
  useWeighting: true,
  useAddition: true,
  weightingUnit: 'Pt',
  impactCategories: [
    {
      name: 'GW',
      unit: 'kg CO2 eq',
      factors: [
        {
          compartment: 'air',
          subCompartment: '(unspecified)',
          substance: 'CO2',
          value: 1,
          unit: 'kg',
        },
      ],
    },
  ],
  damageCategories: [],
  nwSets: [
    { name: 'W', level: 'impact', normalization: [], weighting: [{ category: 'GW', value: 2 }] },
  ],
};

describe('model loader', () => {
  it('loads libraries, setups and methods from SQLite and calculates the same as in memory', () => {
    const db = svc.db;
    saveUnits(db, [
      unit('kg', 1, 'kg', 'Mass'),
      unit('g', 0.001, 'kg', 'Mass'),
      unit('Pt', 1, 'Pt', 'Indicator'),
    ]);
    const fg = upsertLibrary(db, { name: 'FG', kind: 'project' });
    const bg = upsertLibrary(db, { name: 'BG', kind: 'aggregated' });
    const lib = upsertLibrary(db, { name: 'Methods', kind: 'library' });
    saveProcess(
      db,
      fg,
      proc('Maker', {
        products: [
          {
            name: 'Thing',
            amount: 'n',
            unit: 'kg',
            allocation: 100,
            wasteType: 'not defined',
            category: '',
          },
        ],
        technosphere: [{ section: 'materialsFuels', name: 'Stuff', amount: 500, unit: 'g' }],
        elementary: [
          {
            section: 'emissionsToAir',
            substance: 'CO2',
            subCompartment: '(unspecified)',
            amount: 1,
            unit: 'kg',
          },
        ],
      }),
    );
    saveParameters(db, fg, [
      { kind: 'input', scope: 'project', name: 'n', value: 2, hidden: false },
    ]);
    saveProcess(
      db,
      bg,
      proc('Stuff', {
        kind: 'system',
        products: [
          {
            name: 'Stuff',
            amount: 1,
            unit: 'kg',
            allocation: 100,
            wasteType: 'not defined',
            category: '',
          },
        ],
        elementary: [
          {
            section: 'emissionsToAir',
            substance: 'CO2',
            subCompartment: '(unspecified)',
            amount: 3,
            unit: 'kg',
          },
        ],
      }),
    );
    saveMethod(db, lib, method);
    const setup: CalculationSetup = {
      name: 'Run',
      calculation: 'analyze',
      method: { method: 'M', nwSet: 'W' },
      products: [{ amount: 1, unit: 'kg', product: 'Thing', project: 'FG' }],
      perSubCompartment: false,
      excludeInfrastructure: false,
      excludeLongTerm: false,
      chartOptions: {},
    };
    saveCalculationSetup(db, fg, setup);

    const found = findSetup(db, 'Run');
    expect(found?.library).toBe('FG');
    expect(findSetup(db, 'Nope')).toBeUndefined();
    const m = findMethod(db, 'M')!;
    const model = loadModel(db, ['FG', 'BG']);
    expect(model.libraries.map((l) => l.processes.length)).toEqual([1, 1]);
    expect(() => loadModel(db, ['Missing'])).toThrow(/No library/);

    // 1 kg Thing = half the Maker process (n = 2 kg): CO2 0.5 + Stuff 0.25 kg × 3 = 1.25 → 2.5 Pt.
    const r = calculate(model, found!.setup, m);
    expect(r.columns[0]!.impacts!.singleScore).toBeCloseTo(2.5, 12);
  });
});
