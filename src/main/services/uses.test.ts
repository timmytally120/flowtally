import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { calculate } from '../../core/engine/calculate';
import type {
  CalculationSetup,
  Method,
  Process,
  ProductStage,
  TechnosphereExchange,
  Unit,
} from '../../core/model';
import { DatabaseService } from './database';
import { libraryDelete } from './library-api';
import { defaultLibraries, loadModel } from './model-loader';
import {
  deleteProcess,
  itemDependents,
  libraryDependents,
  MAX_DEPENDENT_USERS,
  refuseIfUsed,
  replaceProjectLibraries,
  saveCalculationSetup,
  saveMethod,
  saveProcess,
  saveProductStage,
  saveUnits,
  upsertLibrary,
} from './repositories';

/** What uses a process, a product stage or a library. Made-up models. */

let dir: string;
let svc: DatabaseService;
let lib: { p: number; agg: number; a: number; b: number; p2: number };

const kg: Unit = {
  name: 'kg',
  factor: 1,
  referenceUnit: 'kg',
  quantity: 'Mass',
  metric: true,
  calculate: true,
  edit: false,
};

const product = (name: string) => ({
  name,
  amount: 1,
  unit: 'kg',
  allocation: 100,
  wasteType: 'not defined',
  category: '',
});

const input = (name: string, provider?: string): TechnosphereExchange => ({
  section: 'materialsFuels',
  name,
  amount: 1,
  unit: 'kg',
  ...(provider !== undefined && { provider }),
});

/** Saves a process that makes `products` from 1 kg of each input. */
function process(
  library: number,
  name: string,
  products: string | string[],
  inputs: (string | TechnosphereExchange)[] = [],
  more: Partial<Process> = {},
): number {
  return saveProcess(svc.db, library, {
    kind: 'unit',
    categoryType: 'Material',
    name,
    infrastructure: false,
    metadata: {},
    externalDocuments: [],
    literatureReferences: [],
    products: [products].flat().map(product),
    technosphere: inputs.map((i) => (typeof i === 'string' ? input(i) : i)),
    elementary: [],
    wasteFractions: [],
    parameters: [],
    ...more,
  });
}

const stage = (library: number, name: string, lines: ProductStage['lines']): number =>
  saveProductStage(svc.db, library, {
    stageType: 'assembly',
    products: [{ name, amount: 1, unit: 'kg', category: '' }],
    lines,
    parameters: [],
    unverified: false,
  });

const line = (name: string): ProductStage['lines'][number] => ({
  section: 'materialsAssemblies',
  name,
  amount: 1,
  unit: 'kg',
});

const setupOf = (
  project: string,
  name: string,
  more: Partial<CalculationSetup> = {},
): CalculationSetup => ({
  name: `Run ${name}`,
  calculation: 'analyze',
  products: [{ amount: 1, unit: 'kg', product: name, project }],
  perSubCompartment: false,
  excludeInfrastructure: false,
  excludeLongTerm: false,
  chartOptions: {},
  ...more,
});

const METHOD: Method = {
  name: 'M',
  useDamage: false,
  useNormalization: false,
  useWeighting: false,
  useAddition: false,
  impactCategories: [],
  damageCategories: [],
  nwSets: [],
};

const NONE = { libraries: [], users: [], mutual: [], setups: [], defaultMethodOf: [] };
const usersOf = (kind: 'process' | 'stage', id: number): string[] =>
  itemDependents(svc.db, kind, id).users.map((u) => u.name);
