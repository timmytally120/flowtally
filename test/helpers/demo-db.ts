/**
 * A small synthetic database for UI tests (Vitest and Playwright): a project with three processes,
 * an aggregated background, a method with damage, normalisation and weighting, two setups and an
 * assembly. Made-up numbers only, no third-party data, so it runs in CI.
 */
import type { Method, Process, Unit } from '../../src/core/model';
import { DatabaseService } from '../../src/main/services/database';
import {
  saveCalculationSetup,
  saveMethod,
  saveParameters,
  saveProcess,
  saveProductStage,
  saveSubstances,
  saveUnits,
  upsertLibrary,
} from '../../src/main/services/repositories';

export const DEMO = {
  project: 'Demo project',
  background: 'Demo background',
  methods: 'Demo methods',
  method: 'Demo method',
  nwSet: 'Demo NW',
  analyzeSetup: 'Widget analysis',
  compareSetup: 'Widget vs Box',
  widget: 'Widget production',
  box: 'Packaging',
  stage: 'Widget kit',
} as const;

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

const product = (name: string, unitName: string, category: string) => ({
  name,
  amount: 1,
  unit: unitName,
  allocation: 100,
  wasteType: 'not defined',
  category,
});

const air = (substance: string, amount: number) => ({
  section: 'emissionsToAir' as const,
  substance,
  subCompartment: '(unspecified)',
  amount,
  unit: 'kg',
});

export const DEMO_METHOD: Method = {
  name: DEMO.method,
  useDamage: true,
  useNormalization: true,
  useWeighting: true,
  useAddition: true,
  weightingUnit: 'Pt',
  impactCategories: [
    {
      name: 'Climate change',
      unit: 'kg CO2 eq',
      factors: [
        {
          compartment: 'air',
          subCompartment: '(unspecified)',
          substance: 'Carbon dioxide',
          value: 1,
          unit: 'kg',
        },
        {
          compartment: 'air',
          subCompartment: '(unspecified)',
          substance: 'Methane',
          value: 28,
          unit: 'kg',
        },
      ],
    },
    {
      name: 'Acidification',
      unit: 'kg SO2 eq',
      factors: [
        {
          compartment: 'air',
          subCompartment: '(unspecified)',
          substance: 'Sulfur dioxide',
          value: 1,
          unit: 'kg',
        },
      ],
    },
    {
      name: 'Fossil depletion',
      unit: 'kg oil eq',
      factors: [
        {
          compartment: 'raw',
          subCompartment: '(unspecified)',
          substance: 'Oil, crude',
          value: 1,
          unit: 'kg',
        },
      ],
    },
  ],
  damageCategories: [
    {
      name: 'Human health',
      unit: 'DALY',
      factors: [{ impactCategory: 'Climate change', factor: 1e-6 }],
    },
    {
      name: 'Ecosystems',
      unit: 'species.yr',
      factors: [{ impactCategory: 'Acidification', factor: 2e-7 }],
    },
    {
      name: 'Resources',
      unit: 'USD2013',
      factors: [{ impactCategory: 'Fossil depletion', factor: 0.5 }],
    },
  ],
  nwSets: [
    {
      name: DEMO.nwSet,
      level: 'damage',
      normalization: [
        { category: 'Human health', value: 40 },
        { category: 'Ecosystems', value: 1000 },
        { category: 'Resources', value: 0.05 },
      ],
      weighting: [
        { category: 'Human health', value: 400 },
        { category: 'Ecosystems', value: 400 },
        { category: 'Resources', value: 200 },
      ],
    },
  ],
};

