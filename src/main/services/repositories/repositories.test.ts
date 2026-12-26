import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createUnitTable,
  type CalculationSetup,
  type CharacterizationFactor,
  type Method,
  type Process,
  type ProductStage,
  type Unit,
} from '../../../core/model';
import { DatabaseService, runMigrations } from '../database';
import { MIGRATIONS } from '../migrations';
import {
  countSubstances,
  deleteLibrary,
  deleteMatchingProcesses,
  deleteMatchingStages,
  findProcessByProduct,
  getLibraryId,
  getMethodId,
  listMethods,
  listProcesses,
  loadCalculationSetup,
  loadMethod,
  loadParameters,
  loadProcess,
  loadProductStage,
  loadQuantities,
  loadUnitTable,
  saveCalculationSetup,
  saveImport,
  saveMethod,
  saveParameters,
  saveProcess,
  saveProductStage,
  saveQuantities,
  saveSubstances,
  saveUnits,
  listWasteTypes,
  saveWasteTypes,
  providersByName,
  resolveNames,
  searchProcesses,
  searchProducts,
  searchSubstances,
  upsertLibrary,
} from './index';
import type { ProductFilter, ProductRef } from '../../../shared/dto';

let dir: string;
let svc: DatabaseService;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-repo-'));
  svc = DatabaseService.open(path.join(dir, 'test.db'));
});

