/**
 * A setup calculates with the method it names, library included. Made-up model, values
 * computed by hand: process P makes 1 kg p and emits 2 kg CO2 to air; method "M" exists in
 * "Methods A" (GW factor 1) and in "Methods B" (GW factor 10). Analyze 1 kg p gives GW 2 with A's
 * method and 20 with B's.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CalculationSetup, Method, Process, Unit } from '../../core/model';
import { DatabaseService } from '../services/database';
import { saveMethod, saveProcess, saveUnits, upsertLibrary } from '../services/repositories';
import { CalcFailure, CalcJob } from './job';

let dir: string;
let dbPath: string;

const unit = (name: string, quantity: string): Unit => ({
  name,
  factor: 1,
  referenceUnit: name,
  quantity,
  metric: true,
  calculate: true,
  edit: false,
});

const maker: Process = {
  kind: 'unit',
  categoryType: 'Material',
  name: 'P',
  infrastructure: false,
  metadata: {},
  externalDocuments: [],
  literatureReferences: [],
  products: [
    { name: 'p', amount: 1, unit: 'kg', allocation: 100, wasteType: 'not defined', category: '' },
  ],
  technosphere: [],
  elementary: [
    {
      section: 'emissionsToAir',
      substance: 'Carbon dioxide',
      subCompartment: '(unspecified)',
      amount: 2,
      unit: 'kg',
    },
  ],
  wasteFractions: [],
  parameters: [],
};

const methodM = (factor: number): Method => ({
  name: 'M',
  useDamage: false,
  useNormalization: false,
  useWeighting: false,
  useAddition: false,
  impactCategories: [
    {
      name: 'GW',
      unit: 'kg CO2 eq',
      factors: [
        {
          compartment: 'air',
          subCompartment: '(unspecified)',
          substance: 'Carbon dioxide',
          value: factor,
          unit: 'kg',
        },
      ],
    },
  ],
  damageCategories: [],
  nwSets: [],
});

/** Builds the database: the model, and method M in each of `methodLibraries` (A: 1, B: 10). */
function build(methodLibraries: readonly ('Methods A' | 'Methods B')[]): void {
  const svc = DatabaseService.open(dbPath);
  try {
    const db = svc.db;
    saveUnits(db, [unit('kg', 'Mass'), unit('kg CO2 eq', 'Mass')]);
    saveProcess(db, upsertLibrary(db, { name: 'Project', kind: 'project' }), maker);
    upsertLibrary(db, { name: 'Methods C', kind: 'library' });
    for (const lib of methodLibraries) {
      const id = upsertLibrary(db, { name: lib, kind: 'library' });
      saveMethod(db, id, methodM(lib === 'Methods A' ? 1 : 10));
    }
  } finally {
    svc.close();
  }
}

const setupWith = (library?: string): CalculationSetup => ({
  name: 'Method choice',
  calculation: 'analyze',
  method: { method: 'M', ...(library !== undefined && { library }) },
  products: [{ amount: 1, unit: 'kg', product: 'p', project: 'Project' }],
  perSubCompartment: false,
  excludeInfrastructure: false,
  excludeLongTerm: false,
  chartOptions: {},
});

function gw(library?: string): number {
  const job = CalcJob.run({
    calcId: 'm',
    dbPath,
    request: { setup: setupWith(library), libraries: ['Project'] },
  });
  return job.result.columns[0]!.impacts!.characterization[0]!;
}

function failure(library?: string): CalcFailure {
  try {
    gw(library);
  } catch (e) {
    expect(e).toBeInstanceOf(CalcFailure);
    return e as CalcFailure;
  }
  throw new Error('The calculation did not stop');
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-method-choice-'));
  dbPath = path.join(dir, 'm.db');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('the method a setup calculates with', () => {
  it('uses the method of the library the setup names', () => {
    build(['Methods A', 'Methods B']);
    expect(gw('Methods A')).toBeCloseTo(2, 12);
    expect(gw('Methods B')).toBeCloseTo(20, 12);
  });

  it('stops when the name alone matches methods in several libraries', () => {
    build(['Methods A', 'Methods B']);
    const f = failure();
    expect(f.message).toBe(
      'Several libraries have a method named "M" (Methods A, Methods B). Open the setup and choose one.',
    );
    expect(f.diagnostics.map((d) => d.code)).toEqual(['ambiguous-method']);
  });

  it('uses a uniquely named method without a library, as before', () => {
    build(['Methods A']);
    expect(gw()).toBeCloseTo(2, 12);
  });

  it('stops when the named library has no such method, with no fallback', () => {
    build(['Methods A']);
    const f = failure('Methods C');
    expect(f.message).toBe('Method "M" is not in library "Methods C"');
    expect(f.diagnostics.map((d) => d.code)).toEqual(['missing-method']);
  });
});