/** Creates (or extends) the demo database at `filePath`; returns the database ids tests need. */
export function buildDemoDatabase(filePath: string) {
  const svc = DatabaseService.open(filePath);
  try {
    const db = svc.db;
    saveUnits(db, [
      unit('kg', 1, 'kg', 'Mass'),
      unit('g', 0.001, 'kg', 'Mass'),
      unit('t', 1000, 'kg', 'Mass'),
      unit('MJ', 1, 'MJ', 'Energy'),
      unit('kWh', 3.6, 'MJ', 'Energy'),
      unit('p', 1, 'p', 'Amount'),
      unit('Pt', 1, 'Pt', 'Indicator'),
    ]);
    saveSubstances(db, [
      { name: 'Carbon dioxide', compartment: 'air', unit: 'kg', cas: '000124-38-9' },
      { name: 'Methane', compartment: 'air', unit: 'kg', cas: '000074-82-8' },
      { name: 'Sulfur dioxide', compartment: 'air', unit: 'kg', cas: '007446-09-5' },
      { name: 'Oil, crude', compartment: 'raw', unit: 'kg' },
    ]);
    const project = upsertLibrary(db, { name: DEMO.project, kind: 'project' });
    const background = upsertLibrary(db, { name: DEMO.background, kind: 'aggregated' });
    const methods = upsertLibrary(db, { name: DEMO.methods, kind: 'library' });

    const electricity = saveProcess(
      db,
      background,
      proc('Electricity, demo grid', {
        kind: 'system',
        categoryType: 'Energy',
        products: [product('Electricity, demo grid', 'kWh', 'Energy\\Electricity')],
        elementary: [air('Carbon dioxide', 0.5), air('Sulfur dioxide', 0.002)],
      }),
    );
    const steel = saveProcess(
      db,
      background,
      proc('Steel, demo', {
        kind: 'system',
        products: [product('Steel, demo', 'kg', 'Material\\Metals')],
        elementary: [
          air('Carbon dioxide', 2),
          air('Methane', 0.01),
          {
            section: 'resources',
            substance: 'Oil, crude',
            subCompartment: '(unspecified)',
            amount: 0.1,
            unit: 'kg',
          },
        ],
      }),
    );
    const box = saveProcess(
      db,
      project,
      proc(DEMO.box, {
        products: [product('Box', 'p', 'Demo\\Packaging')],
        technosphere: [
          { section: 'materialsFuels', name: 'Steel, demo', amount: 0.05, unit: 'kg' },
        ],
      }),
    );
    const widget = saveProcess(
      db,
      project,
      proc(DEMO.widget, {
        metadata: { Status: 'Draft', Comment: 'Synthetic test process' },
        products: [product('Widget', 'p', 'Demo\\Products')],
        technosphere: [
          { section: 'materialsFuels', name: 'Steel, demo', amount: 'steel_mass', unit: 'kg' },
          { section: 'materialsFuels', name: 'Box', amount: 1, unit: 'p' },
          { section: 'electricityHeat', name: 'Electricity, demo grid', amount: 2, unit: 'kWh' },
        ],
        elementary: [air('Carbon dioxide', 0.1)],
      }),
    );
    saveParameters(db, project, [
      { kind: 'input', scope: 'project', name: 'steel_mass', value: 0.4, hidden: false },
    ]);
    const stage = saveProductStage(db, project, {
      stageType: 'assembly',
      products: [{ name: DEMO.stage, amount: 1, unit: 'p', category: 'Demo' }],
      lines: [
        { section: 'materialsAssemblies', name: 'Widget', amount: 2, unit: 'p' },
        { section: 'processes', name: 'Electricity, demo grid', amount: 0.5, unit: 'kWh' },
      ],
      parameters: [],
      unverified: false,
    });
    const method = saveMethod(db, methods, DEMO_METHOD);
    const common = {
      method: { method: DEMO.method, nwSet: DEMO.nwSet },
      perSubCompartment: false,
      excludeInfrastructure: false,
      excludeLongTerm: false,
      chartOptions: {},
    };
    const analyze = saveCalculationSetup(db, project, {
      name: DEMO.analyzeSetup,
      calculation: 'analyze',
      products: [{ amount: 1, unit: 'p', product: 'Widget', project: DEMO.project }],
      ...common,
    });
    const compare = saveCalculationSetup(db, project, {
      name: DEMO.compareSetup,
      calculation: 'compare',
      products: [
        { amount: 1, unit: 'p', product: 'Widget', project: DEMO.project },
        { amount: 1, unit: 'p', product: 'Box', project: DEMO.project },
      ],
      ...common,
    });
    return {
      libraries: { project, background, methods },
      processes: { electricity, steel, box, widget },
      stage,
      method,
      setups: { analyze, compare },
    };
  } finally {
    svc.close();
  }
}