afterEach(() => {
  svc.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const count = (table: string): number =>
  (svc.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

const lib = () =>
  upsertLibrary(svc.db, { name: 'Test lib', kind: 'library', comment: 'synthetic' });

const sampleProcess: Process = {
  kind: 'unit',
  categoryType: 'Processing',
  identifier: 'ZZ0001',
  name: 'Zorbium smelting, at plant',
  infrastructure: false,
  metadata: { Status: 'Draft', Geography: 'Nowhere', Comment: 'Invented' },
  externalDocuments: [{ name: 'doc-a.pdf', comment: 'first' }, { name: 'doc-b.pdf' }],
  literatureReferences: [{ name: 'Quux 2001' }],
  products: [
    {
      name: 'Zorbium ingot',
      amount: 1,
      unit: 'kg',
      allocation: 60,
      wasteType: 'not defined',
      category: 'Metals\\Zorbium',
    },
    {
      name: 'Slag glorp',
      amount: 'Yield * 0.5',
      unit: 'kg',
      allocation: 'Share_slag',
      wasteType: 'not defined',
      category: 'Others',
      comment: 'co-product',
    },
  ],
  wasteOutput: {
    kind: 'treatment',
    name: 'Glorp treatment',
    amount: 1,
    unit: 'kg',
    wasteType: 'Glorp waste',
    category: 'Waste treatment\\Glorp',
    comment: 'w',
  },
  technosphere: [
    {
      section: 'materialsFuels',
      name: 'Zorbium ore',
      amount: 2.5,
      unit: 'kg',
      uncertainty: { distribution: 'lognormal', sd2: 1.2 },
      comment: 'ore',
    },
    { section: 'electricityHeat', name: 'Power, quux grid', amount: '3.6 * Eff', unit: 'MJ' },
    { section: 'avoidedProducts', name: 'Heat credit', amount: 0.1, unit: 'MJ' },
    {
      section: 'wasteToTreatment',
      name: 'Glorp to landfill',
      amount: 0,
      unit: 'kg',
      uncertainty: { distribution: 'triangle', min: 0, max: 0.2 },
    },
  ],
  elementary: [
    {
      section: 'resources',
      substance: 'Quux, in ground',
      subCompartment: 'in ground',
      amount: 1e-9,
      unit: 'kg',
    },
    {
      section: 'emissionsToAir',
      substance: 'Carbon blob',
      subCompartment: '(unspecified)',
      amount: 0.123456789012345,
      unit: 'kg',
      uncertainty: { distribution: 'normal', sd2: 0.01, min: 0.1, max: 0.2 },
    },
    {
      section: 'emissionsToWater',
      substance: 'Nitrate zeta',
      subCompartment: 'river',
      amount: 'Leach / 2',
      unit: 'g',
      uncertainty: { distribution: 'undefined' },
    },
  ],
  wasteFractions: [
    { section: 'separatedWaste', destination: 'Recycle', wasteType: 'Paper', percentage: 30 },
    {
      section: 'remainingWaste',
      destination: 'Landfill',
      percentage: '100 - Sep',
      comment: 'rest',
    },
  ],
  parameters: [
    {
      kind: 'input',
      scope: 'process',
      name: 'Yield',
      value: 0.8,
      uncertainty: { distribution: 'uniform', min: 0.7, max: 0.9 },
      hidden: false,
      comment: 'yield',
    },
    { kind: 'input', scope: 'process', name: 'Eff', value: 1, hidden: true },
    { kind: 'calculated', scope: 'process', name: 'Share_slag', expression: '100 - Yield * 100' },
  ],
};

describe('migrations', () => {
  it('applies every migration on a new file, and nothing on reopen', () => {
    expect(svc.schemaVersion).toBe(MIGRATIONS.at(-1)!.id);
    const file = svc.path;
    svc.close();
    svc = DatabaseService.open(file);
    expect(runMigrations(svc.db, MIGRATIONS)).toEqual([]);
    expect(svc.schemaVersion).toBe(MIGRATIONS.at(-1)!.id);
  });
});

describe('processes', () => {
  it('round-trips a process with every exchange kind', () => {
    const lid = lib();
    const id = saveProcess(svc.db, lid, sampleProcess);
    expect(loadProcess(svc.db, id)).toEqual(sampleProcess);
  });

  it('finds the processes a re-import replaces, by identifier or else by name', () => {
    const lid = lib();
    const other = upsertLibrary(svc.db, { name: 'Other', kind: 'project' });
    const withId: Process = { ...sampleProcess, identifier: 'ZZ0001', name: 'Renamed' };
    const noId: Process = { ...sampleProcess, name: 'Plain' };
    delete (noId as { identifier?: string }).identifier;
    saveProcess(svc.db, lid, { ...withId, name: 'Old name' });
    saveProcess(svc.db, lid, noId);
    saveProcess(svc.db, other, withId);
    expect(deleteMatchingProcesses(svc.db, lid, withId)).toBe(1);
    expect(deleteMatchingProcesses(svc.db, lid, noId)).toBe(1);
    expect(deleteMatchingProcesses(svc.db, lid, noId)).toBe(0);
    expect(listProcesses(svc.db, other)).toHaveLength(1);
  });

  it('omits absent optional fields instead of returning undefined', () => {
    const lid = lib();
    const minimal: Process = {
      kind: 'system',
      categoryType: 'Material',
      name: 'Bare',
      infrastructure: true,
      metadata: {},
      externalDocuments: [],
      literatureReferences: [],
      products: [
        { name: 'Bare prod', amount: 1, unit: 'p', allocation: 100, wasteType: 'x', category: 'c' },
      ],
      technosphere: [{ section: 'materialsFuels', name: 'Inp', amount: 1, unit: 'p' }],
      elementary: [],
      wasteFractions: [],
      parameters: [],
    };
    const loaded = loadProcess(svc.db, saveProcess(svc.db, lid, minimal));
    expect(loaded).toEqual(minimal);
    expect('identifier' in loaded).toBe(false);
    expect('wasteOutput' in loaded).toBe(false);
    expect('comment' in loaded.products[0]!).toBe(false);
    expect('uncertainty' in loaded.technosphere[0]!).toBe(false);
  });

  it('keeps exact numbers and expression strings, including zero and awkward text', () => {
    const lid = lib();
    const p: Process = {
      ...sampleProcess,
      products: [
        {
          name: 'P',
          amount: 0,
          unit: 'kg',
          allocation: '0',
          wasteType: 'w',
          category: 'c',
        },
      ],
      technosphere: [
        { section: 'materialsFuels', name: 'A', amount: '1', unit: 'kg' },
        { section: 'materialsFuels', name: 'B', amount: -2.2250738585072014e-308, unit: 'kg' },
        { section: 'materialsFuels', name: 'C', amount: Number.MAX_VALUE, unit: 'kg' },
        { section: 'materialsFuels', name: 'D', amount: 'x * \'y\' "z"', unit: 'kg' },
      ],
    };
    expect(loadProcess(svc.db, saveProcess(svc.db, lid, p))).toEqual(p);
  });

  it('lists processes with products and finds one by product', () => {
    const lid = lib();
    const id = saveProcess(svc.db, lid, sampleProcess);
    expect(listProcesses(svc.db, lid)).toEqual([
      { id, name: sampleProcess.name, products: ['Zorbium ingot', 'Slag glorp'] },
    ]);
    expect(findProcessByProduct(svc.db, lid, 'Slag glorp')).toBe(id);
    expect(findProcessByProduct(svc.db, lid, 'Nope')).toBeUndefined();
  });

  it('throws when a process is missing', () => {
    expect(() => loadProcess(svc.db, 999)).toThrow(/999/);
  });
});

describe('product stages and parameters', () => {
  const assembly: ProductStage = {
    stageType: 'assembly',
    status: 'Checked',
    products: [{ name: 'Gizmo', amount: 1, unit: 'p', category: 'Others', comment: 'g' }],
    lines: [
      { section: 'materialsAssemblies', name: 'Zorbium ingot', amount: 2, unit: 'kg' },
      {
        section: 'processes',
        name: 'Power, quux grid',
        amount: 'Hours * 2',
        unit: 'MJ',
        uncertainty: { distribution: 'lognormal', sd2: 1.5 },
        comment: 'c',
      },
    ],
    parameters: [{ kind: 'input', scope: 'process', name: 'Hours', value: 4, hidden: false }],
    unverified: false,
  };
  const lifeCycle: ProductStage = {
    stageType: 'life cycle',
    products: [{ name: 'Gizmo life', amount: 1, unit: 'p', category: 'Others' }],
    lines: [{ section: 'assembly', name: 'Gizmo', amount: 1, unit: 'p' }],
    parameters: [],
    unverified: true,
  };

  it('round-trips an assembly and an unverified life cycle', () => {
    const lid = lib();
    expect(loadProductStage(svc.db, saveProductStage(svc.db, lid, assembly))).toEqual(assembly);
    const id = saveProductStage(svc.db, lid, lifeCycle);
    const loaded = loadProductStage(svc.db, id);
    expect(loaded).toEqual(lifeCycle);
    expect('status' in loaded).toBe(false);
  });

  it('finds the stages a re-import replaces by first product name', () => {
    const lid = lib();
    saveProductStage(svc.db, lid, assembly);
    saveProductStage(svc.db, lid, lifeCycle);
    expect(deleteMatchingStages(svc.db, lid, assembly)).toBe(1);
    expect(count('product_stages')).toBe(1);
  });

  it('saves project parameters, replacing the same name', () => {
    const lid = lib();
    saveParameters(svc.db, lid, [
      { kind: 'input', scope: 'project', name: 'P1', value: 1, hidden: false },
      { kind: 'calculated', scope: 'project', name: 'P2', expression: 'P1 * 2', comment: 'c' },
    ]);
    saveParameters(svc.db, lid, [
      { kind: 'input', scope: 'project', name: 'P1', value: 5, hidden: true },
    ]);
    expect(loadParameters(svc.db, lid)).toEqual([
      { kind: 'calculated', scope: 'project', name: 'P2', expression: 'P1 * 2', comment: 'c' },
      { kind: 'input', scope: 'project', name: 'P1', value: 5, hidden: true },
    ]);
    // Database parameters belong to no library.
    expect(() =>
      saveParameters(svc.db, lid, [
        { kind: 'input', scope: 'database', name: 'D1', value: 7, hidden: false },
      ]),
    ).toThrow(/can't be stored in a library/);
  });
});

const cf = (substance: string, value: number, unit = 'kg'): CharacterizationFactor => ({
  compartment: 'air',
  subCompartment: '(unspecified)',
  substance,
  value,
  unit,
});

const sampleMethod: Method = {
  name: 'Synthetic Method v1',
  comment: 'invented',
  category: 'Others',
  useDamage: true,
  useNormalization: true,
  useWeighting: true,
  useAddition: false,
  weightingUnit: 'Pt',
  impactCategories: [
    {
      name: 'Warming',
      unit: 'kg CO2 eq',
      factors: [
        { ...cf('Carbon blob', 1), cas: '000124-38-9' },
        { ...cf('Methane zeta', 28), compartment: 'air', subCompartment: 'high. pop.' },
      ],
    },
    { name: 'Acidity', unit: 'kg SO2 eq', factors: [cf('Sulfur blob', 1)] },
    { name: 'Empty', unit: 'u', factors: [] },
  ],
  damageCategories: [
    {
      name: 'Health',
      unit: 'DALY',
      factors: [
        { impactCategory: 'Warming', factor: 0.5, unitRatio: 'DALY / kg' },
        { impactCategory: 'Acidity', factor: 2 },
      ],
    },
  ],
  nwSets: [
    {
      name: 'Set A',
      level: 'damage',
      normalization: [{ category: 'Health', value: 1.5e-5 }],
      weighting: [{ category: 'Health', value: 400 }],
    },
    {
      name: 'Set B',
      level: 'impact',
      normalization: [
        { category: 'Warming', value: 2e-4 },
        { category: 'Acidity', value: 3e-3 },
      ],
      weighting: [],
    },
  ],
};

describe('methods', () => {
  it('round-trips a method with damage categories and two NW sets', () => {
    const lid = lib();
    saveMethod(svc.db, lid, sampleMethod);
    const id = getMethodId(svc.db, lid, sampleMethod.name)!;
    expect(loadMethod(svc.db, id)).toEqual(sampleMethod);
    expect(listMethods(svc.db)).toEqual([
      { id, libraryId: lid, library: 'Test lib', name: sampleMethod.name, category: 'Others' },
    ]);
  });

  it('replaces a method of the same name', () => {
    const lid = lib();
    saveMethod(svc.db, lid, sampleMethod);
    saveMethod(svc.db, lid, { ...sampleMethod, comment: 'v2' });
    expect(listMethods(svc.db)).toHaveLength(1);
    expect(loadMethod(svc.db, listMethods(svc.db)[0]!.id).comment).toBe('v2');
    expect(count('cfs')).toBe(3);
  });

  it('fills per-reference values from the unit table', () => {
    const lid = lib();
    const units = createUnitTable([
      {
        name: 'kg',
        factor: 1,
        referenceUnit: 'kg',
        quantity: 'Mass',
        metric: true,
        calculate: true,
        edit: true,
      },
      {
        name: 'g',
        factor: 0.001,
        referenceUnit: 'kg',
        quantity: 'Mass',
        metric: true,
        calculate: true,
        edit: true,
      },
    ] satisfies Unit[]);
    const m: Method = {
      ...sampleMethod,
      impactCategories: [
        {
          name: 'Cat',
          unit: 'u',
          factors: [cf('Per gram', 2, 'g'), cf('Per kg', 3, 'kg'), cf('Odd unit', 4, 'zz')],
        },
      ],
    };
    const missing = saveMethod(svc.db, lid, m, units);
    expect(missing).toBe(1);
    const rows = svc.db
      .prepare('SELECT substance, value, value_ref, unit_ref FROM cfs ORDER BY id')
      .all();
    expect(rows).toEqual([
      { substance: 'Per gram', value: 2, value_ref: 2000, unit_ref: 'kg' },
      { substance: 'Per kg', value: 3, value_ref: 3, unit_ref: 'kg' },
      { substance: 'Odd unit', value: 4, value_ref: null, unit_ref: null },
    ]);
    // Without a unit table every CF lacks a reference value.
    expect(saveMethod(svc.db, lid, m)).toBe(3);
  });

  it('saves 100k CFs quickly', () => {
    const lid = lib();
    const factors: CharacterizationFactor[] = [];
    for (let i = 0; i < 100_000; i++) factors.push(cf(`Substance ${i}`, i * 0.5, 'kg'));
    const big: Method = {
      ...sampleMethod,
      impactCategories: [{ name: 'Big', unit: 'u', factors }],
      damageCategories: [],
      nwSets: [],
    };
    const units = createUnitTable([
      {
        name: 'kg',
        factor: 1,
        referenceUnit: 'kg',
        quantity: 'Mass',
        metric: true,
        calculate: true,
        edit: true,
      },
    ]);
    const t0 = performance.now();
    const missing = saveMethod(svc.db, lid, big, units);
    const ms = performance.now() - t0;
    console.log(`100k CFs saved in ${ms.toFixed(0)} ms`);
    expect(missing).toBe(0);
    expect(count('cfs')).toBe(100_000);
    expect(ms).toBeLessThan(10_000);
  });
});

describe('calculation setups', () => {
  const base: CalculationSetup = {
    name: 'Setup one',
    comment: 'c',
    calculation: 'compare',
    method: { method: 'Synthetic Method v1', nwSet: 'Set A' },
    products: [
      { amount: 1, unit: 'kg', product: 'Zorbium ingot', project: 'Proj', comment: 'p' },
      { amount: 2.5, unit: 'p', product: 'Gizmo', project: 'Proj' },
    ],
    perSubCompartment: true,
    excludeInfrastructure: false,
    excludeLongTerm: true,
    chartOptions: { 'Show legend': 'Yes', Threshold: '1' },
  };

  it('round-trips with and without a method', () => {
    const lid = lib();
    expect(loadCalculationSetup(svc.db, saveCalculationSetup(svc.db, lid, base))).toEqual(base);
    const noMethod: CalculationSetup = {
      name: 'Setup two',
      calculation: 'analyze',
      products: [],
      perSubCompartment: false,
      excludeInfrastructure: true,
      excludeLongTerm: false,
      chartOptions: {},
    };
    const loaded = loadCalculationSetup(svc.db, saveCalculationSetup(svc.db, lid, noMethod));
    expect(loaded).toEqual(noMethod);
    expect('method' in loaded).toBe(false);
    const methodOnly = { ...noMethod, name: 'Setup three', method: { method: 'M' } };
    expect(loadCalculationSetup(svc.db, saveCalculationSetup(svc.db, lid, methodOnly))).toEqual(
      methodOnly,
    );
  });

  it('replaces a setup of the same name', () => {
    const lid = lib();
    saveCalculationSetup(svc.db, lid, base);
    saveCalculationSetup(svc.db, lid, { ...base, products: [] });
    expect(count('calculation_setups')).toBe(1);
    expect(count('setup_products')).toBe(0);
  });
});

describe('reference data and imports', () => {
  it('saves and loads units, quantities and substances', () => {
    const unit: Unit = {
      name: 'g',
      factor: 0.001,
      referenceUnit: 'kg',
      quantity: 'Mass',
      metric: true,
      calculate: false,
      edit: true,
    };
    expect(saveUnits(svc.db, [unit, { ...unit, name: 'kg', factor: 1 }])).toBe(2);
    saveUnits(svc.db, [{ ...unit, factor: 0.002 }]);
    const table = loadUnitTable(svc.db);
    expect(table.size).toBe(2);
    expect(table.get('g')).toEqual({ ...unit, factor: 0.002 });

    saveQuantities(svc.db, [
      { name: 'Mass', hasDimension: true },
      { name: 'Amount', hasDimension: false },
    ]);
    expect(loadQuantities(svc.db)).toEqual([
      { name: 'Mass', hasDimension: true },
      { name: 'Amount', hasDimension: false },
    ]);

    saveSubstances(svc.db, [
      { name: 'Carbon blob', compartment: 'air', unit: 'kg', cas: '1-2-3' },
      { name: 'Carbon blob', compartment: 'water', unit: 'kg' },
    ]);
    saveSubstances(svc.db, [{ name: 'Carbon blob', compartment: 'air', unit: 'g', comment: 'x' }]);
    expect(countSubstances(svc.db)).toBe(2);
  });

  it('saves waste types and replaces their treatments', () => {
    const t = { product: 'Glorp treatment', library: 'Test lib', category: 'Market' };
    saveWasteTypes(svc.db, [{ name: 'Glorp waste', treatments: [t, { ...t, product: 'Other' }] }]);
    saveWasteTypes(svc.db, [{ name: 'Glorp waste', treatments: [t] }]);
    expect(count('waste_types')).toBe(1);
    expect(count('waste_type_treatments')).toBe(1);
  });

  it('lists the waste types stored and in use, once each and without the special values', () => {
    const waste = (name: string) => ({ name, treatments: [] });
    saveWasteTypes(svc.db, [waste('Steel'), waste('Glass')]);
    const product = (wasteType: string) => ({
      name: `P ${wasteType}`,
      amount: 1,
      unit: 'kg',
      allocation: 100,
      wasteType,
      category: '',
    });
    const lib = upsertLibrary(svc.db, { name: 'Waste lib', kind: 'project' });
    saveProcess(svc.db, lib, {
      kind: 'unit',
      name: 'Typed',
      categoryType: 'Material',
      infrastructure: false,
      metadata: {},
      externalDocuments: [],
      literatureReferences: [],
      products: ['steel', 'Bamboo', 'not defined', ''].map(product),
      technosphere: [],
      elementary: [],
      wasteFractions: [],
      parameters: [],
    });
    expect(listWasteTypes(svc.db)).toEqual(['Bamboo', 'Glass', 'Steel']);
  });

  it('records an import with diagnostics', () => {
    const id = saveImport(svc.db, 'x.xlsx', {
      format: 'olca-jsonld',
      frontEnd: 'excel',
      kind: 'methods',
      project: 'P',
      counts: { method: 1 },
      truncated: true,
      incompleteItem: 'Last one',
      lastRow: 1048576,
      diagnosticCounts: { truncated: 1, 'bad-number': 300 },
      diagnostics: [
        { severity: 'warning', code: 'truncated', message: 'cut', row: 1048576, item: 'Last one' },
        { severity: 'error', code: 'bad-number', message: 'nan' },
      ],
    });
    expect(
      svc.db.prepare('SELECT file, truncated, counts_json FROM imports WHERE id = ?').get(id),
    ).toEqual({ file: 'x.xlsx', truncated: 1, counts_json: '{"method":1}' });
    expect(count('import_diagnostics')).toBe(2);
  });
});

describe('search', () => {
  it('finds processes by name prefix and by product name', () => {
    const lid = lib();
    const id = saveProcess(svc.db, lid, sampleProcess);
    saveProcess(svc.db, lid, { ...sampleProcess, name: 'Other thing', products: [] });
    expect(searchProcesses(svc.db, 'zorb smel').map((h) => h.id)).toEqual([id]);
    const byProduct = searchProcesses(svc.db, 'glorp');
    expect(byProduct.map((h) => h.id)).toContain(id);
    const hit = searchProcesses(svc.db, 'ingot')[0]!;
    expect(hit).toMatchObject({
      id,
      libraryId: lid,
      name: sampleProcess.name,
      products: ['Zorbium ingot', 'Slag glorp'],
    });
    expect(searchProcesses(svc.db, 'nonexistentword')).toEqual([]);
    expect(searchProcesses(svc.db, 'zorbium', 0)).toEqual([]);
  });

  it('finds substances ignoring diacritics, and by CAS and prefix', () => {
    saveSubstances(svc.db, [
      { name: 'Hexane, 2-méthyl', compartment: 'air', unit: 'kg', cas: '000107-83-5' },
      { name: 'Carbon blob', compartment: 'water', unit: 'kg' },
    ]);
    expect(searchSubstances(svc.db, 'methyl').map((h) => h.name)).toEqual(['Hexane, 2-méthyl']);
    expect(searchSubstances(svc.db, 'MÉTHYL hex')).toHaveLength(1);
    expect(searchSubstances(svc.db, '000107')[0]).toMatchObject({ cas: '000107-83-5' });
    expect(searchSubstances(svc.db, 'blob water').map((h) => h.name)).toEqual(['Carbon blob']);
  });

  it('keeps the substance index in step with updates', () => {
    saveSubstances(svc.db, [{ name: 'Alpha stuff', compartment: 'air', unit: 'kg' }]);
    svc.db.prepare("UPDATE substances SET name = 'Beta stuff'").run();
    expect(searchSubstances(svc.db, 'alpha')).toEqual([]);
    expect(searchSubstances(svc.db, 'beta')).toHaveLength(1);
    svc.db.prepare('DELETE FROM substances').run();
    expect(searchSubstances(svc.db, 'beta')).toEqual([]);
  });

  it('never throws on hostile query strings', () => {
    const lid = lib();
    saveProcess(svc.db, lid, sampleProcess);
    saveSubstances(svc.db, [{ name: 'CO2 blob', compartment: 'air', unit: 'kg' }]);
    for (const q of [
      'CO2"',
      'AND',
      'OR NOT',
      '"',
      '*',
      '(',
      'a:b',
      'name:zorbium',
      '^x',
      "'; DROP TABLE processes; --",
      '',
      '   ',
      'NEAR(a b)',
      '-',
    ]) {
      expect(() => searchProcesses(svc.db, q)).not.toThrow();
      expect(() => searchSubstances(svc.db, q)).not.toThrow();
    }
    expect(searchSubstances(svc.db, 'CO2"').map((h) => h.name)).toEqual(['CO2 blob']);
    expect(count('processes')).toBe(1);
  });
});

describe('waste outputs and stages as linkable names', () => {
  const plain = (name: string, product: string): Process => ({
    kind: 'unit',
    categoryType: 'Material',
    name,
    infrastructure: false,
    metadata: {},
    externalDocuments: [],
    literatureReferences: [],
    products: [
      { name: product, amount: 1, unit: 'kg', allocation: 100, wasteType: '', category: 'X' },
    ],
    technosphere: [],
    elementary: [],
    wasteFractions: [],
    parameters: [],
  });
  const waste = (name: string, kind: 'treatment' | 'scenario', output: string): Process => ({
    ...plain(name, ''),
    categoryType: kind === 'treatment' ? 'Waste treatment' : 'Waste scenario',
    products: [],
    wasteOutput: {
      kind,
      name: output,
      amount: 1,
      unit: 'kg',
      wasteType: 'All waste types',
      category: 'Seed\\Waste',
    },
  });
  const stage = (stageType: ProductStage['stageType'], name: string): ProductStage => ({
    stageType,
    products: [{ name, amount: 1, unit: 'p', category: 'Others' }],
    lines: [],
    parameters: [],
    unverified: stageType !== 'assembly',
  });
  const seed = () => {
    const lid = lib();
    saveProcess(svc.db, lid, waste('Landfill', 'treatment', 'Landfill of zorb, seed'));
    saveProcess(svc.db, lid, waste('Zorb scenario', 'scenario', 'Zorb bottle waste'));
    saveProcess(svc.db, lid, plain('Zorb bottle making', 'Zorb bottle'));
    saveProductStage(svc.db, lid, stage('assembly', 'Zorb bottle, 1 kg'));
    saveProductStage(svc.db, lid, stage('disposal scenario', 'Zorb bottle disposal'));
    return lid;
  };
  const found = (refs: ProductRef[]) => refs.map((r) => [r.kind, r.product]);

  it('suggests waste treatment and waste scenario outputs, marked by kind', () => {
    seed();
    expect(searchProducts(svc.db, 'landfill', 10)).toEqual([
      expect.objectContaining({
        product: 'Landfill of zorb, seed',
        unit: 'kg',
        source: 'process',
        kind: 'wasteTreatment',
        libraryKind: 'library',
      }),
    ]);
    expect(found(searchProducts(svc.db, 'zorb bottle', 10))).toEqual(
      expect.arrayContaining([
        ['product', 'Zorb bottle'],
        ['wasteScenario', 'Zorb bottle waste'],
        ['stage', 'Zorb bottle, 1 kg'],
        ['stage', 'Zorb bottle disposal'],
      ]),
    );
    const stageHit = searchProducts(svc.db, 'zorb bottle disposal', 10).find(
      (r) => r.kind === 'stage',
    );
    expect(stageHit?.stageType).toBe('disposal scenario');
  });

  it('filters by kind and stage type', () => {
    seed();
    const only = (filter: ProductFilter) => found(searchProducts(svc.db, 'zorb', 50, filter));
    expect(only({ kinds: ['wasteTreatment', 'wasteScenario'] })).toEqual(
      expect.arrayContaining([
        ['wasteTreatment', 'Landfill of zorb, seed'],
        ['wasteScenario', 'Zorb bottle waste'],
      ]),
    );
    expect(only({ kinds: ['wasteTreatment', 'wasteScenario'] })).toHaveLength(2);
    expect(only({ kinds: ['product', 'stage'] }).map((x) => x[0])).toEqual(
      expect.not.arrayContaining(['wasteTreatment', 'wasteScenario']),
    );
    expect(only({ kinds: ['wasteScenario', 'stage'], stageTypes: ['disposal scenario'] })).toEqual(
      expect.arrayContaining([
        ['wasteScenario', 'Zorb bottle waste'],
        ['stage', 'Zorb bottle disposal'],
      ]),
    );
    expect(
      only({ kinds: ['wasteScenario', 'stage'], stageTypes: ['disposal scenario'] }),
    ).toHaveLength(2);
    expect(only({ kinds: ['stage'], stageTypes: [] })).toEqual([]);
  });

  it('finds a waste treatment among many product processes', () => {
    const lid = seed();
    for (let i = 0; i < 150; i++) saveProcess(svc.db, lid, plain(`Zorb ${i}`, `Zorb part ${i}`));
    const hits = searchProducts(svc.db, 'zorb', 5, { kinds: ['wasteTreatment'] });
    expect(found(hits)).toEqual([['wasteTreatment', 'Landfill of zorb, seed']]);
  });

  it('migration 5 indexes the waste outputs stored before it', () => {
    const file = path.join(dir, 'v4.db');
    let old = DatabaseService.open(file, MIGRATIONS.slice(0, 4));
    const lid = upsertLibrary(old.db, { name: 'Old', kind: 'project' });
    const id = saveProcess(old.db, lid, waste('Landfill', 'treatment', 'Landfill of zorb, seed'));
    // What version 4 wrote for a process without products.
    old.db.prepare("UPDATE process_fts SET products = '' WHERE rowid = ?").run(id);
    expect(searchProducts(old.db, 'landfill zorb', 10)).toEqual([]);
    old.close();
    old = DatabaseService.open(file);
    try {
      expect(old.schemaVersion).toBeGreaterThanOrEqual(5);
      expect(found(searchProducts(old.db, 'landfill zorb', 10))).toEqual([
        ['wasteTreatment', 'Landfill of zorb, seed'],
      ]);
      expect(searchProcesses(old.db, 'seed').map((h) => h.id)).toEqual([id]);
    } finally {
      old.close();
    }
  });

  it('resolves names as the engine links them', () => {
    const lid = seed();
    saveProcess(svc.db, lid, plain('Élan', 'ÉLAN vital'));
    expect(
      resolveNames(svc.db, [
        'Zorb bottle',
        '  landfill OF zorb, seed ',
        'zorb bottle WASTE',
        'Zorb bottle, 1 kg',
        'Zorb bottle disposal',
        'élan VITAL',
        'Nothing here',
        '',
        '   ',
        'nothing HERE',
        'Nothing here',
      ]),
    ).toEqual(['Nothing here', 'nothing HERE', 'Nothing here']);
    expect(resolveNames(svc.db, [])).toEqual([]);
  });

  it('names only the materials: not a product stage or a waste output', () => {
    const lid = seed();
    saveProcess(svc.db, lid, plain('Zinc', 'Zinc'));
    const names = ['zinc', 'Zorb bottle', 'Zorb bottle, 1 kg', 'Landfill of zorb, seed'];
    const providers = providersByName(svc.db, names, { materials: true });
    expect(names.filter((n) => providers.get(n)!.length === 0)).toEqual(names.slice(2));
  });
});

describe('cascade delete', () => {
  it('deleting a library removes processes, stages, methods, setups, parameters and FTS rows', () => {
    const lid = lib();
    const keep = upsertLibrary(svc.db, { name: 'Keep', kind: 'project' });
    saveProcess(svc.db, lid, sampleProcess);
    saveProcess(svc.db, keep, sampleProcess);
    saveProductStage(svc.db, lid, {
      stageType: 'assembly',
      products: [{ name: 'S', amount: 1, unit: 'p', category: 'c' }],
      lines: [{ section: 'processes', name: 'L', amount: 1, unit: 'p' }],
      parameters: [{ kind: 'input', scope: 'process', name: 'SP', value: 1, hidden: false }],
      unverified: false,
    });
    saveMethod(svc.db, lid, sampleMethod);
    saveCalculationSetup(svc.db, lid, {
      name: 'S',
      calculation: 'analyze',
      products: [{ amount: 1, unit: 'p', product: 'x', project: 'p' }],
      perSubCompartment: false,
      excludeInfrastructure: false,
      excludeLongTerm: false,
      chartOptions: {},
    });
    saveParameters(svc.db, lid, [
      { kind: 'input', scope: 'project', name: 'FP', value: 1, hidden: false },
    ]);

    deleteLibrary(svc.db, lid);
    expect(getLibraryId(svc.db, 'Test lib')).toBeUndefined();
    expect(getLibraryId(svc.db, 'Keep')).toBe(keep);
    for (const t of ['process_products', 'exchanges', 'waste_fractions', 'process_waste_output']) {
      expect(count(t), t).toBeGreaterThan(0); // the kept library's copy
    }
    expect(count('processes')).toBe(1);
    for (const t of [
      'product_stages',
      'stage_products',
      'stage_lines',
      'methods',
      'impact_categories',
      'cfs',
      'damage_categories',
      'damage_factors',
      'nw_sets',
      'nw_values',
      'calculation_setups',
      'setup_products',
    ]) {
      expect(count(t), t).toBe(0);
    }
    expect(count('parameters')).toBe(sampleProcess.parameters.length);
    expect(searchProcesses(svc.db, 'zorbium')).toHaveLength(1);
    expect(count('process_fts')).toBe(1);
  });

  it('deleting a method removes its children', () => {
    const lid = lib();
    saveMethod(svc.db, lid, sampleMethod);
    const id = getMethodId(svc.db, lid, sampleMethod.name)!;
    svc.db.prepare('DELETE FROM methods WHERE id = ?').run(id);
    for (const t of [
      'impact_categories',
      'cfs',
      'damage_categories',
      'damage_factors',
      'nw_sets',
      'nw_values',
    ]) {
      expect(count(t), t).toBe(0);
    }
  });
});
