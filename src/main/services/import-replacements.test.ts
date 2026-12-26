import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ImportRecord } from '../../core/io/records';
import type { CalculationSetup, Method, Parameter, Process, ProductStage } from '../../core/model';
import { DatabaseService } from './database';
import { ReplacementKeys, ReplacementTally } from './import-replacements';
import {
  deleteReplaceMatches,
  findReplaceMatches,
  replaceDatabaseParameters,
  replaceKeysOf,
  loadCalculationSetup,
  saveCalculationSetup,
  saveMethod,
  saveParameters,
  saveProcess,
  saveProductStage,
  upsertLibrary,
} from './repositories';

// Made-up records; only the fields the replacement rules read matter.

let dir: string;
let svc: DatabaseService;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-replace-'));
  svc = DatabaseService.open(path.join(dir, 'test.db'));
});

afterEach(() => {
  svc.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const proc = (name: string, identifier?: string): Process => ({
  kind: 'unit',
  categoryType: 'Material',
  ...(identifier !== undefined && { identifier }),
  name,
  infrastructure: false,
  metadata: {},
  externalDocuments: [],
  literatureReferences: [],
  products: [
    {
      name: `${name} out`,
      amount: 1,
      unit: 'kg',
      allocation: 100,
      wasteType: 'not defined',
      category: 'Others',
    },
  ],
  technosphere: [],
  elementary: [],
  wasteFractions: [],
  parameters: [],
});

const stage = (first: string): ProductStage => ({
  stageType: 'assembly',
  products: [{ name: first, amount: 1, unit: 'p', category: 'Others' }],
  lines: [],
  parameters: [],
  unverified: false,
});

const setup = (name: string): CalculationSetup => ({
  name,
  calculation: 'analyze',
  products: [],
  perSubCompartment: false,
  excludeInfrastructure: false,
  excludeLongTerm: false,
  chartOptions: {},
});

const method = (name: string): Method => ({
  name,
  useDamage: false,
  useNormalization: false,
  useWeighting: false,
  useAddition: false,
  impactCategories: [],
  damageCategories: [],
  nwSets: [],
});

const param = (scope: Parameter['scope'], name: string): Parameter => ({
  kind: 'input',
  scope,
  name,
  value: 1,
  hidden: false,
});

const count = (table: string): number =>
  (svc.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** A project holding one of everything an import can replace, plus a library elsewhere. */
function seed(): { project: number; other: number } {
  const db = svc.db;
  const project = upsertLibrary(db, { name: 'XR', kind: 'project' });
  const other = upsertLibrary(db, { name: 'Elsewhere', kind: 'project' });
  saveProcess(db, project, proc('XR P')); // made in the app: no identifier
  saveProcess(db, project, proc('XR Q', 'ID-Q'));
  saveProcess(db, project, proc('XR R', 'ID-R'));
  saveProcess(db, other, proc('XR P'));
  saveProductStage(db, project, stage('XR bottle'));
  saveCalculationSetup(db, project, setup('XR setup'));
  saveMethod(db, project, method('XR method'));
  saveParameters(db, project, [param('project', 'k'), param('project', 'm')]);
  replaceDatabaseParameters(db, [param('database', 'k')]);
  return { project, other };
}

const records: ImportRecord[] = [
  { type: 'process', process: proc('XR P') },
  // Same identifier, another name: still replaced, and named as stored.
  { type: 'process', process: proc('XR Q renamed', 'ID-Q') },
  // A same-named process with an identifier doesn't match one without.
  { type: 'process', process: proc('XR P', 'ID-NEW') },
  { type: 'productStage', stage: stage('XR bottle') },
  { type: 'calculationSetup', setup: setup('XR setup') },
  { type: 'method', method: method('XR method') },
  { type: 'parameters', parameters: [param('project', 'k'), param('project', 'new')] },
  // Belongs to no library: an import asks about it instead.
  { type: 'parameters', parameters: [param('database', 'k')] },
];

describe('parameter sets of a replaced setup', () => {
  const parameterSets = {
    parameters: [{ level: 'project', library: 'XR', name: 'k' }],
    sets: [{ name: 'Low', values: [0.5] }],
  } as const;

  it('stay when the file has none, as no file can bring them back', () => {
    const { project } = seed();
    saveCalculationSetup(svc.db, project, { ...setup('XR setup'), parameterSets });
    const again = saveCalculationSetup(svc.db, project, { ...setup('XR setup'), comment: 'new' });
    expect(loadCalculationSetup(svc.db, again)).toMatchObject({ comment: 'new', parameterSets });
    const other = saveCalculationSetup(svc.db, project, setup('XR other'));
    expect(loadCalculationSetup(svc.db, other)).not.toHaveProperty('parameterSets');
  });
});

describe('replacement rules', () => {
  it('finds exactly what the delete removes, for every kind', () => {
    const { project } = seed();
    for (const r of records) {
      for (const key of replaceKeysOf(r)) {
        const found = findReplaceMatches(svc.db, project, key).length;
        expect(deleteReplaceMatches(svc.db, project, key)).toBe(found);
        expect(findReplaceMatches(svc.db, project, key)).toEqual([]);
      }
    }
    // Left: XR R, the other library's XR P, the parameter m and, outside the library, the
    // database's k.
    expect(count('processes')).toBe(2);
    expect(count('product_stages')).toBe(0);
    expect(count('calculation_setups')).toBe(0);
    expect(count('methods')).toBe(0);
    expect(count('parameters')).toBe(1);
    expect(count('database_parameters')).toBe(1);
  });

  it('counts what a file would replace, by kind and rule, with the stored names', () => {
    const { project } = seed();
    const keys = new ReplacementKeys();
    for (const r of records) keys.add(r);
    // A record repeated in the file is counted once.
    keys.add(records[0]!);

    const r = keys.countIn(svc.db, 'XR', project);
    expect(r).toEqual({
      library: 'XR',
      exists: true,
      total: 6,
      groups: [
        { kind: 'process', by: 'identifier', count: 1, names: ['XR Q'] },
        { kind: 'process', by: 'name', count: 1, names: ['XR P'] },
        { kind: 'productStage', by: 'name', count: 1, names: ['XR bottle'] },
        { kind: 'calculationSetup', by: 'name', count: 1, names: ['XR setup'] },
        { kind: 'method', by: 'name', count: 1, names: ['XR method'] },
        { kind: 'parameters', by: 'name', count: 1, names: ['k'] },
      ],
    });
    expect(keys.countIn(svc.db, 'New one', undefined)).toEqual({
      library: 'New one',
      exists: false,
      groups: [],
      total: 0,
    });
  });

  it('tallies while storing, without counting what the same import stored', () => {
    const { project } = seed();
    const tally = new ReplacementTally(svc.db);
    const store = (r: ImportRecord) => {
      tally.before(project, r);
      if (r.type === 'process') {
        for (const k of replaceKeysOf(r)) deleteReplaceMatches(svc.db, project, k);
        saveProcess(svc.db, project, r.process);
      }
    };
    store({ type: 'process', process: proc('XR P') });
    // The file names XR P twice: the second replaces the first one's row, not a stored one.
    store({ type: 'process', process: proc('XR P') });
    store({ type: 'process', process: proc('Brand new') });
    expect(tally.replaced).toEqual({ process: 1 });
  });
});
