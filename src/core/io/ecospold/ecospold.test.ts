import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { calculate } from '../../engine/calculate';
import { modelFromRecords } from '../../engine/model';
import {
  createUnitTable,
  type CalculationSetup,
  type ElementaryFlow,
  type ImportSummary,
  type Process,
  type Unit,
} from '../../model';
import type { ImportContext } from '../importer';
import type { ImportRecord } from '../records';
import { expectInventory, loadFixture } from '../../../../test/helpers/golden-synthetic';
import { importerFor } from '../registry';
import { buildZip } from '../zip';
import { ecospold1Importer, ecospold2Importer, uncertaintyOf, uncertaintyOf1 } from './index';
import { parseXml } from '../xml';
import { createDiagnosticSink } from '../../model';

const NS2 = 'http://www.EcoInvent.org/EcoSpold02';
const NS1 = 'http://www.EcoInvent.org/EcoSpold01';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ecospold-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function file(name: string, data: string | Buffer): string {
  const p = join(dir, name);
  writeFileSync(p, data);
  return p;
}

async function run(
  importer: typeof ecospold2Importer,
  path: string,
  ctx: Partial<ImportContext> = {},
): Promise<{ records: ImportRecord[]; summary: ImportSummary }> {
  const records: ImportRecord[] = [];
  const summary = await importer.import(path, { onRecord: (r) => void records.push(r), ...ctx });
  return { records, summary };
}
const processes = (rs: ImportRecord[]): Process[] =>
  rs.flatMap((r) => (r.type === 'process' ? [r.process] : []));
const flowsOf = (rs: ImportRecord[]): ElementaryFlow[] =>
  rs.flatMap((r) => (r.type === 'flow' ? [r.flow] : []));

// ---------------------------------------------------------------------------------------------
// EcoSpold2 fixtures
// ---------------------------------------------------------------------------------------------

interface Ex {
  readonly attrs: string;
  readonly name: string;
  readonly unit: string;
  readonly group: string;
  readonly extra?: string;
}
const inter = (e: Ex): string =>
  `<intermediateExchange ${e.attrs}><name xml:lang="en">${e.name}</name><unitName xml:lang="en">${e.unit}</unitName>${e.extra ?? ''}${e.group}</intermediateExchange>`;
const elem = (
  id: string,
  name: string,
  amount: string,
  comp: string,
  sub: string,
  group: string,
  extra = '',
): string =>
  `<elementaryExchange elementaryExchangeId="${id}" amount="${amount}"><name xml:lang="en">${name}</name><unitName xml:lang="en">kg</unitName><compartment subcompartmentId="x"><compartment xml:lang="en">${comp}</compartment><subcompartment xml:lang="en">${sub}</subcompartment></compartment>${extra}${group}</elementaryExchange>`;

function activity(opts: {
  id: string;
  name: string;
  flows: string;
  extraDesc?: string;
  tag?: 'activityDataset' | 'childActivityDataset';
}): string {
  const tag = opts.tag ?? 'activityDataset';
  return `<?xml version="1.0" encoding="UTF-8"?>
<ecoSpold xmlns="${NS2}"><${tag}>
<activityDescription>
<activity id="${opts.id}" activityNameId="n" activityType="1" specialActivityType="0"><activityName xml:lang="en">${opts.name}</activityName></activity>
<classification><classificationSystem xml:lang="en">ISIC rev.4 ecoinvent</classificationSystem><classificationValue xml:lang="en">2410:Manufacture of basic iron and steel</classificationValue></classification>
<geography geographyId="g"><shortname xml:lang="en">CH</shortname></geography>
<technology technologyLevel="2"/>
<timePeriod startDate="2015-01-01" endDate="2020-12-31" dataValidForEntirePeriod="true"/>
${opts.extraDesc ?? ''}
</activityDescription>
<flowData>${opts.flows}</flowData>
</${tag}></ecoSpold>`;
}

const ref = (id: string, name = 'steel', unit = 'kg', amount = '1'): string =>
  inter({
    attrs: `intermediateExchangeId="${id}" amount="${amount}"`,
    name,
    unit,
    group: '<outputGroup>0</outputGroup>',
  });

const emission = (id: string, amount: string): string =>
  elem(
    id,
    'Carbon dioxide, fossil',
    amount,
    'air',
    'urban air close to ground',
    '<outputGroup>4</outputGroup>',
  );

describe('EcoSpold2 detection', () => {
  it('recognises .spold files and zips, and ignores foreign files', async () => {
    const xml = activity({ id: 'a1', name: 'x', flows: ref('p1') });
    const spold = file('a1_p1.spold', xml);
    expect(await ecospold2Importer.detect(spold)).toMatchObject({
      format: 'ecospold2',
      confidence: 'certain',
    });
    const zip = file('rel.zip', buildZip([{ name: 'datasets/a1_p1.spold', data: xml }]));
    expect(await ecospold2Importer.detect(zip)).toMatchObject({ confidence: 'certain' });
    expect(await ecospold1Importer.detect(spold)).toBeUndefined();
    expect(
      await ecospold2Importer.detect(file('foo.xml', '<root xmlns="urn:x"/>')),
    ).toBeUndefined();
    expect(await ecospold2Importer.detect(file('foo.txt', 'hello'))).toBeUndefined();
    expect(await ecospold2Importer.detect(file('bad.zip', 'PKnot a zip'))).toBeUndefined();
    expect(await ecospold2Importer.detect(join(dir, 'missing.spold'))).toBeUndefined();
    expect(
      await ecospold2Importer.detect(file('other.zip', buildZip([{ name: 'a.json', data: '{}' }]))),
    ).toBeUndefined();
  });
});