const usersOfLibrary = (id: number): string[] =>
  libraryDependents(svc.db, id).users.map((u) => `${u.library}: ${u.name}`);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-uses-'));
  svc = DatabaseService.open(path.join(dir, 'test.db'));
  saveUnits(svc.db, [kg]);
  lib = {
    p: upsertLibrary(svc.db, { name: 'P', kind: 'project' }),
    agg: upsertLibrary(svc.db, { name: 'Agg', kind: 'aggregated' }),
    a: upsertLibrary(svc.db, { name: 'LibA', kind: 'library' }),
    b: upsertLibrary(svc.db, { name: 'LibB', kind: 'library' }),
    p2: upsertLibrary(svc.db, { name: 'P2', kind: 'project' }),
  };
});
afterEach(() => {
  svc.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('itemDependents', () => {
  it('names the processes and product stages that link to a process, once each', () => {
    const part = process(lib.p, 'Part made', ['Part', 'By-product']);
    expect(itemDependents(svc.db, 'process', part)).toEqual(NONE);
    const frame = process(lib.p, 'Frame made', 'Frame', ['Part', 'By-product']);
    const kit = stage(lib.p, 'Kit', [line(' PART ')]);
    expect(itemDependents(svc.db, 'process', part)).toEqual({
      ...NONE,
      libraries: [{ library: 'P', processes: 1, stages: 1 }],
      users: [
        { kind: 'process', id: frame, name: 'Frame made', library: 'P' },
        { kind: 'stage', id: kit, name: 'Kit', library: 'P' },
      ],
    });
    // The second product alone counts too, and a stage can be used by a stage.
    expect(usersOf('process', process(lib.p, 'X', ['Main', 'Side']))).toEqual([]);
    stage(lib.p, 'Set', [line('Kit'), line('Side')]);
    expect(usersOf('stage', kit)).toEqual(['Set']);
  });

  it('a process that uses only itself is not in use', () => {
    const loop = process(lib.p, 'Loop', 'Loop', ['Loop']);
    expect(itemDependents(svc.db, 'process', loop)).toEqual(NONE);
  });

  it("a waste scenario's destination, and the scenario a process sends waste to", () => {
    const waste = (kind: 'treatment' | 'scenario', name: string): Partial<Process> => ({
      categoryType: kind === 'scenario' ? 'Waste scenario' : 'Waste treatment',
      wasteOutput: {
        kind,
        name,
        amount: 1,
        unit: 'kg',
        wasteType: 'All waste types',
        category: '',
      },
    });
    const landfill = process(lib.p, 'Landfill', [], [], waste('treatment', 'To landfill'));
    const scenario = process(lib.p, 'Scenario', [], [], {
      ...waste('scenario', 'Mixed waste'),
      wasteFractions: [{ section: 'remainingWaste', destination: 'To landfill', percentage: 100 }],
    });
    process(lib.p, 'Shop', 'Shop', [{ ...input('Mixed waste'), section: 'wasteToTreatment' }]);
    expect(usersOf('process', landfill)).toEqual(['Scenario']);
    expect(usersOf('process', scenario)).toEqual(['Shop']);
  });

  it('only the process that calculations link to is in use', () => {
    const own = process(lib.p, 'Own part', 'Part');
    const other = process(lib.p2, 'Other part', 'Part');
    process(lib.p, 'Frame', 'Frame', ['Part']);
    replaceProjectLibraries(svc.db, lib.p, [lib.p2]);
    expect(usersOf('process', own)).toEqual(['Frame']);
    expect(usersOf('process', other)).toEqual([]);
    deleteProcess(svc.db, own);
    expect(usersOf('process', other)).toEqual(['Frame']);
    // P no longer links to P2.
    replaceProjectLibraries(svc.db, lib.p, []);
    expect(usersOf('process', other)).toEqual([]);
  });

  it('of two with the same product in one library neither is linked, unless an input names it', () => {
    const one = process(lib.p, 'Part 1', 'Part', [], { identifier: 'id-1' });
    const two = process(lib.p, 'Part 2', 'Part', [], { identifier: 'id-2' });
    process(lib.p, 'Frame', 'Frame', ['Part']);
    expect([usersOf('process', one), usersOf('process', two)]).toEqual([[], []]);
    process(lib.p, 'Door', 'Door', [input('Part', 'id-2')]);
    expect([usersOf('process', one), usersOf('process', two)]).toEqual([[], ['Door']]);
  });

  it('setups that name its product are listed, and do not stop the delete', () => {
    const part = process(lib.p, 'Part made', 'Part');
    const id = saveCalculationSetup(svc.db, lib.p2, setupOf('P', 'part'));
    saveCalculationSetup(svc.db, lib.p, setupOf('P2', 'Part')); // P2 doesn't link to P
    const found = itemDependents(svc.db, 'process', part);
    expect(found).toEqual({ ...NONE, setups: [{ id, name: 'Run part', library: 'P2' }] });
    expect(() => refuseIfUsed('Part made', found)).not.toThrow();
  });

  it('a setup says which product it would use instead', () => {
    const part = process(lib.p, 'Part made', 'Part');
    process(lib.a, 'Part A', 'Part');
    replaceProjectLibraries(svc.db, lib.p, [lib.a]);
    saveCalculationSetup(svc.db, lib.p, setupOf('P', 'Part'));
    expect(itemDependents(svc.db, 'process', part).setups).toMatchObject([{ instead: 'LibA' }]);
  });

  it('a product in an unknown unit provides nothing', () => {
    const bad = { ...product('Part'), unit: 'furlong' };
    const own = process(lib.p, 'Bad part', [], [], { products: [bad] });
    const part = process(lib.a, 'Part A', 'Part');
    process(lib.p, 'Frame', 'Frame', ['Part']);
    replaceProjectLibraries(svc.db, lib.p, [lib.a]);
    expect([usersOf('process', own), usersOf('process', part)]).toEqual([[], ['Frame']]);
  });

  it('lines of a product stage without a product are not uses', () => {
    const part = process(lib.p, 'Part made', 'Part');
    const empty = stage(lib.p, 'Kit', [line('Part')]);
    expect(usersOf('process', part)).toEqual(['Kit']);
    svc.db.prepare('DELETE FROM stage_products WHERE stage_id = ?').run(empty);
    expect(usersOf('process', part)).toEqual([]);
  });

  it('a saved comparison of two projects links over both lists', () => {
    const screw = process(lib.b, 'Screw B', 'Screw');
    process(lib.p, 'Frame', 'Frame', ['Screw']);
    process(lib.p2, 'Door', 'Door');
    replaceProjectLibraries(svc.db, lib.p, [lib.a]);
    replaceProjectLibraries(svc.db, lib.p2, [lib.b]);
    expect(usersOf('process', screw)).toEqual([]);
    const line = (project: string, name: string) => ({
      amount: 1,
      unit: 'kg',
      product: name,
      project,
    });
    const products = [line('P', 'Frame'), line('P2', 'Door')];
    saveCalculationSetup(svc.db, lib.p, setupOf('P', 'Both', { calculation: 'compare', products }));
    expect(usersOf('process', screw)).toEqual(['Frame']);
    expect(usersOfLibrary(lib.b)).toEqual(['P: Frame']);
  });

  it('an unknown id is an error', () => {
    expect(() => itemDependents(svc.db, 'process', 999)).toThrow('No process with id 999');
    expect(() => itemDependents(svc.db, 'stage', 999)).toThrow('No product stage with id 999');
  });
});

describe('libraryDependents', () => {
  const seedParts = () => {
    process(lib.p, 'Use', 'Service', ['Part']);
    process(lib.a, 'Part A', 'Part');
    process(lib.b, 'Part B', 'Part');
  };

  it('the library that calculations link to is in use, also when another has the product', () => {
    seedParts();
    expect(libraryDependents(svc.db, lib.a)).toEqual(NONE); // P doesn't link to it
    replaceProjectLibraries(svc.db, lib.p, [lib.a, lib.b]);
    expect(usersOfLibrary(lib.a)).toEqual(['P: Use']);
    // Only ticked: nothing of it is used.
    expect(usersOfLibrary(lib.b)).toEqual([]);
    replaceProjectLibraries(svc.db, lib.p, [lib.b, lib.a]);
    expect([usersOfLibrary(lib.a), usersOfLibrary(lib.b)]).toEqual([[], ['P: Use']]);
  });

  it('uses inside the library do not count, and duplicates in it do', () => {
    seedParts();
    process(lib.a, 'Hinge', 'Hinge', ['Part']);
    expect(usersOfLibrary(lib.a)).toEqual([]);
    process(lib.a, 'Part A2', 'Part');
    replaceProjectLibraries(svc.db, lib.p, [lib.a]);
    expect(usersOfLibrary(lib.a)).toEqual(['P: Use']);
  });

  it("another library's process counts when a project brings the two together", () => {
    seedParts();
    process(lib.b, 'Screw B', 'Screw');
    process(lib.a, 'Hinge', 'Hinge', ['Screw']);
    expect(usersOfLibrary(lib.b)).toEqual([]);
    replaceProjectLibraries(svc.db, lib.p, [lib.a, lib.b]);
    expect(usersOfLibrary(lib.b)).toEqual(['LibA: Hinge']);
    // An aggregated library is linked by default.
    process(lib.agg, 'Bolt', 'BOLT ');
    process(lib.p2, 'Panel', 'Panel', ['bolt', 'Bolt']);
    expect(usersOfLibrary(lib.agg)).toEqual(['P2: Panel']);
  });

  it('setups that name its products or method, and default methods, are listed', () => {
    seedParts();
    saveMethod(svc.db, lib.b, METHOD);
    const one = saveCalculationSetup(svc.db, lib.p2, setupOf('LibB', 'Part'));
    const two = saveCalculationSetup(
      svc.db,
      lib.p2,
      setupOf('P', 'Service', { method: { method: 'M' } }),
    );
    svc.db.exec('UPDATE calculation_setups SET method_library = NULL');
    svc.db.exec("UPDATE libraries SET default_method = 'M' WHERE name = 'P'");
    expect(libraryDependents(svc.db, lib.b)).toEqual({
      ...NONE,
      setups: [
        { id: one, name: 'Run Part', library: 'P2' },
        { id: two, name: 'Run Service', library: 'P2' },
      ],
      defaultMethodOf: ['P'],
    });
    // A method named without its library counts while the name is unique.
    saveMethod(svc.db, lib.a, METHOD);
    expect(libraryDependents(svc.db, lib.b)).toEqual({
      ...NONE,
      setups: [{ id: one, name: 'Run Part', library: 'P2' }],
    });
  });

  it('read-only libraries that use each other can still be deleted; a project use still stops it', () => {
    const agg2 = upsertLibrary(svc.db, { name: 'Agg2', kind: 'aggregated' });
    process(lib.agg, 'One', 'One', ['Two']);
    process(agg2, 'Two', 'Two', ['One']);
    const mutual = [{ library: 'Agg2', processes: 1, stages: 0 }];
    expect(libraryDependents(svc.db, lib.agg)).toEqual({ ...NONE, mutual });
    process(lib.p, 'Use', 'Service', ['One']);
    expect(libraryDependents(svc.db, lib.agg)).toMatchObject({ mutual, users: [{ name: 'Use' }] });
    // Used one way only: the user can go first.
    const agg3 = upsertLibrary(svc.db, { name: 'Agg3', kind: 'aggregated' });
    process(agg3, 'Three', 'Three', ['Two']);
    expect(usersOfLibrary(agg2)).toEqual(['Agg3: Three']);
    libraryDelete(svc.db, { id: agg3 });
    libraryDelete(svc.db, { id: agg2 });
  });

  it('libraryDelete refuses a library in use and leaves it; its user can go first', () => {
    seedParts();
    replaceProjectLibraries(svc.db, lib.p, [lib.a]);
    const parts = () =>
      svc.db.prepare('SELECT COUNT(*) FROM processes WHERE library_id = ?').pluck().get(lib.a);
    expect(() => libraryDelete(svc.db, { id: lib.a })).toThrow(
      '"LibA" can\'t be deleted: used by "Use"',
    );
    expect(parts()).toBe(1);
    libraryDelete(svc.db, { id: lib.p });
    libraryDelete(svc.db, { id: lib.a });
    expect(parts()).toBe(0);
  });

  it('counts every user and names the first ones', () => {
    process(lib.agg, 'Part', 'Part');
    for (let i = 0; i < MAX_DEPENDENT_USERS + 5; i++) process(lib.p, `U${i}`, `U${i}`, ['Part']);
    const found = libraryDependents(svc.db, lib.agg);
    expect(found.libraries).toEqual([
      { library: 'P', processes: MAX_DEPENDENT_USERS + 5, stages: 0 },
    ]);
    expect(found.users).toHaveLength(MAX_DEPENDENT_USERS);
    expect(() => refuseIfUsed('Agg', found)).toThrow(
      '"Agg" can\'t be deleted: used by "U0", "U1", "U2" and 202 more',
    );
  });
});

describe('agreement with the engine', () => {
  it('the users found are the processes whose columns link to it', () => {
    const ids = new Map<string, number>();
    const add = (library: number, name: string, out: string, inputs: string[] = []) =>
      ids.set(name, process(library, name, out, inputs));
    add(lib.p, 'P part', 'Part');
    add(lib.a, 'A part', ' part');
    add(lib.b, 'B part', 'PART');
    add(lib.a, 'A screw', 'Screw', ['Part']);
    add(lib.b, 'B screw', 'screw ', ['Part', 'Bolt']);
    add(lib.b, 'B bolt', 'Bolt', ['Glue']);
    add(lib.p, 'P glue', 'Glue');
    add(lib.p, 'P panel', 'Panel', ['Screw', 'Part']);
    add(lib.p, 'P top', 'Top', ['Panel', 'Screw', 'Bolt', 'Glue']);
    for (const order of [
      [lib.a, lib.b],
      [lib.b, lib.a],
    ]) {
      replaceProjectLibraries(svc.db, lib.p, order);
      const setup = setupOf('P', 'Top');
      const { system } = calculate(
        loadModel(svc.db, defaultLibraries(svc.db, setup)),
        setup,
        undefined,
      );
      const expected = new Map([...ids.keys()].map((name) => [name, new Set<string>()]));
      system.activities.forEach((a, column) => {
        for (const l of system.links[column] ?? []) {
          expected.get(system.activities[l.provider]!.processName)!.add(a.processName);
        }
      });
      for (const [name, id] of ids) {
        expect(new Set(usersOf('process', id)), name).toEqual(expected.get(name));
      }
      expect(expected.get('P part')).toEqual(new Set(['P panel']));
    }
  });
});
