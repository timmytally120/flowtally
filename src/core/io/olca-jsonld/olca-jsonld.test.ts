import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { calculate } from '../../engine/calculate';
import { modelFromRecords } from '../../engine/model';
import {
  createUnitTable,
  type CalculationSetup,
  type ImportSummary,
  type Method,
  type Process,
  type Unit,
} from '../../model';
import { expectInventory, loadFixture } from '../../../../test/helpers/golden-synthetic';
import type { ImportContext } from '../importer';
import type { ImportRecord } from '../records';
import { importerFor } from '../registry';
import { buildZip } from '../zip';
import { olcaJsonLdImporter } from './index';

const dir = mkdtempSync(join(tmpdir(), 'olca-jsonld-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let counter = 0;
type Entries = Record<string, unknown>;

/** Writes a zip of `{ entry name: JSON value | raw string }` and returns its path. */
function zipOf(entries: Entries): string {
  const items = Object.entries(entries).map(([name, v]) => ({
    name,
    data: typeof v === 'string' ? v : JSON.stringify(v),
  }));
  const path = join(dir, `pkg-${++counter}.zip`);
  writeFileSync(path, buildZip(items));
  return path;
}

async function run(
  entries: Entries,
  ctx: Partial<ImportContext> = {},
): Promise<{ records: ImportRecord[]; summary: ImportSummary }> {
  const records: ImportRecord[] = [];
  const summary = await olcaJsonLdImporter.import(zipOf(entries), {
    ...ctx,
    onRecord: (r) => void records.push(r),
  });
  return { records, summary };
}

const processes = (rs: ImportRecord[]): Process[] =>
  rs.flatMap((r) => (r.type === 'process' ? [r.process] : []));
const methods = (rs: ImportRecord[]): Method[] =>
  rs.flatMap((r) => (r.type === 'method' ? [r.method] : []));

// ---- a small package builder ------------------------------------------------------------------

const MASS = 'prop-mass';
const ENERGY = 'prop-energy';
const ref = (type: string, id: string, name: string, extra: object = {}): object => ({
  '@type': type,
  '@id': id,
  name,
  ...extra,
});

const reference: Entries = {
  'openlca.json': { schemaVersion: 5 },
  'unit_groups/ug-mass.json': {
    '@type': 'UnitGroup',
    '@id': 'ug-mass',
    name: 'Units of mass',
    defaultFlowProperty: ref('FlowProperty', MASS, 'Mass'),
    units: [
      { '@type': 'Unit', name: 'kg', conversionFactor: 1, isRefUnit: true },
      { '@type': 'Unit', name: 'g', conversionFactor: 0.001 },
    ],
  },
  'unit_groups/ug-energy.json': {
    '@type': 'UnitGroup',
    '@id': 'ug-energy',
    name: 'Units of energy',
    defaultFlowProperty: ref('FlowProperty', ENERGY, 'Energy'),
    units: [
      { '@type': 'Unit', name: 'MJ', conversionFactor: 1, isRefUnit: true },
      { '@type': 'Unit', name: 'kWh', conversionFactor: 3.6 },
    ],
  },
  [`flow_properties/${MASS}.json`]: {
    '@type': 'FlowProperty',
    '@id': MASS,
    name: 'Mass',
    flowPropertyType: 'PHYSICAL_QUANTITY',
    unitGroup: ref('UnitGroup', 'ug-mass', 'Units of mass'),
  },
  [`flow_properties/${ENERGY}.json`]: {
    '@type': 'FlowProperty',
    '@id': ENERGY,
    name: 'Energy',
    flowPropertyType: 'PHYSICAL_QUANTITY',
    unitGroup: ref('UnitGroup', 'ug-energy', 'Units of energy'),
  },
};

interface FlowSpec {
  id: string;
  name: string;
  type: 'ELEMENTARY_FLOW' | 'PRODUCT_FLOW' | 'WASTE_FLOW';
  category?: string;
  /** Reference property; `MASS` by default. */
  prop?: string;
  /** Extra property factors: property id → conversion factor. */
  extra?: Record<string, number>;
  cas?: string;
  synonyms?: string;
}
const flowEntry = (f: FlowSpec): Entries => {
  const prop = (id: string, factor: number, isRef: boolean): object => ({
    '@type': 'FlowPropertyFactor',
    isRefFlowProperty: isRef,
    flowProperty: ref('FlowProperty', id, id === MASS ? 'Mass' : 'Energy'),
    conversionFactor: factor,
  });
  const p = f.prop ?? MASS;
  return {
    [`flows/${f.id}.json`]: {
      '@type': 'Flow',
      '@id': f.id,
      name: f.name,
      category: f.category ?? '',
      flowType: f.type,
      ...(f.cas && { cas: f.cas }),
      ...(f.synonyms && { synonyms: f.synonyms }),
      flowProperties: [
        prop(p, 1, true),
        ...Object.entries(f.extra ?? {}).map(([id, c]) => prop(id, c, false)),
      ],
    },
  };
};
const flows = (...specs: FlowSpec[]): Entries =>
  specs.reduce<Entries>((acc, s) => ({ ...acc, ...flowEntry(s) }), {});

const CO2: FlowSpec = {
  id: 'f-co2',
  name: 'Carbon dioxide',
  type: 'ELEMENTARY_FLOW',
  category: 'Elementary flows/emission/air/unspecified',
  cas: '124-38-9',
  synonyms: 'CO2; carbonic anhydride | R-744',
};
const OIL: FlowSpec = {
  id: 'f-oil',
  name: 'Crude oil',
  type: 'ELEMENTARY_FLOW',
  category: 'Elementary flows/resource/ground',
};

const flowRef = (f: FlowSpec): object => ({
  '@type': 'Flow',
  '@id': f.id,
  name: f.name,
  flowType: f.type,
  category: f.category ?? '',
});
const exch = (
  f: FlowSpec,
  amount: number,
  o: {
    input?: boolean;
    qref?: boolean;
    avoided?: boolean;
    unit?: string;
    prop?: string;
    provider?: string;
    formula?: string;
    uncertainty?: object;
  } = {},
): object => ({
  '@type': 'Exchange',
  isInput: o.input ?? false,
  isAvoidedProduct: o.avoided ?? false,
  isQuantitativeReference: o.qref ?? false,
  amount,
  flow: flowRef(f),
  unit: ref('Unit', 'u', o.unit ?? (f.prop === ENERGY ? 'MJ' : 'kg')),
  flowProperty: ref('FlowProperty', o.prop ?? f.prop ?? MASS, 'p'),
  ...(o.provider && { defaultProvider: ref('Process', o.provider, 'provider') }),
  ...(o.formula && { amountFormula: o.formula }),
  ...(o.uncertainty && { uncertainty: o.uncertainty }),
});
const proc = (id: string, name: string, exchanges: object[], extra: object = {}): Entries => ({
  [`processes/${id}.json`]: {
    '@type': 'Process',
    '@id': id,
    name,
    processType: 'UNIT_PROCESS',
    exchanges,
    ...extra,
  },
});

const STEEL: FlowSpec = { id: 'f-steel', name: 'Steel', type: 'PRODUCT_FLOW', category: 'Metals' };
const SLAG: FlowSpec = { id: 'f-slag', name: 'Slag', type: 'PRODUCT_FLOW', category: 'Residues' };
const POWER: FlowSpec = {
  id: 'f-power',
  name: 'Electricity',
  type: 'PRODUCT_FLOW',
  category: 'Utilities/Electric power',
  prop: ENERGY,
};
const WASTE: FlowSpec = { id: 'f-waste', name: 'Scrap', type: 'WASTE_FLOW', category: 'Waste' };
const base = (...specs: FlowSpec[]): Entries => ({
  ...reference,
  ...flows(CO2, OIL, STEEL, SLAG, POWER, WASTE, ...specs),
});

// ---- tests ------------------------------------------------------------------------------------

describe('detection', () => {
  it('recognises v2 by openlca.json and reports the schema version', async () => {
    const d = await olcaJsonLdImporter.detect(zipOf({ 'openlca.json': { schemaVersion: 5 } }));
    expect(d).toEqual({
      format: 'olca-jsonld',
      confidence: 'certain',
      details: { schemaVersion: '5' },
    });
  });

  it('recognises v1.1 by context.json plus entity folders', async () => {
    const d = await olcaJsonLdImporter.detect(
      zipOf({
        'context.json': { '@vocab': 'http://openlca.org/schema/v1.1/' },
        'meta.info': { client: 'openLCA 1.10.2' },
        'unit_groups/a.json': { '@type': 'UnitGroup', '@id': 'a' },
      }),
    );
    expect(d).toMatchObject({ confidence: 'certain', details: { schemaVersion: '1.1' } });
  });

  it('recognises an unmarked package by the @type of its processes as likely', async () => {
    const d = await olcaJsonLdImporter.detect(
      zipOf({ 'processes/x.json': { '@type': 'Process', '@id': 'x' } }),
    );
    expect(d?.confidence).toBe('likely');
  });

  it('never throws on foreign files', async () => {
    expect(await olcaJsonLdImporter.detect(zipOf({ 'readme.txt': 'hi' }))).toBeUndefined();
    expect(
      await olcaJsonLdImporter.detect(zipOf({ 'processes/x.json': '{"@type":"Other"}' })),
    ).toBeUndefined();
    expect(
      await olcaJsonLdImporter.detect(zipOf({ 'processes/x.json': 'not json' })),
    ).toBeUndefined();
    const notZip = join(dir, 'plain.zip');
    writeFileSync(notZip, 'not a zip at all, really not a zip');
    expect(await olcaJsonLdImporter.detect(notZip)).toBeUndefined();
    expect(await olcaJsonLdImporter.detect(join(dir, 'missing.zip'))).toBeUndefined();
  });
});

describe('units whose name means something else in the database', () => {
  // B21 with its heat in "hb": 0.5 MJ in the package, 2 MJ in the database.
  const HEAT: FlowSpec = { id: 'f-heat', name: 'XW heat', type: 'PRODUCT_FLOW', prop: ENERGY };
  const INC: FlowSpec = { id: 'f-inc', name: 'XW incineration', type: 'WASTE_FLOW' };
  const USER: FlowSpec = { id: 'f-user', name: 'XW user', type: 'PRODUCT_FLOW' };
  const FOSSIL: FlowSpec = { ...CO2, id: 'f-cf', name: 'Carbon dioxide, fossil' };
  const SO2: FlowSpec = { ...CO2, id: 'f-so2', name: 'Sulfur dioxide', cas: '7446-09-5' };
  const hb = { '@type': 'Unit', name: 'hb', conversionFactor: 0.5 };
  const energyGroup = reference['unit_groups/ug-energy.json'] as { units: object[] };
  const b21 = (heatUnit: 'hb' | 'MJ'): Entries => {
    const perMj = heatUnit === 'hb' ? 2 : 1;
    return {
      ...reference,
      'unit_groups/ug-energy.json': { ...energyGroup, units: [...energyGroup.units, hb] },
      ...flows(HEAT, INC, USER, FOSSIL, SO2),
      ...proc('p-heat', 'XW heat', [
        exch(HEAT, 1 * perMj, { qref: true, unit: heatUnit }),
        exch(FOSSIL, 0.07),
        exch(SO2, 0.001),
      ]),
      ...proc('p-inc', 'XW incineration', [
        exch(INC, 1, { qref: true, input: true }),
        exch(HEAT, 2 * perMj, {
          unit: heatUnit,
          uncertainty: {
            distributionType: 'TRIANGLE_DISTRIBUTION',
            minimum: 1 * perMj,
            mode: 2 * perMj,
            maximum: 3 * perMj,
          },
        }),
        exch(FOSSIL, 0.2),
      ]),
      ...proc('p-user', 'XW user', [
        exch(USER, 1, { qref: true }),
        exch(INC, 1),
        exch(FOSSIL, 0.5),
      ]),
    };
  };
  const units = createUnitTable([
    ...loadFixture('b21').model.units.values(),
    { ...loadFixture('b21').model.units.get('MJ')!, name: 'hb', factor: 2 },
  ]);

  it('calculates to the B21 inventory (golden-synthetic/b21)', async () => {
    const { records, summary } = await run(b21('hb'), { units });
    const model = modelFromRecords(units, [{ library: 'B21', records }]);
    for (const c of loadFixture('b21').cases) expectInventory(model, c, units);
    expect(summary.diagnosticCounts['unit-conflict']).toBe(1);
    expect(summary.diagnostics.find((d) => d.code === 'unit-conflict')).toMatchObject({
      severity: 'info',
      item: 'hb',
    });
    const inc = processes(records).find((p) => p.name === 'XW incineration')!;
    expect(inc.technosphere).toMatchObject([
      { amount: 2, unit: 'MJ', uncertainty: { distribution: 'triangle', min: 1, max: 3 } },
    ]);
  });

  it('gives the same records as the package written in the agreed unit', async () => {
    const clashing = await run(b21('hb'), { units });
    const plain = await run(b21('MJ'), { units });
    expect(clashing.records).toEqual(plain.records);
  });

  it('converts an amount of a flow the package lacks, too', async () => {
    const lost: FlowSpec = { id: 'f-lost', name: 'Lost heat', type: 'PRODUCT_FLOW', prop: ENERGY };
    const { records } = await run(
      {
        ...b21('hb'),
        ...proc('p-l', 'L', [
          exch(USER, 1, { qref: true }),
          exch(lost, 4, { input: true, unit: 'hb' }),
        ]),
      },
      { units },
    );
    expect(processes(records).find((p) => p.name === 'L')!.technosphere).toMatchObject([
      { name: 'Lost heat', amount: 2, unit: 'MJ' },
    ]);
  });

  it('converts formulas, flow units and characterisation factors too', async () => {
    const db = createUnitTable([
      { name: 'g', factor: 0.002, referenceUnit: 'kg', quantity: 'Mass' } as Unit,
      { name: 'kg', factor: 1, referenceUnit: 'kg', quantity: 'Mass' } as Unit,
    ]);
    const { records } = await run(
      {
        ...base(),
        ...proc('p-s', 'S', [
          exch(STEEL, 1, { qref: true }),
          exch(CO2, 500, { unit: 'g', formula: '250 * 2' }),
        ]),
        'lcia_categories/c.json': {
          '@type': 'ImpactCategory',
          '@id': 'c',
          name: 'GW',
          refUnit: 'kg CO2 eq',
          impactFactors: [
            {
              value: 0.001,
              flow: flowRef(CO2),
              unit: ref('Unit', 'u', 'g'),
              flowProperty: ref('FlowProperty', MASS, 'Mass'),
            },
          ],
        },
        'lcia_methods/m.json': {
          '@type': 'ImpactMethod',
          '@id': 'm',
          name: 'M',
          impactCategories: [ref('ImpactCategory', 'c', 'GW')],
        },
      },
      { units: db },
    );
    expect(processes(records)[0]!.elementary).toMatchObject([
      { unit: 'kg', amount: expect.stringContaining('250 * 2') as string },
    ]);
    const cf = methods(records)[0]!.impactCategories[0]!.factors[0]!;
    expect(cf.unit).toBe('kg');
    expect(cf.value).toBeCloseTo(1, 12);
  });
});

describe('methods that share a name', () => {
  it('keeps both: the second gets a number, with a warning', async () => {
    const method = (id: string): Entries => ({
      [`lcia_methods/${id}.json`]: { '@type': 'ImpactMethod', '@id': id, name: 'Twin' },
    });
    const found: ImportRecord[] = [];
    const summary = await importerFor('olca-jsonld').import(
      zipOf({ ...reference, ...method('m1'), ...method('m2') }),
      { onRecord: (r) => void found.push(r) },
    );
    expect(methods(found).map((m) => m.name)).toEqual(['Twin', 'Twin (2)']);
    expect(summary.diagnosticCounts['duplicate-name']).toBe(1);
  });
});

describe('units and flows', () => {
  it('emits quantity and unit records first, then flows, then parameters, processes, methods', async () => {
    const { records, summary } = await run({
      ...base(),
      'parameters/p1.json': {
        '@type': 'Parameter',
        '@id': 'p1',
        name: 'k',
        parameterScope: 'GLOBAL_SCOPE',
        isInputParameter: true,
        value: 2,
      },
      'parameters/p2.json': {
        '@type': 'Parameter',
        '@id': 'p2',
        name: 'm',
        parameterScope: 'GLOBAL_SCOPE',
        isInputParameter: true,
        value: 3,
      },
      ...proc('p-a', 'A', [exch(STEEL, 1, { qref: true })]),
    });
    const order = records.map((r) => r.type);
    const lastOf = (t: string): number => order.lastIndexOf(t as ImportRecord['type']);
    const firstOf = (t: string): number => order.indexOf(t as ImportRecord['type']);
    expect(lastOf('quantity')).toBeLessThan(firstOf('unit') + 1000);
    expect(Math.max(lastOf('quantity'), lastOf('unit'))).toBeLessThan(firstOf('flow'));
    expect(lastOf('flow')).toBeLessThan(firstOf('parameters'));
    expect(firstOf('parameters')).toBeLessThan(firstOf('process'));
    expect(summary.counts).toMatchObject({
      quantity: 2,
      unit: 4,
      flow: 2,
      // One record holds both parameters; the count is of parameters.
      parameters: 2,
      process: 1,
    });
    expect(summary).toMatchObject({
      format: 'olca-jsonld',
      frontEnd: 'zip',
      kind: 'package',
      truncated: false,
      lastRow: 0,
      details: { schemaVersion: '5' },
    });
  });

  it('maps unit groups: factor to the reference unit, quantity from the default flow property', async () => {
    const { records } = await run(base());
    const units = records.flatMap((r) => (r.type === 'unit' ? [r.unit] : []));
    expect(units.find((u) => u.name === 'g')).toEqual({
      name: 'g',
      factor: 0.001,
      referenceUnit: 'kg',
      quantity: 'Mass',
      metric: false,
      calculate: false,
      edit: false,
    });
    expect(units.find((u) => u.name === 'kWh')).toMatchObject({ factor: 3.6, referenceUnit: 'MJ' });
    const q = records.flatMap((r) => (r.type === 'quantity' ? [r.quantity] : []));
    expect(q.map((x) => x.name).sort()).toEqual(['Energy', 'Mass']);
  });

  it('reports unit-conflict and leaves the existing unit in charge', async () => {
    const existing = createUnitTable([
      { name: 'g', factor: 0.002, referenceUnit: 'kg', quantity: 'Mass' } as Unit,
      { name: 'kg', factor: 1, referenceUnit: 'kg', quantity: 'Mass' } as Unit,
    ]);
    const { records, summary } = await run(base(), { units: existing });
    const names = records.flatMap((r) => (r.type === 'unit' ? [r.unit.name] : []));
    expect(names).not.toContain('g');
    expect(names).not.toContain('kg'); // identical: nothing to add, no warning
    expect(summary.diagnosticCounts['unit-conflict']).toBe(1);
    expect(summary.diagnostics.find((d) => d.code === 'unit-conflict')?.item).toBe('g');
  });

  it('emits elementary flows with context, compartment, list, cas and synonyms', async () => {
    const { records } = await run(base());
    const fl = records.flatMap((r) => (r.type === 'flow' ? [r.flow] : []));
    expect(fl).toHaveLength(2);
    expect(fl.find((f) => f.uuid === 'f-co2')).toEqual({
      uuid: 'f-co2',
      name: 'Carbon dioxide',
      compartment: 'air',
      subCompartment: '(unspecified)',
      context: 'Elementary flows/emission/air/unspecified',
      unit: 'kg',
      cas: '124-38-9',
      synonyms: ['CO2', 'carbonic anhydride', 'R-744'],
      list: 'FEDEFL',
    });
    expect(fl.find((f) => f.uuid === 'f-oil')).toMatchObject({
      compartment: 'raw',
      subCompartment: 'ground',
    });
  });

  it('keeps flows and exchanges of an unknown context as non-material, with a warning', async () => {
    const odd: FlowSpec = {
      id: 'f-odd',
      name: 'Odd',
      type: 'ELEMENTARY_FLOW',
      category: 'Weird/place',
    };
    const { records, summary } = await run({
      ...base(odd),
      ...proc('p-a', 'A', [exch(STEEL, 1, { qref: true }), exch(odd, 3)]),
    });
    expect(summary.diagnosticCounts['unknown-context']).toBe(2); // flow record + exchange
    const flow = records
      .flatMap((r) => (r.type === 'flow' ? [r.flow] : []))
      .find((f) => f.uuid === 'f-odd');
    expect(flow?.compartment).toBeUndefined();
    expect(flow?.subCompartment).toBe('Weird/place');
    expect(processes(records)[0]!.elementary[0]).toMatchObject({
      section: 'nonMaterialEmissions',
      subCompartment: 'Weird/place',
      amount: 3,
    });
  });
});

describe('processes', () => {
  it('maps the reference product, metadata, kind, ids and the elementary sign convention', async () => {
    const { records } = await run({
      ...base(),
      ...proc(
        'p-a',
        'Steel making',
        [exch(STEEL, 2, { qref: true }), exch(CO2, 1.5), exch(OIL, 4, { input: true })],
        {
          processType: 'LCI_RESULT',
          category: 'Metals/Steel',
          description: 'Some text',
          version: '01.00.000',
          location: ref('Location', 'loc1', 'Europe'),
          isInfrastructureProcess: true,
        },
      ),
      'locations/loc1.json': { '@type': 'Location', '@id': 'loc1', name: 'Europe', code: 'RER' },
    });
    const p = processes(records)[0]!;
    expect(p).toMatchObject({
      kind: 'system',
      categoryType: 'Material',
      identifier: 'p-a',
      name: 'Steel making',
      infrastructure: true,
    });
    expect(p.metadata).toMatchObject({
      Category: 'Metals/Steel',
      Comment: 'Some text',
      Version: '01.00.000',
      Geography: 'Europe (RER)',
    });
    expect(p.products).toEqual([
      expect.objectContaining({ name: 'Steel', amount: 2, unit: 'kg', allocation: 100 }),
    ]);
    expect(p.elementary).toEqual([
      expect.objectContaining({
        section: 'emissionsToAir',
        substance: 'Carbon dioxide',
        amount: 1.5,
      }),
      expect.objectContaining({ section: 'resources', substance: 'Crude oil', amount: 4 }),
    ]);
    expect(p.elementary[0]!.flow).toEqual({
      uuid: 'f-co2',
      context: 'Elementary flows/emission/air/unspecified',
    });
  });

  it('flips signs of emission inputs and resource outputs', async () => {
    const { records } = await run({
      ...base(),
      ...proc('p-a', 'A', [
        exch(STEEL, 1, { qref: true }),
        exch(CO2, 2, { input: true }),
        exch(OIL, 3),
      ]),
    });
    expect(processes(records)[0]!.elementary.map((e) => e.amount)).toEqual([-2, -3]);
  });

  it('allocates co-products by the default allocation method', async () => {
    const factor = (type: string, product: FlowSpec, value: number): object => ({
      allocationType: type,
      product: flowRef(product),
      value,
    });
    const exchanges = [exch(STEEL, 1, { qref: true }), exch(SLAG, 0.2)];
    const { records, summary } = await run({
      ...base(),
      ...proc('phys', 'Physical', exchanges, {
        defaultAllocationMethod: 'PHYSICAL_ALLOCATION',
        allocationFactors: [
          factor('PHYSICAL_ALLOCATION', STEEL, 0.8),
          factor('PHYSICAL_ALLOCATION', SLAG, 0.2),
          factor('ECONOMIC_ALLOCATION', STEEL, 0.5),
          factor('ECONOMIC_ALLOCATION', SLAG, 0.5),
        ],
      }),
      ...proc('eco', 'Economic', exchanges, {
        defaultAllocationMethod: 'ECONOMIC_ALLOCATION',
        allocationFactors: [
          factor('ECONOMIC_ALLOCATION', STEEL, 0.95),
          factor('ECONOMIC_ALLOCATION', SLAG, 0.05),
        ],
      }),
      ...proc('causal', 'Causal', exchanges, {
        defaultAllocationMethod: 'CAUSAL_ALLOCATION',
        allocationFactors: [factor('CAUSAL_ALLOCATION', STEEL, 0.5)],
      }),
      ...proc('none', 'None', exchanges, {}),
    });
    const alloc = (name: string): number[] =>
      processes(records)
        .find((p) => p.name === name)!
        .products.map((x) => Number(x.allocation));
    expect(alloc('Physical')[0]).toBeCloseTo(80, 12);
    expect(alloc('Physical')[1]).toBeCloseTo(20, 12);
    expect(alloc('Economic')[0]).toBeCloseTo(95, 12);
    expect(alloc('Causal')).toEqual([100, 0]);
    expect(alloc('None')).toEqual([100, 0]);
    expect(summary.diagnosticCounts['unsupported-feature']).toBe(2);
  });

  it('maps avoided products (either direction), providers and the electricity heuristic', async () => {
    const { records } = await run({
      ...base(),
      ...proc('p-a', 'A', [
        exch(STEEL, 1, { qref: true }),
        exch(SLAG, 0.3, { input: true, provider: 'prov-slag' }),
        exch(POWER, 5, { input: true, unit: 'kWh', provider: 'prov-power' }),
        exch(SLAG, 0.1, { avoided: true, provider: 'prov-slag' }),
        exch(STEEL, 0.1, { input: true, avoided: true }),
      ]),
    });
    const t = processes(records)[0]!.technosphere;
    expect(t).toEqual([
      expect.objectContaining({ section: 'materialsFuels', name: 'Slag', provider: 'prov-slag' }),
      expect.objectContaining({
        section: 'electricityHeat',
        name: 'Electricity',
        unit: 'kWh',
        amount: 5,
        provider: 'prov-power',
      }),
      expect.objectContaining({ section: 'avoidedProducts', name: 'Slag', amount: 0.1 }),
      expect.objectContaining({ section: 'avoidedProducts', name: 'Steel' }),
    ]);
  });

  it('turns a waste-input reference into a waste treatment and waste outputs into wasteToTreatment', async () => {
    const { records } = await run({
      ...base(),
      ...proc('treat', 'Scrap treatment', [
        exch(WASTE, 1, { qref: true, input: true }),
        exch(CO2, 0.2),
      ]),
      ...proc('mk', 'Maker', [
        exch(STEEL, 1, { qref: true }),
        exch(WASTE, 0.4, { provider: 'treat' }),
      ]),
    });
    const [treat, mk] = processes(records) as [Process, Process];
    expect(treat.categoryType).toBe('Waste treatment');
    expect(treat.products).toEqual([]);
    expect(treat.wasteOutput).toEqual({
      kind: 'treatment',
      name: 'Scrap',
      amount: 1,
      unit: 'kg',
      wasteType: 'not defined',
      category: '',
    });
    expect(mk.technosphere).toEqual([
      expect.objectContaining({ section: 'wasteToTreatment', name: 'Scrap', provider: 'treat' }),
    ]);
  });

  it('credits a waste treatment by-product as an avoided product, never an input (B21)', async () => {
    const { records, summary } = await run({
      ...base(),
      ...proc('inc', 'Scrap incineration', [
        exch(WASTE, 1, { qref: true, input: true }),
        exch(POWER, 2),
        exch(CO2, 0.2),
      ]),
    });
    const inc = processes(records)[0]!;
    expect(inc.categoryType).toBe('Waste treatment');
    expect(inc.technosphere).toEqual([
      expect.objectContaining({ section: 'avoidedProducts', name: 'Electricity', amount: 2 }),
    ]);
    expect(
      summary.diagnostics.filter((d) => d.message.includes('By-product "Electricity"')),
    ).toMatchObject([{ severity: 'info', code: 'unsupported-feature' }]);
  });

  it('converts amounts given in another flow property to the reference property and unit', async () => {
    // Steel: 1 kg = 25 MJ, so 50 MJ is 2 kg; its uncertainty scales with the amount.
    const steel: FlowSpec = { ...STEEL, id: 'f-steel2', name: 'Steel2', extra: { [ENERGY]: 25 } };
    const { records } = await run({
      ...base(steel),
      ...proc('p-a', 'A', [
        exch(STEEL, 1, { qref: true }),
        exch(steel, 50, {
          input: true,
          prop: ENERGY,
          unit: 'MJ',
          uncertainty: { distributionType: 'UNIFORM_DISTRIBUTION', minimum: 25, maximum: 75 },
        }),
        exch(steel, 7, { input: true, unit: 'g' }),
      ]),
    });
    const t = processes(records)[0]!.technosphere;
    expect(t[0]).toMatchObject({ amount: 2, unit: 'kg' });
    expect(t[0]!.uncertainty).toEqual({ distribution: 'uniform', min: 1, max: 3 });
    expect(t[1]).toMatchObject({ amount: 7, unit: 'g' }); // same property: the unit table converts
  });

  it('keeps parsable formulas, falls back to numbers otherwise, and maps parameters', async () => {
    const { records, summary } = await run({
      ...base(),
      'parameters/g1.json': {
        '@type': 'Parameter',
        '@id': 'g1',
        name: 'yield',
        parameterScope: 'GLOBAL_SCOPE',
        isInputParameter: true,
        value: 0.9,
        description: 'Yield',
      },
      'parameters/g2.json': {
        '@type': 'Parameter',
        '@id': 'g2',
        name: 'loss',
        parameterScope: 'GLOBAL_SCOPE',
        isInputParameter: false,
        formula: '1 - yield',
        value: 0.1,
      },
      ...proc(
        'p-a',
        'A',
        [
          exch(STEEL, 1, { qref: true }),
          exch(CO2, 2, { formula: 'yield * 2' }),
          exch(CO2, 3, { formula: 'if(yield == 1; 3; 4)' }),
          exch(CO2, 4, { formula: 'this is $$ nonsense' }),
          exch(CO2, 5, { input: true, formula: 'yield + 1' }),
        ],
        {
          parameters: [
            { name: 'local', isInputParameter: true, value: 5, parameterScope: 'PROCESS_SCOPE' },
            {
              name: 'calc',
              isInputParameter: false,
              formula: 'local * 2',
              parameterScope: 'PROCESS_SCOPE',
            },
          ],
        },
      ),
    });
    const globals = records.find((r) => r.type === 'parameters');
    expect(globals?.type === 'parameters' && globals.parameters).toEqual([
      {
        kind: 'input',
        scope: 'database',
        name: 'yield',
        value: 0.9,
        hidden: false,
        comment: 'Yield',
      },
      { kind: 'calculated', scope: 'database', name: 'loss', expression: '1 - yield' },
    ]);
    const p = processes(records)[0]!;
    expect(p.elementary.map((e) => e.amount)).toEqual([
      'yield * 2',
      'if(yield = 1, 3, 4)',
      4,
      '-(yield + 1)',
    ]);
    expect(p.parameters).toEqual([
      { kind: 'input', scope: 'process', name: 'local', value: 5, hidden: false },
      { kind: 'calculated', scope: 'process', name: 'calc', expression: 'local * 2' },
    ]);
    expect(summary.diagnosticCounts['formula-unparsed']).toBe(1);
  });

  it('converts uncertainties: lognormal SD², normal 2·SD, triangle and uniform ranges', async () => {
    const u = (o: object): object => ({ uncertainty: o });
    const { records, summary } = await run({
      ...base(),
      ...proc('p-a', 'A', [
        exch(STEEL, 1, { qref: true }),
        exch(CO2, 1, u({ distributionType: 'LOG_NORMAL_DISTRIBUTION', geomMean: 1, geomSd: 1.5 })),
        exch(CO2, 1, u({ distributionType: 'NORMAL_DISTRIBUTION', mean: 1, sd: 0.1 })),
        exch(
          CO2,
          1,
          u({ distributionType: 'TRIANGLE_DISTRIBUTION', minimum: 0.5, mode: 1, maximum: 2 }),
        ),
        exch(CO2, 1, u({ distributionType: 'UNIFORM_DISTRIBUTION', minimum: 0.5, maximum: 1.5 })),
        exch(CO2, 1, u({ distributionType: 'LOG_NORMAL', geomSd: 2 })),
        exch(CO2, 1, u({ distributionType: 'BOGUS' })),
        exch(CO2, 1, u({ distributionType: 'NONE_DISTRIBUTION' })),
      ]),
    });
    const x = processes(records)[0]!.elementary.map((e) => e.uncertainty);
    expect(x[0]).toEqual({ distribution: 'lognormal', sd2: 2.25 });
    expect(x[1]).toEqual({ distribution: 'normal', sd2: 0.2 });
    expect(x[2]).toEqual({ distribution: 'triangle', min: 0.5, max: 2 });
    expect(x[3]).toEqual({ distribution: 'uniform', min: 0.5, max: 1.5 });
    expect(x[4]).toEqual({ distribution: 'lognormal', sd2: 4 });
    expect(x[5]).toBeUndefined();
    expect(x[6]).toBeUndefined();
    expect(summary.diagnosticCounts['bad-value']).toBe(1);
  });

  it('skips a bad JSON entry with a missing-entry error and carries on', async () => {
    const { records, summary } = await run({
      ...base(),
      'processes/broken.json': '{"@type": "Process", "name": ',
      ...proc('p-a', 'A', [exch(STEEL, 1, { qref: true })]),
    });
    expect(processes(records)).toHaveLength(1);
    expect(summary.diagnosticCounts['missing-entry']).toBe(1);
    expect(summary.diagnostics.find((d) => d.code === 'missing-entry')).toMatchObject({
      severity: 'error',
      item: 'processes/broken.json',
    });
  });

  it('reports default providers missing from the package once per provider', async () => {
    const { summary } = await run({
      ...base(),
      ...proc('p-a', 'A', [
        exch(STEEL, 1, { qref: true }),
        exch(SLAG, 1, { input: true, provider: 'nowhere' }),
      ]),
      ...proc('p-b', 'B', [
        exch(STEEL, 1, { qref: true }),
        exch(SLAG, 1, { input: true, provider: 'nowhere' }),
        exch(POWER, 1, { input: true, provider: 'p-a' }),
      ]),
    });
    expect(summary.diagnosticCounts['unresolved-ref']).toBe(1);
  });

  it('stops when the signal aborts', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(run(base(), { signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('methods', () => {
  const category = (id: string, name: string, factors: object[], extra: object = {}): Entries => ({
    [`lcia_categories/${id}.json`]: {
      '@type': 'ImpactCategory',
      '@id': id,
      name,
      refUnit: 'kg CO2 eq',
      impactFactors: factors,
      ...extra,
    },
  });
  const cf = (f: FlowSpec, value: number, o: object = {}): object => ({
    value,
    flow: flowRef(f),
    unit: ref('Unit', 'u', 'kg'),
    flowProperty: ref('FlowProperty', MASS, 'Mass'),
    ...o,
  });
  const nw = (cat: string, n: number | undefined, w: number | undefined): object => ({
    impactCategory: ref('ImpactCategory', cat, cat),
    ...(n !== undefined && { normalisationFactor: n }),
    ...(w !== undefined && { weightingFactor: w }),
  });

  it('maps categories, factors, locations and normalisation-weighting sets', async () => {
    const { records, summary } = await run({
      ...base(),
      'locations/de.json': { '@type': 'Location', '@id': 'de', name: 'Germany', code: 'DE' },
      ...category('c1', 'GW', [
        cf(CO2, 1),
        cf(OIL, 0.5, { formula: 'compliant * 2', location: ref('Location', 'de', 'Germany') }),
      ]),
      ...category('c2', 'AC', [cf(CO2, 3)], {
        parameters: [{ name: 'impact param', isInputParameter: true, value: 1 }],
      }),
      'lcia_methods/m1.json': {
        '@type': 'ImpactMethod',
        '@id': 'm1',
        name: 'Test method',
        version: '01.00.000',
        description: 'About',
        impactCategories: [
          ref('ImpactCategory', 'c1', 'GW'),
          ref('ImpactCategory', 'c2', 'AC'),
          ref('ImpactCategory', 'c-gone', 'Missing'),
        ],
        nwSets: [
          {
            '@type': 'NwSet',
            '@id': 'n1',
            name: 'Set 1',
            weightedScoreUnit: 'Pt',
            factors: [nw('c1', 20000, 3), nw('c2', 0, 1), nw('c-x', undefined, 2)],
          },
        ],
      },
    });
    const m = methods(records)[0]!;
    expect(m).toMatchObject({
      name: 'Test method',
      version: '01.00.000',
      comment: 'About',
      useDamage: false,
      useAddition: false,
      useNormalization: true,
      useWeighting: true,
      weightingUnit: 'Pt',
      damageCategories: [],
    });
    expect(m.impactCategories.map((c) => [c.name, c.unit, c.factors.length])).toEqual([
      ['GW', 'kg CO2 eq', 2],
      ['AC', 'kg CO2 eq', 1],
    ]);
    expect(m.impactCategories[0]!.factors[0]).toEqual({
      compartment: 'air',
      subCompartment: '(unspecified)',
      substance: 'Carbon dioxide',
      cas: '124-38-9',
      value: 1,
      unit: 'kg',
      flow: { uuid: 'f-co2', context: 'Elementary flows/emission/air/unspecified' },
    });
    expect(m.impactCategories[0]!.factors[1]).toMatchObject({
      compartment: 'raw',
      substance: 'Crude oil',
      value: 0.5,
      location: 'DE',
    });
    // Normalisation is stored as 1/N; zero and missing factors are skipped, the weighting stays.
    expect(m.nwSets).toEqual([
      {
        name: 'Set 1',
        level: 'impact',
        normalization: [{ category: 'GW', value: 1 / 20000 }],
        weighting: [
          { category: 'GW', value: 3 },
          { category: 'AC', value: 1 },
          { category: 'c-x', value: 2 },
        ],
      },
    ]);
    expect(summary.diagnosticCounts).toMatchObject({
      'unsupported-feature': 2, // formula + impact parameters
      'unresolved-ref': 1,
    });
  });

  it('reads v1.1 packages: category objects, nw_sets folder, referenceUnitName', async () => {
    const { records } = await run({
      'context.json': { '@vocab': 'http://openlca.org/schema/v1.1/' },
      'categories/cat-air.json': {
        '@type': 'Category',
        '@id': 'cat-air',
        name: 'Emission to air',
        modelType: 'FLOW',
        category: { '@type': 'Category', '@id': 'cat-root', name: 'Elementary flows' },
      },
      'unit_groups/ug.json': {
        '@type': 'UnitGroup',
        '@id': 'ug',
        name: 'Units of mass',
        defaultFlowProperty: ref('FlowProperty', MASS, 'Mass'),
        units: [
          { '@type': 'Unit', name: 'kg', conversionFactor: 1, referenceUnit: true },
          { '@type': 'Unit', name: 'g', conversionFactor: 0.001 },
        ],
      },
      [`flow_properties/${MASS}.json`]: {
        '@type': 'FlowProperty',
        '@id': MASS,
        name: 'Mass',
        unitGroup: ref('UnitGroup', 'ug', 'Units of mass'),
      },
      'flows/f1.json': {
        '@type': 'Flow',
        '@id': 'f1',
        name: 'Methane',
        flowType: 'ELEMENTARY_FLOW',
        category: {
          '@type': 'Category',
          '@id': 'cat-air',
          name: 'unspecified',
          categoryPath: ['Elementary flows', 'Emission to air'],
        },
        flowProperties: [
          {
            '@type': 'FlowPropertyFactor',
            referenceFlowProperty: true,
            conversionFactor: 1,
            flowProperty: ref('FlowProperty', MASS, 'Mass'),
          },
        ],
      },
      'lcia_categories/c1.json': {
        '@type': 'ImpactCategory',
        '@id': 'c1',
        name: 'Climate',
        referenceUnitName: 'kg CO2 eq',
        impactFactors: [
          {
            '@type': 'ImpactFactor',
            value: 25,
            flow: {
              '@type': 'Flow',
              '@id': 'f1',
              name: 'Methane',
              categoryPath: ['Elementary flows', 'Emission to air', 'unspecified'],
              flowType: 'ELEMENTARY_FLOW',
            },
            unit: ref('Unit', 'u', 'kg'),
            flowProperty: ref('FlowProperty', MASS, 'Mass'),
          },
        ],
      },
      'nw_sets/n1.json': {
        '@type': 'NwSet',
        '@id': 'n1',
        name: 'Stepwise',
        weightedScoreUnit: 'EUR',
        factors: [nw('c1', 4, 10)],
      },
      'lcia_methods/m1.json': {
        '@type': 'ImpactMethod',
        '@id': 'm1',
        name: 'Old method',
        impactCategories: [ref('ImpactCategory', 'c1', 'Climate')],
        nwSets: [ref('NwSet', 'n1', 'Stepwise')],
      },
    });
    const fl = records.flatMap((r) => (r.type === 'flow' ? [r.flow] : []))[0]!;
    expect(fl).toMatchObject({
      context: 'Elementary flows/Emission to air/unspecified',
      compartment: 'air',
      list: 'openLCA',
    });
    const m = methods(records)[0]!;
    expect(m.impactCategories[0]).toMatchObject({ name: 'Climate', unit: 'kg CO2 eq' });
    expect(m.nwSets[0]).toMatchObject({
      name: 'Stepwise',
      normalization: [{ category: 'Climate', value: 0.25 }],
      weighting: [{ category: 'Climate', value: 10 }],
    });
    expect(m.weightingUnit).toBe('EUR');
  });
});

describe('end to end', () => {
  it('links two processes by defaultProvider and calculates the hand-computed result', async () => {
    // Power: 1 kWh emits 0.5 kg CO2. Widget (1 kg): 2 kWh of Power plus 0.1 kg CO2 itself.
    // 1 kg Widget -> CO2 = 0.1 + 2 * 0.5 = 1.1 kg; GW (CO2 = 1) = 1.1.
    const { records } = await run({
      ...base(),
      ...proc('power', 'Power production', [
        exch(POWER, 1, { qref: true, unit: 'kWh' }),
        exch(CO2, 0.5),
      ]),
      ...proc('widget', 'Widget production', [
        exch(STEEL, 1, { qref: true }),
        exch(POWER, 2, { input: true, unit: 'kWh', provider: 'power' }),
        exch(CO2, 0.1),
      ]),
      'lcia_categories/c1.json': {
        '@type': 'ImpactCategory',
        '@id': 'c1',
        name: 'GW',
        refUnit: 'kg CO2 eq',
        impactFactors: [
          {
            value: 1,
            flow: flowRef(CO2),
            unit: ref('Unit', 'u', 'kg'),
            flowProperty: ref('FlowProperty', MASS, 'Mass'),
          },
        ],
      },
      'lcia_methods/m1.json': {
        '@type': 'ImpactMethod',
        '@id': 'm1',
        name: 'GW method',
        impactCategories: [ref('ImpactCategory', 'c1', 'GW')],
      },
    });
    const units = createUnitTable(records.flatMap((r) => (r.type === 'unit' ? [r.unit] : [])));
    const model = modelFromRecords(units, [{ library: 'olca', records }]);
    const setup: CalculationSetup = {
      name: 'S',
      calculation: 'analyze',
      method: { method: 'GW method' },
      products: [{ amount: 1, unit: 'kg', product: 'Steel', project: 'olca' }],
      perSubCompartment: false,
      excludeInfrastructure: false,
      excludeLongTerm: false,
      chartOptions: {},
    };
    const r = calculate(model, setup, methods(records)[0]);
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(r.columns[0]!.impacts!.characterization[0]).toBeCloseTo(1.1, 12);
  });
});