describe('EcoSpold2 import', () => {
  it('maps a market-like activity with provider links', async () => {
    const xml = activity({
      id: 'act-m',
      name: 'market for widget',
      flows:
        ref('prod-w', 'widget') +
        inter({
          attrs: 'intermediateExchangeId="prod-steel" activityLinkId="act-s" amount="2"',
          name: 'steel',
          unit: 'kg',
          group: '<inputGroup>1</inputGroup>',
        }) +
        inter({
          attrs: 'intermediateExchangeId="prod-el" activityLinkId="act-e" amount="0.5"',
          name: 'electricity, medium voltage',
          unit: 'kWh',
          group: '<inputGroup>5</inputGroup>',
        }) +
        inter({
          attrs: 'intermediateExchangeId="prod-heat" amount="1"',
          name: 'heat, district or industrial',
          unit: 'MJ',
          group: '<inputGroup>2</inputGroup>',
        }) +
        inter({
          attrs: 'intermediateExchangeId="prod-wheat" amount="1"',
          name: 'wheat grain',
          unit: 'kg',
          group: '<inputGroup>3</inputGroup>',
        }),
    });
    const { records, summary } = await run(ecospold2Importer, file('market.spold', xml));
    const [p] = processes(records);
    expect(p).toBeDefined();
    expect(p!.identifier).toBe('act-m_prod-w');
    expect(p!.name).toBe('market for widget');
    expect(p!.metadata).toMatchObject({
      Geography: 'CH',
      Category: '2410:Manufacture of basic iron and steel',
      'Technology level': '2',
      'Time period': '2015-01-01 to 2020-12-31',
    });
    expect(p!.products).toEqual([
      expect.objectContaining({ name: 'widget', amount: 1, unit: 'kg', allocation: 100 }),
    ]);
    expect(p!.technosphere.map((t) => [t.section, t.name, t.amount, t.provider])).toEqual([
      ['materialsFuels', 'steel', 2, 'act-s_prod-steel'],
      ['electricityHeat', 'electricity, medium voltage', 0.5, 'act-e_prod-el'],
      ['electricityHeat', 'heat, district or industrial', 1, undefined],
      ['materialsFuels', 'wheat grain', 1, undefined],
    ]);
    expect(summary).toMatchObject({
      format: 'ecospold2',
      frontEnd: 'xml',
      project: 'market',
      truncated: false,
      lastRow: 0,
      counts: { process: 1 },
    });
  });

  it('reads a negative reference product as a waste treatment', async () => {
    const xml = activity({
      id: 'act-t',
      name: 'treatment of waste paper',
      flows:
        ref('prod-wp', 'waste paper', 'kg', '-1') +
        emission('f-co2', '0.4') +
        inter({
          attrs: 'intermediateExchangeId="prod-el" amount="0.1"',
          name: 'electricity, low voltage',
          unit: 'kWh',
          group: '<inputGroup>2</inputGroup>',
        }),
    });
    const [p] = processes((await run(ecospold2Importer, file('t.spold', xml))).records);
    expect(p!.categoryType).toBe('Waste treatment');
    expect(p!.products).toEqual([]);
    expect(p!.wasteOutput).toMatchObject({
      kind: 'treatment',
      name: 'waste paper',
      amount: 1,
      unit: 'kg',
    });
  });

  it('turns negative inputs and group 3 outputs into waste to treatment', async () => {
    const xml = activity({
      id: 'act-g',
      name: 'maker',
      flows:
        ref('prod-m', 'thing') +
        inter({
          attrs: 'intermediateExchangeId="prod-wp" activityLinkId="act-t" amount="-0.25"',
          name: 'waste paper',
          unit: 'kg',
          group: '<inputGroup>5</inputGroup>',
          extra:
            '<uncertainty><triangular minValue="-0.3" mostLikelyValue="-0.25" maxValue="-0.2"/></uncertainty>',
        }) +
        inter({
          attrs: 'intermediateExchangeId="prod-ws" amount="0.5"',
          name: 'waste plastic',
          unit: 'kg',
          group: '<outputGroup>3</outputGroup>',
        }),
    });
    const [p] = processes((await run(ecospold2Importer, file('g.spold', xml))).records);
    expect(p!.technosphere).toEqual([
      expect.objectContaining({
        section: 'wasteToTreatment',
        name: 'waste paper',
        amount: 0.25,
        provider: 'act-t_prod-wp',
        uncertainty: { distribution: 'triangle', min: 0.2, max: 0.3 },
      }),
      expect.objectContaining({ section: 'wasteToTreatment', name: 'waste plastic', amount: 0.5 }),
    ]);
  });

  it('turns by-products into co-products with a warning', async () => {
    const xml = activity({
      id: 'act-b',
      name: 'cogeneration',
      flows:
        ref('prod-h', 'heat, from cogeneration', 'MJ') +
        inter({
          attrs: 'intermediateExchangeId="prod-e" amount="0.3"',
          name: 'electricity, from cogeneration',
          unit: 'kWh',
          group: '<outputGroup>2</outputGroup>',
        }),
    });
    const { records, summary } = await run(ecospold2Importer, file('b.spold', xml));
    const [p] = processes(records);
    expect(p!.products.map((x) => [x.name, x.allocation])).toEqual([
      ['heat, from cogeneration', 100],
      ['electricity, from cogeneration', 0],
    ]);
    expect(summary.diagnosticCounts['unsupported-feature']).toBe(1);
  });

  it('emits flows from master data, and keeps negative emissions negative', async () => {
    const xml = activity({
      id: 'a1',
      name: 'x',
      flows:
        ref('p1') +
        emission('f-co2', '-0.5') +
        elem(
          'f-ore',
          'Iron ore',
          '2',
          'natural resource',
          'in ground',
          '<inputGroup>4</inputGroup>',
        ),
    });
    const master = `<?xml version="1.0"?><validElementaryExchanges xmlns="${NS2}">
<elementaryExchange id="f-co2" unitId="u" casNumber="000124-38-9" formula="CO2"><name xml:lang="en">Carbon dioxide, fossil</name><unitName xml:lang="en">kg</unitName><compartment subcompartmentId="s"><compartment xml:lang="en">air</compartment><subcompartment xml:lang="en">urban air close to ground</subcompartment></compartment><synonym xml:lang="en">CO2</synonym><synonym xml:lang="en">carbonic acid gas</synonym></elementaryExchange>
<elementaryExchange id="f-ore" unitId="u"><name xml:lang="en">Iron ore</name><unitName xml:lang="en">kg</unitName><compartment subcompartmentId="s"><compartment xml:lang="en">natural resource</compartment><subcompartment xml:lang="en">in ground</subcompartment></compartment></elementaryExchange>
<elementaryExchange id="f-unused" unitId="u"><name xml:lang="en">Unused</name><unitName xml:lang="en">kg</unitName><compartment subcompartmentId="s"><compartment xml:lang="en">water</compartment><subcompartment xml:lang="en">ocean</subcompartment></compartment></elementaryExchange>
</validElementaryExchanges>`;
    const zip = file(
      'rel2.zip',
      buildZip([
        { name: 'datasets/a1_p1.spold', data: xml },
        { name: 'MasterData/ElementaryExchanges.xml', data: master },
      ]),
    );
    const { records, summary } = await run(ecospold2Importer, zip);
    expect(summary.frontEnd).toBe('zip');
    // Flows precede processes.
    expect(records.map((r) => r.type)).toEqual(['flow', 'flow', 'flow', 'process']);
    const flows = flowsOf(records);
    const co2 = flows.find((f) => f.uuid === 'f-co2')!;
    expect(co2).toMatchObject({
      name: 'Carbon dioxide, fossil',
      compartment: 'air',
      subCompartment: 'urban air close to ground',
      context: 'air/urban air close to ground',
      unit: 'kg',
      cas: '000124-38-9',
      formula: 'CO2',
      synonyms: ['CO2', 'carbonic acid gas'],
      list: 'ecoinvent',
    });
    const [p] = processes(records);
    const e = p!.elementary;
    expect(e[0]).toMatchObject({
      section: 'emissionsToAir',
      substance: 'Carbon dioxide, fossil',
      amount: -0.5,
      flow: { uuid: 'f-co2', context: 'air/urban air close to ground' },
    });
    expect(e[1]).toMatchObject({ section: 'resources', subCompartment: 'in ground', amount: 2 });
    expect(summary.counts).toMatchObject({ flow: 3, process: 1 });
  });

  it('collects flows from the data sets when there is no master data', async () => {
    const xml = activity({
      id: 'a1',
      name: 'x',
      flows:
        ref('p1') +
        elem('f1', 'Methane', '0.1', 'air', 'unspecified', '<outputGroup>4</outputGroup>', '') +
        elem('f2', 'Strange', '1', 'cosmos', 'void', '<outputGroup>4</outputGroup>'),
    });
    const { records, summary } = await run(ecospold2Importer, file('nomaster.spold', xml));
    expect(records.map((r) => r.type)).toEqual(['flow', 'flow', 'process']);
    const [p] = processes(records);
    expect(p!.elementary[0]).toMatchObject({ subCompartment: '(unspecified)' });
    expect(p!.elementary[1]).toMatchObject({
      section: 'nonMaterialEmissions',
      subCompartment: 'cosmos/void',
    });
    expect(flowsOf(records)[1]!.compartment).toBeUndefined();
    expect(summary.diagnosticCounts['unknown-context']).toBe(1);
  });

  it('handles formulas and parameters', async () => {
    const xml = activity({
      id: 'a1',
      name: 'x',
      flows:
        ref('p1') +
        inter({
          attrs:
            'intermediateExchangeId="p2" amount="6" variableName="steel_in" mathematicalRelation="2 * mass_factor"',
          name: 'steel',
          unit: 'kg',
          group: '<inputGroup>1</inputGroup>',
        }) +
        inter({
          attrs:
            'intermediateExchangeId="p3" amount="3" mathematicalRelation="Power(steel_in, 2) + unknown_thing"',
          name: 'scrap',
          unit: 'kg',
          group: '<inputGroup>1</inputGroup>',
        }) +
        elem(
          'f1',
          'Carbon dioxide, fossil',
          '12',
          'air',
          'unspecified',
          '<outputGroup>4</outputGroup>',
        ).replace('amount="12"', 'amount="12" mathematicalRelation="steel_in * 2"') +
        `<parameter parameterId="q" variableName="mass_factor" amount="3"><name xml:lang="en">mass</name></parameter>` +
        `<parameter parameterId="r" variableName="double" amount="6" isCalculatedAmount="true" mathematicalRelation="mass_factor * 2"><name xml:lang="en">d</name></parameter>`,
    });
    const { records, summary } = await run(ecospold2Importer, file('formula.spold', xml));
    const [p] = processes(records);
    expect(p!.technosphere[0]!.amount).toBe('2 * mass_factor');
    // Unparseable (Power) and unknown variable: numeric amount, info diagnostic.
    expect(p!.technosphere[1]!.amount).toBe(3);
    expect(summary.diagnosticCounts['formula-unparsed']).toBe(1);
    expect(p!.elementary[0]!.amount).toBe('steel_in * 2');
    expect(p!.parameters).toEqual([
      expect.objectContaining({ kind: 'input', name: 'mass_factor', value: 3 }),
      expect.objectContaining({
        kind: 'calculated',
        name: 'double',
        expression: 'mass_factor * 2',
      }),
      // The exchange variable the formulas refer to.
      expect.objectContaining({
        kind: 'calculated',
        name: 'steel_in',
        expression: '2 * mass_factor',
      }),
    ]);
  });

  it('reads childActivityDataset', async () => {
    const xml = activity({
      id: 'c1',
      name: 'child',
      flows: ref('p1'),
      tag: 'childActivityDataset',
    });
    expect(processes((await run(ecospold2Importer, file('c.spold', xml))).records)).toHaveLength(1);
  });

  it('skips a data set without a reference product and a broken file', async () => {
    const zip = file(
      'mix.zip',
      buildZip([
        { name: 'datasets/a_b.spold', data: activity({ id: 'a', name: 'none', flows: '' }) },
        { name: 'datasets/c_d.spold', data: '<ecoSpold xmlns="' + NS2 + '"><activityDataset>' },
      ]),
    );
    const { records, summary } = await run(ecospold2Importer, zip);
    expect(processes(records)).toHaveLength(0);
    expect(summary.diagnosticCounts['bad-value']).toBe(1);
    expect(summary.diagnosticCounts['missing-entry']).toBe(1);
  });
});

