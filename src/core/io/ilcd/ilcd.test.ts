import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { expectInventory, loadFixture } from '../../../../test/helpers/golden-synthetic';
import type { LcaModel } from '../../engine/model';
import type { Process, Unit } from '../../model';
import { createUnitTable } from '../../model';
import type { ImportRecord } from '../records';
import { buildZip, type ZipItem } from '../zip';
import { ilcdImporter } from './index';

const dir = mkdtempSync(join(tmpdir(), 'lca-ilcd-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const NS =
  'xmlns:common="http://lca.jrc.it/ILCD/Common" xmlns:olca="http://openlca.org/ilcd-extensions"';

function write(name: string, items: readonly ZipItem[]): string {
  const p = join(dir, name);
  writeFileSync(p, buildZip(items));
  return p;
}

const unitGroup = (id: string, name: string, units: [string, number][]): ZipItem => ({
  name: `ILCD/unitgroups/${id}.xml`,
  data: `<?xml version="1.0"?><u:unitGroupDataSet xmlns:u="http://lca.jrc.it/ILCD/UnitGroup" ${NS} version="1.1">
<u:unitGroupInformation><u:dataSetInformation><common:UUID>${id}</common:UUID><common:name xml:lang="en">${name}</common:name></u:dataSetInformation>
<u:quantitativeReference><u:referenceToReferenceUnit>0</u:referenceToReferenceUnit></u:quantitativeReference></u:unitGroupInformation>
<u:units>${units
    .map(
      ([n, v], i) =>
        `<u:unit dataSetInternalID="${i}"><u:name>${n}</u:name><u:meanValue>${v}</u:meanValue></u:unit>`,
    )
    .join('')}</u:units></u:unitGroupDataSet>`,
});

const flowProperty = (id: string, name: string, ug: string): ZipItem => ({
  name: `ILCD/flowproperties/${id}.xml`,
  data: `<fp:flowPropertyDataSet xmlns:fp="http://lca.jrc.it/ILCD/FlowProperty" ${NS} version="1.1">
<fp:flowPropertiesInformation><fp:dataSetInformation><common:UUID>${id}</common:UUID><common:name xml:lang="en">${name}</common:name></fp:dataSetInformation>
<fp:quantitativeReference><fp:referenceToReferenceUnitGroup type="unit group data set" refObjectId="${ug}"/></fp:quantitativeReference></fp:flowPropertiesInformation></fp:flowPropertyDataSet>`,
});

function flow(
  id: string,
  name: string,
  type: string,
  fp: string,
  categories: string[] = [],
  extra = '',
): ZipItem {
  const cats = categories.length
    ? `<common:elementaryFlowCategorization>${categories
        .map((c, i) => `<common:category level="${i}">${c}</common:category>`)
        .join('')}</common:elementaryFlowCategorization>`
    : '';
  return {
    name: `ILCD/flows/${id}.xml`,
    data: `<f:flowDataSet xmlns:f="http://lca.jrc.it/ILCD/Flow" ${NS} version="1.1"><f:flowInformation>
<f:dataSetInformation><common:UUID>${id}</common:UUID><f:name><f:baseName xml:lang="en">${name}</f:baseName></f:name>
<f:classificationInformation>${cats}</f:classificationInformation>${extra}</f:dataSetInformation>
<f:quantitativeReference><f:referenceToReferenceFlowProperty>0</f:referenceToReferenceFlowProperty></f:quantitativeReference></f:flowInformation>
<f:modellingAndValidation><f:LCIMethod><f:typeOfDataSet>${type}</f:typeOfDataSet></f:LCIMethod></f:modellingAndValidation>
<f:flowProperties><f:flowProperty dataSetInternalID="0"><f:referenceToFlowPropertyDataSet type="flow property data set" refObjectId="${fp}"/><f:meanValue>1.0</f:meanValue></f:flowProperty></f:flowProperties></f:flowDataSet>`,
  };
}

interface Ex {
  id: number;
  flow: string;
  dir: 'Input' | 'Output';
  amount: number;
  mean?: number;
  attrs?: string;
  inner?: string;
}

function process(
  id: string,
  name: string,
  type: string,
  refs: number[],
  exchanges: Ex[],
  extra = '',
): ZipItem {
  return {
    name: `ILCD/processes/${id}.xml`,
    data: `<p:processDataSet xmlns:p="http://lca.jrc.it/ILCD/Process" ${NS} version="1.1"><p:processInformation>
<p:dataSetInformation><common:UUID>${id}</common:UUID><p:name><p:baseName xml:lang="en">${name}</p:baseName><p:mixAndLocationTypes xml:lang="en">at plant</p:mixAndLocationTypes></p:name>
<p:classificationInformation><common:classification><common:class level="1">B</common:class><common:class level="0">A</common:class></common:classification></p:classificationInformation></p:dataSetInformation>
<p:quantitativeReference type="Reference flow(s)">${refs.map((r) => `<p:referenceToReferenceFlow>${r}</p:referenceToReferenceFlow>`).join('')}</p:quantitativeReference>
<p:geography><p:locationOfOperationSupplyOrProduction location="DE"/></p:geography>${extra}</p:processInformation>
<p:modellingAndValidation><p:LCIMethodAndAllocation><p:typeOfDataSet>${type}</p:typeOfDataSet></p:LCIMethodAndAllocation></p:modellingAndValidation>
<p:administrativeInformation><p:publicationAndOwnership><p:licenseType>Free of charge</p:licenseType></p:publicationAndOwnership></p:administrativeInformation>
<p:exchanges>${exchanges
      .map(
        (e) => `<p:exchange dataSetInternalID="${e.id}" ${e.attrs ?? ''}>
<p:referenceToFlowDataSet type="flow data set" refObjectId="${e.flow}"><common:shortDescription xml:lang="en">${e.flow}</common:shortDescription></p:referenceToFlowDataSet>
<p:exchangeDirection>${e.dir}</p:exchangeDirection><p:meanAmount>${e.mean ?? e.amount}</p:meanAmount><p:resultingAmount>${e.amount}</p:resultingAmount>${e.inner ?? ''}</p:exchange>`,
      )
      .join('')}</p:exchanges></p:processDataSet>`,
  };
}

const base: ZipItem[] = [
  unitGroup('ug-mass', 'Units of mass', [
    ['kg', 1],
    ['g', 0.001],
  ]),
  unitGroup('ug-energy', 'Units of energy', [
    ['MJ', 1],
    ['kWh', 3.6],
  ]),
  flowProperty('fp-mass', 'Mass', 'ug-mass'),
  flowProperty('fp-energy', 'Energy', 'ug-energy'),
  flow('f-steel', 'Steel', 'Product flow', 'fp-mass'),
  flow('f-slag', 'Slag', 'Product flow', 'fp-mass'),
  flow('f-ore', 'Iron ore', 'Product flow', 'fp-mass'),
  flow('f-elec', 'Electricity', 'Product flow', 'fp-energy'),
  flow('f-waste', 'Scrap waste', 'Waste flow', 'fp-mass'),
  flow(
    'f-co2',
    'Carbon dioxide',
    'Elementary flow',
    'fp-mass',
    ['Emissions', 'Emissions to air', 'Emissions to urban air close to ground'],
    '<f:CASNumber>124-38-9</f:CASNumber><f:sumFormula>CO2</f:sumFormula><common:synonyms xml:lang="en">carbon dioxide; CO2</common:synonyms>',
  ),
  flow('f-iron', 'Iron', 'Elementary flow', 'fp-mass', [
    'Resources',
    'Resources from ground',
    'Non-renewable material resources from ground',
  ]),
  flow('f-odd', 'Oddity', 'Elementary flow', 'fp-mass', ['Other elementary flows']),
];

async function run(path: string, units?: Unit[]) {
  const records: ImportRecord[] = [];
  const summary = await ilcdImporter.import(path, {
    onRecord: (r) => void records.push(r),
    ...(units && { units: createUnitTable(units) }),
  });
  return { records, summary };
}

const processes = (rs: ImportRecord[]): Process[] =>
  rs.flatMap((r) => (r.type === 'process' ? [r.process] : []));

describe('ILCD detection', () => {
  it('recognises a zip package and a single data set, and ignores foreign files', async () => {
    const zip = write('pkg.zip', base);
    expect(await ilcdImporter.detect(zip)).toEqual({
      format: 'ilcd',
      confidence: 'certain',
      details: { ilcdVersion: '1.1' },
    });
    const xml = join(dir, 'one.xml');
    writeFileSync(xml, String(base[0]!.data));
    expect((await ilcdImporter.detect(xml))?.details?.dataSet).toBe('unitgroup');
    const foreign = write('foreign.zip', [{ name: 'processes/a.xml', data: '<root/>' }]);
    expect(await ilcdImporter.detect(foreign)).toBeUndefined();
    const junk = join(dir, 'junk.xml');
    writeFileSync(junk, 'not xml');
    expect(await ilcdImporter.detect(junk)).toBeUndefined();
    expect(await ilcdImporter.detect(join(dir, 'missing.zip'))).toBeUndefined();
  });
});

describe('ILCD units and flows', () => {
  it('emits quantities, units and elementary flows first, with crosswalked contexts', async () => {
    const p = write('units.zip', [
      ...base,
      process(
        'p1',
        'P',
        'Unit process, black box',
        [1],
        [{ id: 1, flow: 'f-steel', dir: 'Output', amount: 1 }],
      ),
    ]);
    const { records, summary } = await run(p);
    const types = records.map((r) => r.type);
    expect(types.lastIndexOf('unit')).toBeLessThan(types.indexOf('flow'));
    expect(types.lastIndexOf('flow')).toBeLessThan(types.indexOf('process'));
    const units = records.flatMap((r) => (r.type === 'unit' ? [r.unit] : []));
    expect(units.find((u) => u.name === 'g')).toMatchObject({
      factor: 0.001,
      referenceUnit: 'kg',
      quantity: 'Mass',
    });
    const flows = records.flatMap((r) => (r.type === 'flow' ? [r.flow] : []));
    expect(flows.map((f) => f.name).sort()).toEqual(['Carbon dioxide', 'Iron', 'Oddity']);
    const co2 = flows.find((f) => f.name === 'Carbon dioxide')!;
    expect(co2).toMatchObject({
      compartment: 'air',
      subCompartment: 'Emissions to urban air close to ground',
      context: 'Emissions/Emissions to air/Emissions to urban air close to ground',
      unit: 'kg',
      cas: '124-38-9',
      formula: 'CO2',
      list: 'ILCD',
      synonyms: ['carbon dioxide', 'CO2'],
    });
    expect(flows.find((f) => f.name === 'Iron')?.compartment).toBe('raw');
    expect(flows.find((f) => f.name === 'Oddity')?.compartment).toBeUndefined();
    expect(summary.diagnosticCounts['unknown-context']).toBe(1);
    expect(summary).toMatchObject({
      format: 'ilcd',
      frontEnd: 'zip',
      kind: 'package',
      project: 'units',
    });
    expect(summary.details?.ilcdVersion).toBe('1.1');
  });

  it('warns about unit conflicts and does not emit the unit', async () => {
    const p = write('conflict.zip', base);
    const known: Unit = {
      name: 'g',
      factor: 0.01,
      referenceUnit: 'kg',
      quantity: 'Mass',
      metric: true,
      calculate: true,
      edit: false,
    };
    const { records, summary } = await run(p, [known]);
    expect(summary.diagnosticCounts['unit-conflict']).toBe(1);
    const units = records.flatMap((r) => (r.type === 'unit' ? [r.unit] : []));
    expect(units.some((u) => u.name === 'g')).toBe(false);
    expect(units.some((u) => u.name === 'kWh')).toBe(true);
  });
});

describe('ILCD processes', () => {
  it('maps a unit process with co-products, allocation, provider, sign rules and metadata', async () => {
    const alloc = (a: number, b: number) =>
      `<p:allocations><p:allocation internalReferenceToCoProduct="1" allocatedFraction="${a}"/><p:allocation internalReferenceToCoProduct="2" allocatedFraction="${b}"/></p:allocations>`;
    const p = write('proc.zip', [
      ...base,
      process(
        'p-steel',
        'Steel production',
        'Unit process, single operation',
        [1],
        [
          { id: 1, flow: 'f-steel', dir: 'Output', amount: 1 },
          { id: 2, flow: 'f-slag', dir: 'Output', amount: 0.3 },
          {
            id: 3,
            flow: 'f-ore',
            dir: 'Input',
            amount: 1.5,
            attrs: 'olca:defaultProvider="p-ore"',
            inner: alloc(80, 20),
          },
          { id: 4, flow: 'f-elec', dir: 'Input', amount: 3.6, inner: alloc(80, 20) },
          { id: 5, flow: 'f-co2', dir: 'Output', amount: 2 },
          { id: 6, flow: 'f-iron', dir: 'Input', amount: 4 },
          { id: 7, flow: 'f-waste', dir: 'Output', amount: 0.1 },
          {
            id: 8,
            flow: 'f-slag',
            dir: 'Output',
            amount: 0.05,
            attrs: 'olca:isAvoidedProduct="true"',
          },
          { id: 9, flow: 'f-co2', dir: 'Input', amount: 1 },
        ],
      ),
    ]);
    const { records } = await run(p);
    const pr = processes(records)[0]!;
    expect(pr.name).toBe('Steel production, at plant');
    expect(pr.kind).toBe('unit');
    expect(pr.categoryType).toBe('Material');
    expect(pr.identifier).toBe('p-steel');
    expect(pr.metadata).toMatchObject({
      Geography: 'DE',
      Category: 'A/B',
      'Type of data set': 'Unit process, single operation',
      'Licence type': 'Free of charge',
    });
    expect(pr.products.map((x) => [x.name, x.amount, x.unit, x.allocation])).toEqual([
      ['Steel', 1, 'kg', 80],
      ['Slag', 0.3, 'kg', 20],
    ]);
    const ore = pr.technosphere.find((t) => t.name === 'Iron ore')!;
    expect(ore).toMatchObject({ section: 'materialsFuels', provider: 'p-ore', unit: 'kg' });
    expect(pr.technosphere.find((t) => t.name === 'Electricity')).toMatchObject({
      unit: 'MJ',
      amount: 3.6,
    });
    expect(pr.technosphere.find((t) => t.name === 'Scrap waste')?.section).toBe('wasteToTreatment');
    expect(pr.technosphere.find((t) => t.section === 'avoidedProducts')?.amount).toBe(0.05);
    const co2out = pr.elementary.find(
      (e) => Number(e.amount) > 0 && e.substance === 'Carbon dioxide',
    );
    expect(co2out).toMatchObject({ section: 'emissionsToAir', amount: 2, flow: { uuid: 'f-co2' } });
    expect(
      pr.elementary.find((e) => e.substance === 'Carbon dioxide' && Number(e.amount) < 0)?.amount,
    ).toBe(-1);
    expect(pr.elementary.find((e) => e.section === 'resources')?.amount).toBe(4);
  });

  it('warns about co-products without allocation info', async () => {
    const p = write('noalloc.zip', [
      ...base,
      process(
        'p',
        'Co',
        'LCI result',
        [1],
        [
          { id: 1, flow: 'f-steel', dir: 'Output', amount: 1 },
          { id: 2, flow: 'f-slag', dir: 'Output', amount: 1 },
        ],
      ),
    ]);
    const { records, summary } = await run(p);
    const pr = processes(records)[0]!;
    expect(pr.kind).toBe('system');
    expect(pr.products.map((x) => x.allocation)).toEqual([100, 0]);
    expect(summary.diagnosticCounts['unsupported-feature']).toBe(1);
  });

  it('gives a single product 100 %, whatever fraction the file has (B16)', async () => {
    const p = write('single.zip', [
      ...base,
      process(
        'p',
        'Single',
        'Unit process, single operation',
        [1],
        [
          {
            id: 1,
            flow: 'f-steel',
            dir: 'Output',
            amount: 1,
            inner:
              '<p:allocations><p:allocation internalReferenceToCoProduct="1" allocatedFraction="60"/></p:allocations>',
          },
        ],
      ),
    ]);
    const { records } = await run(p);
    expect(processes(records)[0]!.products.map((x) => x.allocation)).toEqual([100]);
  });

  it('maps a waste input as reference flow to a waste treatment', async () => {
    const p = write('waste.zip', [
      ...base,
      process(
        'wt',
        'Landfill',
        'Unit process, black box',
        [1],
        [
          { id: 1, flow: 'f-waste', dir: 'Input', amount: 1 },
          { id: 2, flow: 'f-co2', dir: 'Output', amount: 0.2 },
        ],
      ),
    ]);
    const pr = processes((await run(p)).records)[0]!;
    expect(pr.categoryType).toBe('Waste treatment');
    expect(pr.products).toEqual([]);
    expect(pr.wasteOutput).toMatchObject({
      kind: 'treatment',
      name: 'Scrap waste',
      amount: 1,
      unit: 'kg',
    });
    expect(pr.technosphere).toEqual([]);
  });

  // B21 written as an ILCD package: the treatment's heat is a Product flow Output, as openLCA
  // exports it.
  const b21Package = (): ZipItem[] => [
    ...base,
    flow('f-xw-waste', 'XW incineration', 'Waste flow', 'fp-mass'),
    flow('f-xw-heat', 'XW heat', 'Product flow', 'fp-energy'),
    flow('f-xw-user', 'XW user', 'Product flow', 'fp-mass'),
    flow('f-xw-co2', 'Carbon dioxide, fossil', 'Elementary flow', 'fp-mass', [
      'Emissions',
      'Emissions to air',
      'Emissions to air, unspecified',
    ]),
    flow('f-xw-so2', 'Sulfur dioxide', 'Elementary flow', 'fp-mass', [
      'Emissions',
      'Emissions to air',
      'Emissions to air, unspecified',
    ]),
    process(
      'p-xw-heat',
      'XW heat',
      'Unit process, single operation',
      [1],
      [
        { id: 1, flow: 'f-xw-heat', dir: 'Output', amount: 1 },
        { id: 2, flow: 'f-xw-co2', dir: 'Output', amount: 0.07 },
        { id: 3, flow: 'f-xw-so2', dir: 'Output', amount: 0.001 },
      ],
    ),
    process(
      'p-xw-inc',
      'XW incineration',
      'Unit process, single operation',
      [1],
      [
        { id: 1, flow: 'f-xw-waste', dir: 'Input', amount: 1 },
        { id: 2, flow: 'f-xw-heat', dir: 'Output', amount: 2 },
        { id: 3, flow: 'f-xw-co2', dir: 'Output', amount: 0.2 },
      ],
    ),
    process(
      'p-xw-user',
      'XW user',
      'Unit process, single operation',
      [1],
      [
        { id: 1, flow: 'f-xw-user', dir: 'Output', amount: 1 },
        { id: 2, flow: 'f-xw-waste', dir: 'Output', amount: 1 },
        { id: 3, flow: 'f-xw-co2', dir: 'Output', amount: 0.5 },
      ],
    ),
  ];

  it('imports a waste treatment by-product as an avoided product', async () => {
    const { records, summary } = await run(write('b21.zip', b21Package()));
    const inc = processes(records).find((x) => x.identifier === 'p-xw-inc')!;
    expect(inc.categoryType).toBe('Waste treatment');
    expect(inc.technosphere).toEqual([
      { section: 'avoidedProducts', name: 'XW heat', amount: 2, unit: 'MJ' },
    ]);
    expect(
      summary.diagnostics.filter((d) => d.message.includes('by-product "XW heat"')),
    ).toMatchObject([{ severity: 'info', code: 'unsupported-feature' }]);
  });

  it('calculates the imported B21 package to the B21 inventory (golden-synthetic/b21)', async () => {
    const { records } = await run(write('b21-calc.zip', b21Package()));
    const units = createUnitTable(records.flatMap((r) => (r.type === 'unit' ? [r.unit] : [])));
    const model: LcaModel = {
      units,
      libraries: [{ name: 'B21 ILCD', parameters: [], processes: processes(records), stages: [] }],
    };
    for (const c of loadFixture('b21').cases) expectInventory(model, c, units);
  });

  it('calculates it with a reference unit the database knows as something else', async () => {
    // The package's energy is in "hb" (0.5 MJ), which the database knows as a mass.
    const inHb = b21Package().map((z) =>
      String(z.name).includes('ug-energy')
        ? unitGroup('ug-energy', 'Units of energy', [
            ['hb', 1],
            ['MJ', 2],
          ])
        : {
            ...z,
            data: String(z.data)
              // 1 MJ of heat produced and 2 MJ credited, written in hb.
              .replace(
                /(refObjectId="f-xw-heat">[\s\S]*?<p:meanAmount>)(\d)(<\/p:meanAmount><p:resultingAmount>)(\d)/g,
                (_, a: string, x: string, b: string, y: string) =>
                  `${a}${Number(x) * 2}${b}${Number(y) * 2}`,
              ),
          },
    );
    const table = createUnitTable([
      ...loadFixture('b21').model.units.values(),
      { ...loadFixture('b21').model.units.get('kg')!, name: 'hb', factor: 7 },
    ]);
    const { records, summary } = await run(write('b21-hb.zip', inHb), [...table.values()]);
    const inc = processes(records).find((x) => x.identifier === 'p-xw-inc')!;
    expect(inc.technosphere).toMatchObject([{ name: 'XW heat', amount: 2, unit: 'MJ' }]);
    const model: LcaModel = {
      units: table,
      libraries: [{ name: 'B21 ILCD', parameters: [], processes: processes(records), stages: [] }],
    };
    for (const c of loadFixture('b21').cases) expectInventory(model, c, table);
    expect(summary.diagnosticCounts['unit-conflict']).toBe(1);
  });

  it('converts a range without a mean amount to the stored unit too', async () => {
    const p = write('range.zip', [
      ...base.filter((z) => !z.name.includes('ug-mass')),
      unitGroup('ug-mass', 'Units of mass', [
        ['hb', 1],
        ['kg', 2],
      ]),
      process(
        'p-r',
        'Ranged',
        'Unit process, single operation',
        [1],
        [
          { id: 1, flow: 'f-steel', dir: 'Output', amount: 1 },
          {
            id: 2,
            flow: 'f-ore',
            dir: 'Input',
            amount: 4,
            mean: 0,
            inner:
              '<p:minimumAmount>2</p:minimumAmount><p:maximumAmount>6</p:maximumAmount><p:uncertaintyDistributionType>uniform</p:uncertaintyDistributionType>',
          },
        ],
      ),
    ]);
    const mass = loadFixture('b21').model.units;
    const { records } = await run(p, [
      ...mass.values(),
      { ...mass.get('MJ')!, name: 'hb', factor: 7 },
    ]);
    expect(processes(records)[0]!.technosphere).toMatchObject([
      { amount: 2, unit: 'kg', uncertainty: { distribution: 'uniform', min: 1, max: 3 } },
    ]);
  });

  it('skips an output of an "Other flow" with a warning instead of making it an input', async () => {
    const p = write('other.zip', [
      ...base,
      flow('f-other', 'Something else', 'Other flow', 'fp-mass'),
      process(
        'p-other',
        'Maker',
        'Unit process, single operation',
        [1],
        [
          { id: 1, flow: 'f-steel', dir: 'Output', amount: 1 },
          { id: 2, flow: 'f-other', dir: 'Output', amount: 3 },
        ],
      ),
    ]);
    const { records, summary } = await run(p);
    const pr = processes(records)[0]!;
    expect(pr.products.map((x) => x.name)).toEqual(['Steel']);
    expect(pr.technosphere).toEqual([]);
    expect(
      summary.diagnostics.filter((d) => d.message.includes('"Something else" is neither')),
    ).toMatchObject([{ severity: 'warning', code: 'unsupported-feature' }]);
  });

  it('converts uncertainty to the convention of the model', async () => {
    const u = (type: string, extra: string) =>
      `<p:uncertaintyDistributionType>${type}</p:uncertaintyDistributionType>${extra}`;
    const p = write('unc.zip', [
      ...base,
      process(
        'p',
        'U',
        'Unit process, black box',
        [1],
        [
          { id: 1, flow: 'f-steel', dir: 'Output', amount: 1 },
          {
            id: 2,
            flow: 'f-ore',
            dir: 'Input',
            amount: 10,
            inner: u(
              'log-normal',
              '<p:relativeStandardDeviation95In>1.5</p:relativeStandardDeviation95In>',
            ),
          },
          {
            id: 3,
            flow: 'f-elec',
            dir: 'Input',
            amount: 10,
            inner: u(
              'normal',
              '<p:relativeStandardDeviation95In>20</p:relativeStandardDeviation95In>',
            ),
          },
          {
            id: 4,
            flow: 'f-co2',
            dir: 'Output',
            amount: 5,
            inner: u(
              'triangular',
              '<p:minimumAmount>4</p:minimumAmount><p:maximumAmount>8</p:maximumAmount>',
            ),
          },
          {
            id: 5,
            flow: 'f-iron',
            dir: 'Input',
            amount: 5,
            inner: u(
              'uniform',
              '<p:minimumAmount>4</p:minimumAmount><p:maximumAmount>8</p:maximumAmount>',
            ),
          },
          {
            id: 6,
            flow: 'f-waste',
            dir: 'Output',
            amount: 5,
            inner: u(
              'log-normal',
              '<p:relativeStandardDeviation95In>0.5</p:relativeStandardDeviation95In>',
            ),
          },
        ],
      ),
    ]);
    const { records, summary } = await run(p);
    const pr = processes(records)[0]!;
    const t = (n: string) => pr.technosphere.find((x) => x.name === n)?.uncertainty;
    expect(t('Iron ore')).toEqual({ distribution: 'lognormal', sd2: 1.5 });
    expect(t('Electricity')).toEqual({ distribution: 'normal', sd2: 2 });
    expect(t('Scrap waste')).toBeUndefined();
    expect(summary.diagnosticCounts['bad-value']).toBe(1);
    expect(pr.elementary.find((e) => e.substance === 'Carbon dioxide')?.uncertainty).toEqual({
      distribution: 'triangle',
      min: 4,
      max: 8,
    });
    // A resource input is positive; the emission-style mirroring only applies to the other side.
    expect(pr.elementary.find((e) => e.substance === 'Iron')?.uncertainty).toEqual({
      distribution: 'uniform',
      min: 4,
      max: 8,
    });
  });

  it('reads variable parameters and keeps numeric amounts for variable references', async () => {
    const params =
      '<p:mathematicalRelations><p:variableParameter name="a"><p:formula>2*b</p:formula><p:meanValue>4</p:meanValue></p:variableParameter><p:variableParameter name="b"><p:meanValue>2</p:meanValue><p:uncertaintyDistributionType>log-normal</p:uncertaintyDistributionType><p:relativeStandardDeviation95In>1.2</p:relativeStandardDeviation95In></p:variableParameter></p:mathematicalRelations>';
    const p = write('params.zip', [
      ...base,
      process(
        'p',
        'Par',
        'Unit process, black box',
        [1],
        [
          { id: 1, flow: 'f-steel', dir: 'Output', amount: 1 },
          {
            id: 2,
            flow: 'f-ore',
            dir: 'Input',
            amount: 4,
            mean: 1,
            inner: '<p:referenceToVariable>a</p:referenceToVariable>',
          },
        ],
        params,
      ),
    ]);
    const { records, summary } = await run(p);
    const pr = processes(records)[0]!;
    expect(pr.parameters).toEqual([
      { kind: 'calculated', scope: 'process', name: 'a', expression: '2*b' },
      {
        kind: 'input',
        scope: 'process',
        name: 'b',
        value: 2,
        uncertainty: { distribution: 'lognormal', sd2: 1.2 },
        hidden: false,
      },
    ]);
    expect(pr.technosphere[0]?.amount).toBe(4);
    expect(summary.diagnosticCounts['unsupported-feature']).toBe(1);
  });

  it('reports a missing reference and malformed XML without aborting', async () => {
    const p = write('broken.zip', [
      ...base,
      process(
        'p',
        'Missing',
        'Unit process, black box',
        [1],
        [
          { id: 1, flow: 'f-steel', dir: 'Output', amount: 1 },
          { id: 2, flow: 'f-nowhere', dir: 'Input', amount: 1 },
        ],
      ),
      {
        name: 'ILCD/processes/bad.xml',
        data: '<p:processDataSet xmlns:p="http://lca.jrc.it/ILCD/Process"><a></p:processDataSet>',
      },
    ]);
    const { records, summary } = await run(p);
    expect(processes(records)).toHaveLength(1);
    expect(processes(records)[0]!.technosphere).toEqual([]);
    expect(summary.diagnosticCounts['unresolved-ref']).toBe(1);
    expect(summary.diagnosticCounts['missing-entry']).toBe(1);
    expect(summary.diagnostics.find((d) => d.code === 'missing-entry')?.severity).toBe('error');
  });
});

describe('ILCD LCIA methods', () => {
  const lcia = (
    id: string,
    name: string,
    methodology: string,
    unit: string,
    factors: string,
  ): ZipItem => ({
    name: `ILCD/lciamethods/${id}.xml`,
    data: `<m:LCIAMethodDataSet xmlns:m="http://lca.jrc.it/ILCD/LCIAMethod" ${NS} version="1.1"><m:LCIAMethodInformation>
<m:dataSetInformation><common:UUID>${id}</common:UUID><common:name xml:lang="en">${name}</common:name><m:methodology>${methodology}</m:methodology></m:dataSetInformation>
<m:quantitativeReference><m:referenceQuantity><common:shortDescription xml:lang="en">${unit}</common:shortDescription></m:referenceQuantity></m:quantitativeReference></m:LCIAMethodInformation>
<m:administrativeInformation><m:publicationAndOwnership><common:dataSetVersion>00.00.001</common:dataSetVersion></m:publicationAndOwnership></m:administrativeInformation>
<m:characterisationFactors>${factors}</m:characterisationFactors></m:LCIAMethodDataSet>`,
  });
  const cf = (flowId: string, v: number, extra = ''): string =>
    `<m:factor><m:referenceToFlowDataSet type="flow data set" refObjectId="${flowId}"/><m:meanValue>${v}</m:meanValue>${extra}</m:factor>`;

  it('groups impact categories by methodology and maps factors', async () => {
    const p = write('lcia.zip', [
      ...base,
      lcia(
        'm1',
        'Climate change',
        '1 - EF v3.1',
        'kg CO2-Eq',
        cf('f-co2', 1) + cf('f-co2', 2, '<m:location>DE</m:location>') + cf('f-gone', 3),
      ),
      lcia('m2', 'Resource use', '1 - EF v3.1', 'kg Sb-Eq', cf('f-iron', 0.5)),
      lcia('m3', 'Total', '2 - Cumulative Energy Demand (CED)', 'MJ', cf('f-iron', 1)),
    ]);
    const { records, summary } = await run(p);
    const methods = records.flatMap((r) => (r.type === 'method' ? [r.method] : []));
    expect(methods.map((m) => [m.name, m.impactCategories.length])).toEqual([
      ['EF v3.1', 2],
      ['Cumulative Energy Demand (CED)', 1],
    ]);
    expect(methods[0]).toMatchObject({
      version: '00.00.001',
      useDamage: false,
      damageCategories: [],
      nwSets: [],
    });
    const cc = methods[0]!.impactCategories[0]!;
    expect(cc).toMatchObject({ name: 'Climate change', unit: 'kg CO2-Eq' });
    expect(cc.factors).toHaveLength(2);
    expect(cc.factors[0]).toMatchObject({
      compartment: 'air',
      subCompartment: 'Emissions to urban air close to ground',
      substance: 'Carbon dioxide',
      cas: '124-38-9',
      value: 1,
      unit: 'kg',
      flow: { uuid: 'f-co2' },
    });
    expect(cc.factors[1]?.location).toBe('DE');
    expect(summary.diagnosticCounts['unresolved-ref']).toBe(1);
    expect(summary.counts.method).toBe(2);
  });
});