describe('EcoSpold2 uncertainty', () => {
  const conv = (inner: string) => {
    const sink = createDiagnosticSink();
    const el = parseXml(`<x xmlns="${NS2}"><uncertainty>${inner}</uncertainty></x>`);
    return { u: uncertaintyOf(el, sink, 't'), sink };
  };
  it('lognormal: sd2 = exp(2·√variance), pedigree variance preferred', () => {
    expect(conv('<lognormal meanValue="0" mu="0" variance="0.04"/>').u!.sd2).toBeCloseTo(
      Math.exp(2 * 0.2),
      12,
    );
    const u = conv(
      '<lognormal mu="0" variance="0.04" varianceWithPedigreeUncertainty="0.09"/><pedigreeMatrix reliability="1"/>',
    ).u!;
    expect(u).toEqual({ distribution: 'lognormal', sd2: Math.exp(2 * 0.3) });
  });
  it('normal: sd2 = 2·√variance', () => {
    expect(
      conv('<normal meanValue="1" variance="0.25" varianceWithPedigreeUncertainty="0.25"/>').u,
    ).toEqual({
      distribution: 'normal',
      sd2: 1,
    });
  });
  it('triangular and uniform: min and max (swapped when reversed)', () => {
    expect(conv('<triangular minValue="1" mostLikelyValue="2" maxValue="4"/>').u).toEqual({
      distribution: 'triangle',
      min: 1,
      max: 4,
    });
    expect(conv('<uniform minValue="5" maxValue="3"/>').u).toEqual({
      distribution: 'uniform',
      min: 3,
      max: 5,
    });
  });
  it('beta, gamma, binomial give none and a bad-value info; empty undefined is silent', () => {
    for (const x of [
      '<beta minValue="0" mostFrequentValue="1" maxValue="2"/>',
      '<gamma shape="1" scale="1" minValue="0"/>',
      '<binomial n="3" p="0.5"/>',
    ]) {
      const { u, sink } = conv(x);
      expect(u).toBeUndefined();
      expect(sink.counts['bad-value']).toBe(1);
    }
    const { u, sink } = conv('<undefined minValue="0" maxValue="0" standardDeviation95="0"/>');
    expect(u).toBeUndefined();
    expect(sink.counts['bad-value']).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// EcoSpold1
// ---------------------------------------------------------------------------------------------

const ES1 = `<?xml version="1.0" encoding="UTF-8"?>
<ecoSpold xmlns="${NS1}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dataset number="1" generator="test">
<metaInformation><processInformation>
<referenceFunction datasetRelatesToProduct="true" name="cogeneration" infrastructureProcess="false" amount="1" unit="MJ" category="energy" subCategory="heat" generalComment="synthetic"/>
<geography location="CH" text="Switzerland"/>
<timePeriod><startDate>2000-01-01</startDate><endDate>2005-12-31</endDate></timePeriod>
<technology text="old"/>
</processInformation></metaInformation>
<flowData>
<exchange number="1" name="heat" location="CH" unit="MJ" meanValue="1"><outputGroup>0</outputGroup></exchange>
<exchange number="2" name="electricity, cogeneration" location="CH" unit="kWh" meanValue="0.1"><outputGroup>2</outputGroup></exchange>
<exchange number="3" name="natural gas" location="RER" unit="m3" meanValue="0.03" uncertaintyType="1" standardDeviation95="1.5"><inputGroup>5</inputGroup></exchange>
<exchange number="4" name="electricity, medium voltage" location="UCTE" unit="kWh" meanValue="0.01" uncertaintyType="2" standardDeviation95="0.004"><inputGroup>2</inputGroup></exchange>
<exchange number="5" name="steel, low-alloyed" location="RER" unit="kg" meanValue="0.002" uncertaintyType="3" minValue="0.001" maxValue="0.004" mostLikelyValue="0.002"><inputGroup>1</inputGroup></exchange>
<exchange number="6" name="transport" location="CH" unit="tkm" meanValue="0.5" uncertaintyType="4" minValue="0.4" maxValue="0.6"><inputGroup>3</inputGroup></exchange>
<exchange number="7" name="Carbon dioxide, fossil" category="air" subCategory="low population density" unit="kg" meanValue="0.07" uncertaintyType="1" standardDeviation95="1.2" CASNumber="000124-38-9" formula="CO2"><outputGroup>4</outputGroup></exchange>
<exchange number="8" name="Iron, in ground" category="resource" subCategory="in ground" unit="kg" meanValue="0.002"><inputGroup>4</inputGroup></exchange>
<exchange number="9" name="waste heat" category="air" subCategory="unspecified" unit="MJ" meanValue="0.3"><outputGroup>4</outputGroup></exchange>
<exchange number="10" name="waste paper" location="CH" unit="kg" meanValue="0.01"><outputGroup>3</outputGroup></exchange>
<exchange number="11" name="avoided gas" location="CH" unit="m3" meanValue="0.01"><outputGroup>1</outputGroup></exchange>
<allocation referenceToCoProduct="1" fraction="80"><referenceToInputOutput>3</referenceToInputOutput></allocation>
<allocation referenceToCoProduct="2" fraction="20"><referenceToInputOutput>3</referenceToInputOutput></allocation>
</flowData>
</dataset>
<dataset number="2">
<metaInformation><processInformation>
<referenceFunction name="disposal, paper" infrastructureProcess="true" unit="kg" category="waste" subCategory="x"/>
<geography location="CH"/>
</processInformation></metaInformation>
<flowData>
<exchange number="1" name="disposal, paper" location="CH" unit="kg" meanValue="-1"><outputGroup>0</outputGroup></exchange>
<exchange number="2" name="Methane" category="air" subCategory="low population density" unit="kg" meanValue="0.01"><outputGroup>4</outputGroup></exchange>
<exchange number="3" name="Carbon dioxide, fossil" category="air" subCategory="low population density" unit="kg" meanValue="0.07"><outputGroup>4</outputGroup></exchange>
</flowData>
</dataset>
</ecoSpold>`;

describe('EcoSpold1', () => {
  it('detects by namespace and ignores EcoSpold2 and foreign files', async () => {
    const p = file('es1.xml', ES1);
    expect(await ecospold1Importer.detect(p)).toMatchObject({
      format: 'ecospold1',
      confidence: 'certain',
    });
    expect(await ecospold2Importer.detect(p)).toBeUndefined();
    const z = file('es1.zip', buildZip([{ name: 'a.xml', data: ES1 }]));
    expect(await ecospold1Importer.detect(z)).toMatchObject({ confidence: 'certain' });
    expect(await ecospold1Importer.detect(file('f.xml', '<a xmlns="urn:x"/>'))).toBeUndefined();
    expect(await ecospold1Importer.detect(file('empty.xml', ''))).toBeUndefined();
    expect(
      await ecospold1Importer.detect(file('x.zip', buildZip([{ name: 'a.json', data: '{}' }]))),
    ).toBeUndefined();
  });

  it('imports several data sets with every exchange group', async () => {
    const { records, summary } = await run(ecospold1Importer, file('es1b.xml', ES1));
    expect(records.map((r) => r.type)).toEqual([
      'flow',
      'flow',
      'flow',
      'flow',
      'process',
      'process',
    ]);
    const [a, b] = processes(records);
    expect(a!.name).toBe('heat {CH}');
    expect(a!.metadata).toMatchObject({
      Geography: 'CH',
      Category: 'energy/heat',
      'Time period': '2000-01-01 to 2005-12-31',
      Technology: 'old',
    });
    expect(a!.products.map((x) => [x.name, x.unit, x.allocation])).toEqual([
      ['heat {CH}', 'MJ', 80],
      ['electricity, cogeneration {CH}', 'kWh', 20],
    ]);
    expect(a!.technosphere).toEqual([
      expect.objectContaining({
        section: 'materialsFuels',
        name: 'natural gas {RER}',
        amount: 0.03,
        uncertainty: { distribution: 'lognormal', sd2: 1.5 },
      }),
      expect.objectContaining({
        section: 'electricityHeat',
        name: 'electricity, medium voltage {UCTE}',
        uncertainty: { distribution: 'normal', sd2: 0.004 },
      }),
      expect.objectContaining({
        section: 'materialsFuels',
        name: 'steel, low-alloyed {RER}',
        uncertainty: { distribution: 'triangle', min: 0.001, max: 0.004 },
      }),
      expect.objectContaining({
        section: 'materialsFuels',
        name: 'transport {CH}',
        uncertainty: { distribution: 'uniform', min: 0.4, max: 0.6 },
      }),
      expect.objectContaining({ section: 'wasteToTreatment', name: 'waste paper {CH}' }),
      expect.objectContaining({ section: 'avoidedProducts', name: 'avoided gas {CH}' }),
    ]);
    expect(a!.elementary.map((x) => [x.section, x.substance, x.subCompartment])).toEqual([
      ['emissionsToAir', 'Carbon dioxide, fossil', 'low population density'],
      ['resources', 'Iron, in ground', 'in ground'],
      ['emissionsToAir', 'waste heat', '(unspecified)'],
    ]);
    const co2 = flowsOf(records).find((f) => f.name === 'Carbon dioxide, fossil')!;
    expect(co2).toMatchObject({ cas: '000124-38-9', formula: 'CO2', list: 'ecoinvent' });
    // The same flow in two data sets is one record with a stable id.
    expect(flowsOf(records).filter((f) => f.name === 'Carbon dioxide, fossil')).toHaveLength(1);
    expect(a!.elementary[0]!.flow!.uuid).toBe(co2.uuid);
    expect(b!.infrastructure).toBe(true);
    expect(b!.categoryType).toBe('Waste treatment');
    expect(b!.wasteOutput).toMatchObject({ name: 'disposal, paper {CH}', amount: 1 });
    expect(summary).toMatchObject({ format: 'ecospold1', counts: { process: 2, flow: 4 } });
  });

  it('warns when by-products have no allocation fractions', async () => {
    const xml = ES1.replace(/<allocation[\s\S]*?<\/allocation>/g, '');
    const { records, summary } = await run(ecospold1Importer, file('es1c.xml', xml));
    expect(processes(records)[0]!.products.map((x) => x.allocation)).toEqual([100, 0]);
    expect(summary.diagnosticCounts['unsupported-feature']).toBe(1);
  });

  it('converts uncertainty types', () => {
    const conv = (a: string) =>
      uncertaintyOf1(parseXml(`<exchange ${a}/>`), createDiagnosticSink(), 't');
    expect(conv('uncertaintyType="1" standardDeviation95="2.0"')).toEqual({
      distribution: 'lognormal',
      sd2: 2,
    });
    expect(conv('standardDeviation95="2.0"')).toEqual({ distribution: 'lognormal', sd2: 2 });
    expect(conv('uncertaintyType="0"')).toBeUndefined();
    expect(conv('')).toBeUndefined();
    expect(conv('uncertaintyType="1" standardDeviation95="0.5"')).toBeUndefined();
    expect(conv('uncertaintyType="9"')).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// End to end: import → model → calculate
// ---------------------------------------------------------------------------------------------

describe('EcoSpold2 to calculation', () => {
  it('computes the hand-calculated inventory of two linked activities', async () => {
    // widget (1 kg) needs 2 kg steel; steel (1 kg) emits 3 kg CO2 and needs 0.5 kWh electricity;
    // electricity (1 kWh) emits 0.4 kg CO2. 1 kg widget = 2 × (3 + 0.5 × 0.4) = 6.4 kg CO2.
    const steel = activity({
      id: 'act-s',
      name: 'steel production',
      flows:
        ref('prod-steel', 'steel') +
        inter({
          attrs: 'intermediateExchangeId="prod-el" activityLinkId="act-e" amount="0.5"',
          name: 'electricity, medium voltage',
          unit: 'kWh',
          group: '<inputGroup>2</inputGroup>',
        }) +
        emission('f-co2', '3'),
    });
    const power = activity({
      id: 'act-e',
      name: 'electricity production',
      flows: ref('prod-el', 'electricity, medium voltage', 'kWh') + emission('f-co2', '0.4'),
    });
    const widget = activity({
      id: 'act-w',
      name: 'widget production',
      flows:
        ref('prod-w', 'widget') +
        inter({
          attrs: 'intermediateExchangeId="prod-steel" activityLinkId="act-s" amount="2"',
          name: 'steel',
          unit: 'kg',
          group: '<inputGroup>1</inputGroup>',
        }),
    });
    const zip = file(
      'chain.zip',
      buildZip([
        { name: 'datasets/act-w_prod-w.spold', data: widget },
        { name: 'datasets/act-s_prod-steel.spold', data: steel },
        { name: 'datasets/act-e_prod-el.spold', data: power },
      ]),
    );
    const { records } = await run(ecospold2Importer, zip);
    const u = (name: string, factor: number, ref: string): Unit => ({
      name,
      factor,
      referenceUnit: ref,
      quantity: ref === 'kg' ? 'Mass' : 'Energy',
      metric: true,
      calculate: true,
      edit: false,
    });
    const units = createUnitTable([u('kg', 1, 'kg'), u('kWh', 3.6, 'MJ'), u('MJ', 1, 'MJ')]);
    const model = modelFromRecords(units, [{ library: 'ecoinvent', records }]);
    const setup: CalculationSetup = {
      name: 'S',
      calculation: 'analyze',
      products: [{ amount: 1, unit: 'kg', product: 'widget', project: 'ecoinvent' }],
      perSubCompartment: false,
      excludeInfrastructure: false,
      excludeLongTerm: false,
      chartOptions: {},
    };
    const r = calculate(model, setup, undefined);
    const idx = r.system.flows.findIndex((f) => f.substance === 'Carbon dioxide, fossil');
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(r.columns[0]!.inventory[idx]).toBeCloseTo(6.4, 10);
  });
});

// B21 written as EcoSpold: the treatment's heat is an input with a negative amount, supplied by the
// ordinary process "XW heat"; the user's waste is one supplied by the treatment "XW incineration".
const co2 = (amount: string): string =>
  elem(
    'f-co2',
    'Carbon dioxide, fossil',
    amount,
    'air',
    'unspecified',
    '<outputGroup>4</outputGroup>',
  );
const so2 = (amount: string): string =>
  elem('f-so2', 'Sulfur dioxide', amount, 'air', 'unspecified', '<outputGroup>4</outputGroup>');
const input2 = (o: {
  id: string;
  link?: string;
  name: string;
  unit: string;
  amount: string;
  attrs?: string;
}): string =>
  inter({
    attrs: `intermediateExchangeId="${o.id}"${o.link ? ` activityLinkId="${o.link}"` : ''} amount="${o.amount}"${o.attrs ?? ''}`,
    name: o.name,
    unit: o.unit,
    group: '<inputGroup>5</inputGroup>',
  });
const b21Spold2 = (links: boolean, heatAttrs = ''): string =>
  file(
    `b21-${links ? 'linked' : 'by-name'}${heatAttrs === '' ? '' : '-formula'}.zip`,
    buildZip([
      {
        name: 'datasets/act-user_p-user.spold',
        data: activity({
          id: 'act-user',
          name: 'XW user',
          flows:
            ref('p-user', 'XW user') +
            input2({
              id: 'p-waste',
              ...(links && { link: 'act-inc' }),
              name: 'XW incineration',
              unit: 'kg',
              amount: '-1',
            }) +
            co2('0.5'),
        }),
      },
      {
        name: 'datasets/act-inc_p-waste.spold',
        data: activity({
          id: 'act-inc',
          name: 'XW incineration',
          flows:
            ref('p-waste', 'XW incineration', 'kg', '-1') +
            input2({
              id: 'p-heat',
              ...(links && { link: 'act-heat' }),
              name: 'XW heat',
              unit: 'MJ',
              amount: '-2',
              attrs: heatAttrs,
            }) +
            (heatAttrs === ''
              ? ''
              : '<parameter parameterId="q" variableName="lhv" amount="2"><name xml:lang="en">lhv</name></parameter>') +
            co2('0.2'),
        }),
      },
      {
        name: 'datasets/act-heat_p-heat.spold',
        data: activity({
          id: 'act-heat',
          name: 'XW heat',
          flows: ref('p-heat', 'XW heat', 'MJ') + co2('0.07') + so2('0.001'),
        }),
      },
    ]),
  );

const ds1 = (o: {
  number: string;
  name: string;
  unit: string;
  exchanges: string;
  location?: string;
}): string =>
  `<dataset number="${o.number}"><metaInformation><processInformation><referenceFunction name="${o.name}" unit="${o.unit}" category="c" subCategory="s"/>${o.location ? `<geography location="${o.location}"/>` : ''}</processInformation></metaInformation><flowData>${o.exchanges}</flowData></dataset>`;
const ex1 = (name: string, unit: string, amount: string, group: string, attrs = ''): string =>
  `<exchange number="${name.length}" name="${name}" unit="${unit}" meanValue="${amount}"${attrs}>${group}</exchange>`;
const REF = '<outputGroup>0</outputGroup>';
const IN = '<inputGroup>5</inputGroup>';
const air1 = (name: string, amount: string): string =>
  ex1(
    name,
    'kg',
    amount,
    '<outputGroup>4</outputGroup>',
    ' category="air" subCategory="unspecified"',
  );
const es1File = (name: string, sets: readonly string[]): string =>
  file(name, `<?xml version="1.0"?><ecoSpold xmlns="${NS1}">${sets.join('')}</ecoSpold>`);
const b21Spold1 = (): string =>
  es1File('b21.xml', [
    ds1({
      number: '1',
      name: 'XW user',
      unit: 'kg',
      exchanges:
        ex1('XW user', 'kg', '1', REF) +
        ex1('XW incineration', 'kg', '-1', IN) +
        air1('Carbon dioxide, fossil', '0.5'),
    }),
    ds1({
      number: '2',
      name: 'XW incineration',
      unit: 'kg',
      exchanges:
        ex1('XW incineration', 'kg', '-1', REF) +
        ex1('XW heat', 'MJ', '-2', IN) +
        air1('Carbon dioxide, fossil', '0.2'),
    }),
    ds1({
      number: '3',
      name: 'XW heat',
      unit: 'MJ',
      exchanges:
        ex1('XW heat', 'MJ', '1', REF) +
        air1('Carbon dioxide, fossil', '0.07') +
        air1('Sulfur dioxide', '0.001'),
    }),
  ]);

const b21Units = loadFixture('b21').model.units;
const calculatesB21 = (records: ImportRecord[]): void => {
  const model = modelFromRecords(b21Units, [{ library: 'B21', records }]);
  for (const c of loadFixture('b21').cases) expectInventory(model, c, b21Units);
};
const technosphereOf = (records: ImportRecord[], name: string): unknown[] =>
  processes(records)
    .find((p) => p.name === name)!
    .technosphere.map((t) => [t.section, t.name, t.amount]);

describe('EcoSpold negative inputs: waste or credit, by what the supplier is', () => {
  it.each([
    ['EcoSpold2, linked by activity', () => run(ecospold2Importer, b21Spold2(true))],
    ['EcoSpold2, linked by name', () => run(ecospold2Importer, b21Spold2(false))],
    ['EcoSpold1', () => run(ecospold1Importer, b21Spold1())],
  ])('%s: calculates to the B21 inventory (golden-synthetic/b21)', async (_, imported) => {
    const { records, summary } = await imported();
    expect(technosphereOf(records, 'XW user')).toEqual([
      ['wasteToTreatment', 'XW incineration', 1],
    ]);
    expect(technosphereOf(records, 'XW incineration')).toEqual([['avoidedProducts', 'XW heat', 2]]);
    expect(summary.diagnosticCounts['unresolved-ref']).toBeUndefined();
    calculatesB21(records);
  });

  it('keeps the formula of a credited by-product, with the sign turned', async () => {
    const { records } = await run(
      ecospold2Importer,
      b21Spold2(true, ' mathematicalRelation="-lhv" variableName="heat_out"'),
    );
    expect(technosphereOf(records, 'XW incineration')).toEqual([
      ['avoidedProducts', 'XW heat', '-(-lhv)'],
    ]);
    calculatesB21(records);
  });

  it('takes a supplier outside the file as a treatment, with a warning', async () => {
    const lone2 = file(
      'lone.spold',
      activity({
        id: 'act-u',
        name: 'user',
        flows:
          ref('p-u', 'thing') +
          input2({ id: 'p-x', link: 'act-x', name: 'mystery', unit: 'kg', amount: '-3' }),
      }),
    );
    const lone1 = es1File('lone.xml', [
      ds1({
        number: '1',
        name: 'user',
        unit: 'kg',
        exchanges: ex1('user', 'kg', '1', REF) + ex1('mystery', 'kg', '-3', IN),
      }),
    ]);
    for (const { records, summary } of [
      await run(ecospold2Importer, lone2),
      await run(ecospold1Importer, lone1),
    ]) {
      expect(technosphereOf(records, 'user')).toEqual([['wasteToTreatment', 'mystery', 3]]);
      expect(summary.diagnostics).toEqual([
        expect.objectContaining({
          severity: 'warning',
          code: 'unresolved-ref',
          item: 'user',
          message: expect.stringContaining('"mystery"') as string,
        }),
      ]);
    }
  });

  it('finds the suppliers when the data sets take their names from the master data', async () => {
    // Without names in the data sets, and with file names that say nothing.
    const bare = (s: string): string =>
      s.replace(/(<intermediateExchange [^>]*>)<name xml:lang="en">[^<]*<\/name>/g, '$1');
    const zip = file(
      'bare.zip',
      buildZip([
        {
          name: 'datasets/1.spold',
          data: bare(
            activity({
              id: 'act-inc',
              name: 'XW incineration',
              flows:
                ref('p-waste', 'x', 'kg', '-1') +
                input2({ id: 'p-heat', name: 'x', unit: 'MJ', amount: '-2' }),
            }),
          ),
        },
        {
          name: 'datasets/2.spold',
          data: bare(
            activity({ id: 'act-heat', name: 'XW heat', flows: ref('p-heat', 'x', 'MJ') }),
          ),
        },
        {
          name: 'MasterData/IntermediateExchanges.xml',
          data: `<validIntermediateExchanges xmlns="${NS2}"><intermediateExchange id="p-heat"><name xml:lang="en">heat, XW</name><unitName xml:lang="en">MJ</unitName></intermediateExchange><intermediateExchange id="p-waste"><name xml:lang="en">waste, XW</name><unitName xml:lang="en">kg</unitName></intermediateExchange></validIntermediateExchanges>`,
        },
      ]),
    );
    const { records } = await run(ecospold2Importer, zip);
    expect(technosphereOf(records, 'XW incineration')).toEqual([
      ['avoidedProducts', 'heat, XW', 2],
    ]);
  });
});

describe('EcoSpold1 data sets that repeat a name', () => {
  const twin = (number: string, amount: string): string =>
    ds1({
      number,
      name: 'twin',
      unit: 'kg',
      location: 'CH',
      exchanges: ex1('twin', 'kg', '1', REF) + air1('Carbon dioxide, fossil', amount),
    });

  it('keeps every data set: later ones get their number after the name, with a warning', async () => {
    const { records, summary } = await run(
      ecospold1Importer,
      es1File('twins.xml', [twin('10', '1'), twin('11', '2'), twin('', '3'), twin('11', '4')]),
    );
    const names = ['twin {CH}', 'twin {CH} (11)', 'twin {CH} (2)', 'twin {CH} (3)'];
    expect(processes(records).map((p) => p.name)).toEqual(names);
    expect(processes(records).map((p) => p.products[0]!.name)).toEqual(names);
    expect(processes(records).map((p) => p.elementary[0]!.amount)).toEqual([1, 2, 3, 4]);
    expect(summary.diagnosticCounts['duplicate-name']).toBe(3);
  });

  it('numbers a repeated by-product too, and leaves names the file uses itself alone', async () => {
    const withSlag = (number: string): string =>
      ds1({
        number,
        name: 'twin',
        unit: 'kg',
        exchanges:
          ex1('twin', 'kg', '1', REF) + ex1('slag', 'kg', '1', '<outputGroup>2</outputGroup>'),
      });
    const real = ds1({
      number: '7',
      name: 'twin (2)',
      unit: 'kg',
      exchanges: ex1('twin (2)', 'kg', '1', REF),
    });
    const { records } = await run(
      ecospold1Importer,
      es1File('twins-slag.xml', [withSlag('1'), withSlag(''), withSlag('9'), real]),
    );
    expect(processes(records).map((p) => p.products.map((x) => x.name))).toEqual([
      ['twin', 'slag'],
      ['twin (3)', 'slag (2)'],
      ['twin (9)', 'slag (9)'],
      ['twin (2)'],
    ]);
  });

  it('a link by name still means the first data set, and re-importing gives the same names', async () => {
    const f = es1File('twins-linked.xml', [
      twin('10', '1'),
      ds1({
        number: '5',
        name: 'user',
        unit: 'kg',
        exchanges: ex1('user', 'kg', '1', REF) + ex1('twin', 'kg', '1', IN, ' location="CH"'),
      }),
      twin('11', '2'),
    ]);
    const first = await run(ecospold1Importer, f);
    const again = await run(ecospold1Importer, f);
    expect(technosphereOf(first.records, 'user')).toEqual([['materialsFuels', 'twin {CH}', 1]]);
    expect(processes(again.records)).toEqual(processes(first.records));
  });
});

describe('EcoSpold unit check through the registry', () => {
  it('warns about units the Units table lacks, such as ecoinvent names it has no entry for', async () => {
    const xml = activity({
      id: 'act-u',
      name: 'unit check',
      flows:
        ref('prod-u', 'widget', 'kg') +
        inter({
          attrs: 'intermediateExchangeId="prod-t" amount="2"',
          name: 'transport, freight',
          unit: 'metric ton*km',
          group: '<inputGroup>5</inputGroup>',
        }) +
        emission('co2', '0.5'),
    });
    const units = createUnitTable([
      {
        name: 'kg',
        factor: 1,
        referenceUnit: 'kg',
        quantity: 'Mass',
        metric: true,
        calculate: true,
        edit: false,
      },
      {
        name: 'tkm',
        factor: 1,
        referenceUnit: 'tkm',
        quantity: 'Transport',
        metric: true,
        calculate: true,
        edit: false,
      },
    ]);
    const { summary } = await run(importerFor('ecospold2'), file('unit-check.spold', xml), {
      units,
    });
    const found = summary.diagnostics.filter((d) => d.code === 'unknown-unit');
    expect(found.map((d) => d.severity)).toEqual(['warning']);
    expect(found[0]?.item).toContain('unit check');
    expect(found[0]?.message).toContain('Unit "metric ton*km"');
  });
});
