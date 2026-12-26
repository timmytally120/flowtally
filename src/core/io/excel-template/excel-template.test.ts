import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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
import type { ImportRecord } from '../records';
import type { ImportContext } from '../importer';
import { listSheets, readXlsxRows } from '../xlsx';
import { writeXlsx, type SheetSpec, type XlsxCell } from '../xlsx/writer';
import {
  buildTemplateWorkbook,
  CF_SHEETS,
  LISTS_SHEET,
  PROCESS_SHEETS,
  TEMPLATE_FILES,
  type SheetDef,
} from './definitions';
import { cfTemplateImporter, processTemplateImporter } from './index';
import { importerFor } from '../registry';

const dirs: string[] = [];
function tmpDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'xl-template-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Cells = Record<string, XlsxCell>;

/** A filled sheet: header row from the definition, then one row per object keyed by column name. */
function filled(def: SheetDef, rows: readonly Cells[], order?: readonly string[]): SheetSpec {
  const names = order ?? def.columns.map((c) => c.name);
  return {
    name: def.name,
    rows: [
      [...names],
      ...rows.map((r) =>
        names.map(
          (n) =>
            r[
              def.columns.find((c) => c.name.toLowerCase() === n.trim().toLowerCase())?.name ?? n
            ] ?? null,
        ),
      ),
    ],
  };
}

function save(sheets: SheetSpec[], name = 'book.xlsx'): string {
  const p = join(tmpDir(), name);
  writeFileSync(p, writeXlsx({ sheets }));
  return p;
}

async function run(
  importer: typeof processTemplateImporter,
  path: string,
): Promise<{ records: ImportRecord[]; summary: ImportSummary }> {
  const records: ImportRecord[] = [];
  const ctx: ImportContext = { onRecord: (r) => void records.push(r) };
  const summary = await importer.import(path, ctx);
  return { records, summary };
}

const processes = (records: ImportRecord[]): Process[] =>
  records.flatMap((r) => (r.type === 'process' ? [r.process] : []));

const P = PROCESS_SHEETS;
const C = CF_SHEETS;

describe('templates', () => {
  it('the generated files exist and have the contract sheets, headers and hidden Lists', async () => {
    const root = resolve(__dirname, '../../../../resources/templates');
    for (const [kind, defs] of [
      ['process', Object.values(P)],
      ['cf', Object.values(C)],
    ] as const) {
      const file = join(root, TEMPLATE_FILES[kind]);
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file).equals(writeXlsx(buildTemplateWorkbook(kind)))).toBe(true);
      expect(await listSheets(file)).toEqual([
        ...defs.map((d) => ({ name: d.name, hidden: false })),
        { name: LISTS_SHEET, hidden: true },
      ]);
      for (const def of defs) {
        const rows: string[][] = [];
        for await (const r of readXlsxRows(file, { sheetName: def.name })) rows.push(r);
        expect(rows).toEqual([def.columns.map((c) => c.name)]);
      }
    }
  });

  it('matches the column names of formats.md 7', () => {
    expect(P.technosphere.columns.map((c) => c.name)).toEqual([
      'Process',
      'Section',
      'Provider product name',
      'Amount',
      'Unit',
      'Distribution',
      'SD²',
      'Min',
      'Max',
      'Comment',
    ]);
    expect(C.nwSets.columns.map((c) => c.name)).toEqual([
      'Set name',
      'Level',
      'Category',
      'Normalization multiplier',
      'Weighting factor',
    ]);
  });

  it('puts list validations on rows 2 to 1000 and the lists on the hidden sheet', () => {
    const wb = buildTemplateWorkbook('process');
    const tech = wb.sheets.find((s) => s.name === 'Technosphere')!;
    expect(tech.validations?.[0]).toEqual({ sqref: 'B2:B1000', formula: 'Lists!$D$2:$D$5' });
    expect(tech.boldHeader && tech.freezeHeader).toBe(true);
    const lists = wb.sheets.find((s) => s.name === LISTS_SHEET)!;
    expect(lists.hidden).toBe(true);
    expect(lists.rows[1]?.[3]).toBe('Materials/fuels');
  });

  it('is deterministic across generator runs', () => {
    const out1 = tmpDir();
    const out2 = tmpDir();
    const script = resolve(__dirname, '../../../../scripts/make-templates.ts');
    const tsx = resolve(__dirname, '../../../../node_modules/tsx/dist/cli.mjs');
    execFileSync(process.execPath, [tsx, script, out1], { cwd: resolve(__dirname, '../../../..') });
    execFileSync(process.execPath, [tsx, script, out2], { cwd: resolve(__dirname, '../../../..') });
    for (const f of Object.values(TEMPLATE_FILES)) {
      expect(readFileSync(join(out1, f)).equals(readFileSync(join(out2, f)))).toBe(true);
    }
  }, 60_000);
});

describe('detection', () => {
  it('recognises the templates, even blank', async () => {
    const dir = tmpDir();
    const pf = join(dir, 'p.xlsx');
    const cf = join(dir, 'c.xlsx');
    writeFileSync(pf, writeXlsx(buildTemplateWorkbook('process')));
    writeFileSync(cf, writeXlsx(buildTemplateWorkbook('cf')));
    expect(await processTemplateImporter.detect(pf)).toMatchObject({
      format: 'process-template',
      confidence: 'certain',
    });
    expect(await cfTemplateImporter.detect(cf)).toMatchObject({
      format: 'cf-template',
      confidence: 'certain',
    });
    expect(await processTemplateImporter.detect(cf)).toBeUndefined();
    expect(await cfTemplateImporter.detect(pf)).toBeUndefined();
  });

  it('never throws on foreign files', async () => {
    const dir = tmpDir();
    const txt = join(dir, 'a.xlsx');
    writeFileSync(txt, 'not a zip');
    const other = save([{ name: 'Sheet1', rows: [['x']] }]);
    for (const imp of [processTemplateImporter, cfTemplateImporter]) {
      expect(await imp.detect(txt)).toBeUndefined();
      expect(await imp.detect(other)).toBeUndefined();
      expect(await imp.detect(join(dir, 'missing.xlsx'))).toBeUndefined();
    }
  });
});

describe('process template import', () => {
  const processRows: Cells[] = [
    {
      Process: 'Widget production',
      'Category type': 'Processing',
      Type: 'Unit process',
      Geography: 'DE',
      Infrastructure: 'No',
      Status: 'Draft',
      Comment: 'c',
    },
    { Process: 'Steel', 'Category type': 'Material', Type: 'System', Infrastructure: 'Yes' },
    { Process: 'Burn', 'Category type': 'Waste treatment', Type: 'Unit process' },
  ];

  it('maps rows to processes; headers are order-independent and case-insensitive', async () => {
    const p = save(
      [
        filled(P.processes, processRows, [
          'comment',
          'PROCESS',
          ' Type ',
          'category type',
          'Geography',
          'Infrastructure',
          'Status',
        ]),
        filled(P.products, [
          { Process: 'Widget production', 'Product name': 'Widget', Amount: 2, Unit: 'kg' },
          { Process: 'Steel', 'Product name': 'Steel', Amount: 1, Unit: 'kg', 'Allocation %': 100 },
          {
            Process: 'Burn',
            'Product name': 'Waste A',
            Amount: 1,
            Unit: 'kg',
            'Waste type': 'Plastics',
          },
          { Process: 'Burn', 'Product name': 'Waste B', Amount: 1, Unit: 'kg' },
        ]),
        filled(P.technosphere, [
          {
            Process: 'Widget production',
            Section: 'electricity/heat',
            'Provider product name': 'Power',
            Amount: 'k*3',
            Unit: 'MJ',
            Distribution: 'Lognormal',
            'SD²': 1.2,
            Comment: 'x',
          },
          {
            Process: 'Nope',
            Section: 'Materials/fuels',
            'Provider product name': 'Q',
            Amount: 1,
            Unit: 'kg',
          },
        ]),
        filled(P.elementary, [
          {
            Process: 'Steel',
            Compartment: 'Emissions to air',
            'Sub-compartment': '',
            Substance: 'CO2',
            CAS: '124-38-9',
            Amount: 1,
            Unit: 'kg',
          },
          {
            Process: 'Steel',
            Compartment: 'Water',
            'Sub-compartment': 'river',
            Substance: 'Zn',
            CAS: '7440-66-6',
            Comment: 'mine',
            Amount: 0.001,
            Unit: 'kg',
            Distribution: 'Normal',
            'SD²': 0.2,
            Min: 1,
          },
          { Process: 'Steel', Compartment: 'Air', Substance: 'X', Amount: '', Unit: 'kg' },
        ]),
        filled(P.parameters, [
          { Scope: 'Project', Kind: 'Input', Name: 'k', 'Value or expression': 2, Hidden: 'Yes' },
          { Scope: 'Database', Kind: 'Calculated', Name: 'd', 'Value or expression': 'k*2' },
          {
            Scope: 'Process',
            Process: 'Steel',
            Kind: 'Input',
            Name: 'loss',
            'Value or expression': 0.1,
            Distribution: 'Uniform',
            Min: 0,
            Max: 1,
          },
          {
            Scope: 'Process',
            Process: 'Ghost',
            Kind: 'Input',
            Name: 'g',
            'Value or expression': 1,
          },
        ]),
      ],
      'My plant.xlsx',
    );
    const { records, summary } = await run(processTemplateImporter, p);
    const ps = processes(records);
    expect(ps.map((x) => x.name)).toEqual(['Widget production', 'Steel', 'Burn']);

    const widget = ps[0]!;
    expect(widget).toMatchObject({
      kind: 'unit',
      categoryType: 'Processing',
      infrastructure: false,
      metadata: { Geography: 'DE', Status: 'Draft', Comment: 'c' },
    });
    expect(widget.products).toEqual([
      {
        name: 'Widget',
        amount: 2,
        unit: 'kg',
        allocation: 100,
        wasteType: 'not defined',
        category: '',
      },
    ]);
    expect(widget.technosphere).toEqual([
      {
        section: 'electricityHeat',
        name: 'Power',
        amount: 'k*3',
        unit: 'MJ',
        uncertainty: { distribution: 'lognormal', sd2: 1.2 },
        comment: 'x',
      },
    ]);

    const steel = ps[1]!;
    expect(steel).toMatchObject({ kind: 'system', infrastructure: true });
    expect(steel.elementary).toEqual([
      {
        section: 'emissionsToAir',
        substance: 'CO2',
        subCompartment: '(unspecified)',
        amount: 1,
        unit: 'kg',
        comment: '124-38-9',
      },
      {
        section: 'emissionsToWater',
        substance: 'Zn',
        subCompartment: 'river',
        amount: 0.001,
        unit: 'kg',
        uncertainty: { distribution: 'normal', sd2: 0.2, min: 1 },
        comment: 'mine',
      },
    ]);
    expect(steel.parameters).toEqual([
      {
        kind: 'input',
        scope: 'process',
        name: 'loss',
        value: 0.1,
        hidden: false,
        uncertainty: { distribution: 'uniform', min: 0, max: 1 },
      },
    ]);

    const burn = ps[2]!;
    expect(burn.products).toEqual([]);
    expect(burn.wasteOutput).toMatchObject({
      kind: 'treatment',
      name: 'Waste A',
      wasteType: 'Plastics',
    });

    const file = records.find((r) => r.type === 'parameters');
    expect(file).toMatchObject({
      parameters: [
        { kind: 'input', scope: 'project', name: 'k', value: 2, hidden: true },
        { kind: 'calculated', scope: 'database', name: 'd', expression: 'k*2' },
      ],
    });

    expect(summary).toMatchObject({
      format: 'process-template',
      frontEnd: 'excel',
      kind: 'processes',
      project: 'My plant',
      counts: { process: 3, parameters: 2 },
    });
    const codes = summary.diagnostics.map((d) => [d.code, d.severity]);
    expect(codes).toEqual(
      expect.arrayContaining([
        ['unexpected-row', 'warning'], // Nope, extra waste output, Ghost
        ['bad-number', 'error'], // blank elementary amount
      ]),
    );
    expect(summary.diagnosticCounts['unexpected-row']).toBe(3);
    for (const d of summary.diagnostics) {
      expect(d.row).toBeGreaterThan(1);
      expect(d.item).toBeTruthy();
    }
  });

  it('uses 100 for a single product, warns and uses 0 for several with blank allocation', async () => {
    const p = save([
      filled(P.processes, [
        { Process: 'Multi', 'Category type': 'Processing', Type: 'Unit process' },
      ]),
      filled(P.products, [
        { Process: 'Multi', 'Product name': 'A', Amount: 1, Unit: 'kg', 'Allocation %': 60 },
        { Process: 'Multi', 'Product name': 'B', Amount: 1, Unit: 'kg' },
      ]),
      filled(P.technosphere, []),
    ]);
    const { records, summary } = await run(processTemplateImporter, p);
    expect(processes(records)[0]!.products.map((x) => x.allocation)).toEqual([60, 0]);
    expect(summary.diagnosticCounts['bad-number']).toBe(1);
  });

  it('reports bad-header for a missing required column and for a missing Processes sheet', async () => {
    const noCol = save([
      {
        name: 'Processes',
        rows: [
          ['Process', 'Type'],
          ['A', 'System'],
        ],
      },
      filled(P.technosphere, []),
    ]);
    const a = await run(processTemplateImporter, noCol);
    expect(a.records).toEqual([]);
    expect(a.summary.diagnosticCounts['bad-header']).toBeGreaterThan(0);
    expect(a.summary.diagnostics[0]).toMatchObject({
      severity: 'error',
      code: 'bad-header',
      row: 1,
    });

    const noSheet = save([filled(P.technosphere, [])]);
    const b = await run(processTemplateImporter, noSheet);
    expect(b.summary.diagnosticCounts['bad-header']).toBe(1);
  });

  it('ignores empty rows and an input parameter with an expression is an error', async () => {
    const p = save([
      filled(P.processes, [{}, { Process: 'A', 'Category type': 'Energy', Type: 'Unit process' }]),
      filled(P.products, [{}, { Process: 'A', 'Product name': 'E', Amount: 1, Unit: 'MJ' }]),
      filled(P.technosphere, []),
      filled(P.parameters, [
        { Scope: 'Project', Kind: 'Input', Name: 'q', 'Value or expression': 'a+b' },
      ]),
    ]);
    const { records, summary } = await run(processTemplateImporter, p);
    expect(processes(records)).toHaveLength(1);
    expect(records.some((r) => r.type === 'parameters')).toBe(false);
    expect(summary.diagnosticCounts['bad-number']).toBe(1);
    expect(summary.diagnostics[0]).toMatchObject({ row: 2, item: 'Parameters / q' });
  });
});

describe('CF template import', () => {
  it('builds one method with categories, factors, damage and NW sets', async () => {
    const p = save(
      [
        filled(C.method, [
          {
            Name: 'M',
            Version: '1.0',
            Comment: 'hi',
            'Use damage assessment': 'Yes',
            'Use normalization': 'Yes',
            'Use weighting': 'No',
            'Use addition': 'Yes',
            'Weighting unit': 'Pt',
          },
        ]),
        filled(C.impactCategories, [{ 'Impact category': 'GW', Unit: 'kg CO2 eq' }]),
        filled(C.factors, [
          {
            'Impact category': 'GW',
            Compartment: 'Air',
            'Sub-compartment': '(unspecified)',
            Substance: 'CO2',
            CAS: '124-38-9',
            Factor: 1,
            'Unit (per)': 'kg',
          },
          {
            'Impact category': 'GW',
            Compartment: 'Emissions to air',
            'Sub-compartment': '',
            Substance: 'CH4',
            Factor: 28,
            'Unit (per)': 'kg',
          },
          {
            'Impact category': 'Other',
            Compartment: 'Water',
            'Sub-compartment': 'river',
            Substance: 'Zn',
            Factor: 'abc',
            'Unit (per)': 'kg',
          },
          {
            'Impact category': 'Late',
            Compartment: 'Soil',
            Substance: 'Zn',
            Factor: 2,
            'Unit (per)': 'g',
          },
        ]),
        filled(C.damageCategories, [
          { 'Damage category': 'HH', Unit: 'DALY', 'Impact category': 'GW', Factor: 0.5 },
        ]),
        filled(C.nwSets, [
          {
            'Set name': 'S',
            Level: 'Damage',
            Category: 'HH',
            'Normalization multiplier': 0.25,
            'Weighting factor': 10,
          },
          { 'Set name': 'S2', Level: 'impact', Category: 'GW', 'Weighting factor': 3 },
        ]),
      ],
      'cf.xlsx',
    );
    const { records, summary } = await run(cfTemplateImporter, p);
    expect(records).toHaveLength(1);
    const m = (records[0] as { type: 'method'; method: Method }).method;
    expect(m).toMatchObject({
      name: 'M',
      version: '1.0',
      comment: 'hi',
      useDamage: true,
      useNormalization: true,
      useWeighting: false,
      useAddition: true,
      weightingUnit: 'Pt',
    });
    expect(m.impactCategories.map((c) => [c.name, c.unit, c.factors.length])).toEqual([
      ['GW', 'kg CO2 eq', 2],
      ['Late', '', 1],
    ]);
    expect(m.impactCategories[0]!.factors[1]).toEqual({
      compartment: 'air',
      subCompartment: '(unspecified)',
      substance: 'CH4',
      value: 28,
      unit: 'kg',
    });
    expect(m.impactCategories[0]!.factors[0]).toMatchObject({ cas: '124-38-9' });
    expect(m.damageCategories).toEqual([
      { name: 'HH', unit: 'DALY', factors: [{ impactCategory: 'GW', factor: 0.5 }] },
    ]);
    expect(m.nwSets).toEqual([
      {
        name: 'S',
        level: 'damage',
        normalization: [{ category: 'HH', value: 0.25 }],
        weighting: [{ category: 'HH', value: 10 }],
      },
      { name: 'S2', level: 'impact', normalization: [], weighting: [{ category: 'GW', value: 3 }] },
    ]);
    expect(summary).toMatchObject({
      format: 'cf-template',
      kind: 'method',
      project: 'cf',
      counts: { method: 1 },
    });
    expect(summary.diagnosticCounts).toMatchObject({ 'bad-number': 1, 'unresolved-ref': 1 });
    // "S2" is an impact-level set in a method that uses damage: stored, but it counts for nothing.
    expect(
      summary.diagnostics.filter((d) => d.item?.startsWith('NW sets')).map((d) => d.message),
    ).toEqual([
      'Set "S2" is marked Impact, but this method uses damage assessment, so its sets apply to damage categories. None of the names in the set is one, so the whole set counts as 0',
    ]);
  });

  describe('NW sets that would not count as written', () => {
    const nw = (
      category: string,
      normalization?: XlsxCell,
      weighting?: XlsxCell,
      more?: Cells,
    ) => ({
      'Set name': 'S',
      Category: category,
      ...(normalization !== undefined && { 'Normalization multiplier': normalization }),
      ...(weighting !== undefined && { 'Weighting factor': weighting }),
      ...more,
    });
    /** A method with damage categories Human health, Ecosystems and Resources. */
    async function load(rows: Cells[], method: Cells = {}) {
      const p = save([
        filled(C.method, [
          {
            Name: 'M',
            'Use damage assessment': 'Yes',
            'Use normalization': 'Yes',
            'Use weighting': 'Yes',
            'Use addition': 'Yes',
            ...method,
          },
        ]),
        filled(C.impactCategories, [{ 'Impact category': 'GW', Unit: 'kg' }]),
        filled(C.factors, []),
        filled(
          C.damageCategories,
          ['Human health', 'Ecosystems', 'Resources'].map((d) => ({
            'Damage category': d,
            Unit: 'x',
            'Impact category': 'GW',
            Factor: 1,
          })),
        ),
        filled(C.nwSets, rows),
      ]);
      const { records, summary } = await run(cfTemplateImporter, p);
      return {
        method: (records[0] as { type: 'method'; method: Method }).method,
        warnings: summary.diagnostics.map((d) => [d.code, d.row, d.message]),
        severities: new Set(summary.diagnostics.map((d) => d.severity)),
      };
    }
    const OK = [nw('Ecosystems', 2, 20), nw('Resources', 3, 30)];

    it('says nothing about a full set, also with a 0 on purpose or other capitals', async () => {
      const { warnings } = await load([nw('human HEALTH', 1, 0), ...OK]);
      expect(warnings).toEqual([]);
    });

    it('accepts normalisation and weighting on separate rows', async () => {
      const { warnings } = await load([
        nw('Human health', 1),
        nw('Human health', undefined, 10),
        ...OK,
      ]);
      expect(warnings).toEqual([]);
    });

    it('names a mistyped category, suggests the missing one and stores it as written', async () => {
      const { method, warnings, severities } = await load([nw('Human Heath', 1, 10), ...OK]);
      expect(warnings).toEqual([
        [
          'unresolved-ref',
          2,
          '"Human Heath" is not a damage category of this method, so its values don\'t count; did you mean "Human health"?',
        ],
        [
          'bad-value',
          2,
          'No "Normalization multiplier" for "Human health": counted as 0. Enter 0 if that is intended',
        ],
        [
          'bad-value',
          2,
          'No "Weighting factor" for "Human health": counted as 0. Enter 0 if that is intended',
        ],
      ]);
      expect([...severities]).toEqual(['warning']);
      expect(method.nwSets[0]!.weighting[0]).toEqual({ category: 'Human Heath', value: 10 });
    });

    it('suggests by spelling when several names are wrong, and nothing when it cannot tell', async () => {
      const { warnings } = await load([nw('Human-health', 1), nw('Eco', 2), nw('Resources', 3)], {
        'Use weighting': 'No',
      });
      expect(warnings.filter((w) => w[0] === 'unresolved-ref').map((w) => w[2])).toEqual([
        '"Human-health" is not a damage category of this method, so its values don\'t count; did you mean "Human health"?',
        '"Eco" is not a damage category of this method, so its values don\'t count',
      ]);
    });

    it('asks only for the steps the method uses', async () => {
      const rows = [nw('Human health', undefined, 10), nw('Ecosystems', undefined, 20)];
      const { warnings } = await load(rows, { 'Use normalization': 'No' });
      expect(warnings).toEqual([
        [
          'bad-value',
          2,
          'No "Weighting factor" for "Resources": counted as 0. Enter 0 if that is intended',
        ],
      ]);
    });

    it('checks impact categories when the method has no damage step', async () => {
      const { warnings } = await load([nw('GW', 1, 1, { Level: 'Damage' })], {
        'Use damage assessment': 'No',
      });
      expect(warnings).toEqual([
        [
          'bad-value',
          2,
          'Set "S" is marked Damage, but this method doesn\'t use damage assessment, so its sets apply to impact categories. Only names that match an impact category count',
        ],
      ]);
    });

    it('reports a second value of the same category, which is ignored', async () => {
      const { warnings } = await load([nw('Human health', 1, 10), ...OK, nw('human health', 9)]);
      expect(warnings).toEqual([
        [
          'unexpected-row',
          5,
          '"human health" already has a value in this set (Normalization multiplier); the first one counts',
        ],
      ]);
    });

    it('does not report a value that is not a number as missing too', async () => {
      const { warnings } = await load([nw('Human health', 'abc', 10), ...OK]);
      expect(warnings).toEqual([
        ['bad-number', 2, 'Normalization multiplier "abc" is not a number'],
      ]);
    });

    it('warns about a Use cell that is neither Yes, No nor blank', async () => {
      const { method, warnings } = await load([nw('Human health', 1, 10), ...OK], {
        'Use weighting': 'TRUE',
        'Use addition': '',
      });
      expect(warnings).toEqual([
        ['bad-value', 2, '"Use weighting" is "TRUE", which is read as No. Enter Yes or No'],
      ]);
      expect(method).toMatchObject({ useWeighting: false, useAddition: false });
    });
  });

  it('reports bad-header when a required column is missing', async () => {
    const p = save([
      filled(C.method, [{ Name: 'M' }]),
      { name: 'Factors', rows: [['Impact category', 'Substance']] },
    ]);
    const { records, summary } = await run(cfTemplateImporter, p);
    expect(summary.diagnosticCounts['bad-header']).toBe(1);
    expect(records.length).toBe(1); // the method still imports, without factors
  });
});

describe('round trip: fill templates, import, calculate', () => {
  const unit = (name: string, factor: number, referenceUnit: string, quantity: string): Unit => ({
    name,
    factor,
    referenceUnit,
    quantity,
    metric: true,
    calculate: true,
    edit: false,
  });
  const units = createUnitTable([unit('kg', 1, 'kg', 'Mass'), unit('Pt', 1, 'Pt', 'Indicator')]);

  it('reproduces hand-computed characterisation, damage, normalisation, weighting and score', async () => {
    const proc = save(
      [
        filled(P.processes, [
          {
            Process: 'Widget production',
            'Category type': 'Processing',
            Type: 'Unit process',
            Infrastructure: 'No',
          },
          {
            Process: 'Steel production',
            'Category type': 'Material',
            Type: 'Unit process',
            Infrastructure: 'No',
          },
        ]),
        filled(P.products, [
          { Process: 'Widget production', 'Product name': 'Widget', Amount: 2, Unit: 'kg' },
          { Process: 'Steel production', 'Product name': 'Steel', Amount: 1, Unit: 'kg' },
        ]),
        filled(P.technosphere, [
          {
            Process: 'Widget production',
            Section: 'Materials/fuels',
            'Provider product name': 'Steel',
            Amount: 'k*3',
            Unit: 'kg',
          },
        ]),
        filled(P.elementary, [
          {
            Process: 'Widget production',
            Compartment: 'Air',
            Substance: 'CO2',
            Amount: 'm',
            Unit: 'kg',
          },
          {
            Process: 'Steel production',
            Compartment: 'Air',
            Substance: 'CH4',
            Amount: 0.5,
            Unit: 'kg',
          },
        ]),
        filled(P.parameters, [
          { Scope: 'Project', Kind: 'Input', Name: 'k', 'Value or expression': 2 },
          {
            Scope: 'Process',
            Process: 'Widget production',
            Kind: 'Calculated',
            Name: 'm',
            'Value or expression': 'k*2',
          },
        ]),
      ],
      'plant.xlsx',
    );
    const cf = save(
      [
        filled(C.method, [
          {
            Name: 'Round trip',
            'Use damage assessment': 'Yes',
            'Use normalization': 'Yes',
            'Use weighting': 'Yes',
            'Use addition': 'Yes',
            'Weighting unit': 'Pt',
          },
        ]),
        filled(C.impactCategories, [{ 'Impact category': 'GW', Unit: 'kg CO2 eq' }]),
        filled(C.factors, [
          {
            'Impact category': 'GW',
            Compartment: 'Air',
            Substance: 'CO2',
            Factor: 1,
            'Unit (per)': 'kg',
          },
          {
            'Impact category': 'GW',
            Compartment: 'Air',
            Substance: 'CH4',
            Factor: 28,
            'Unit (per)': 'kg',
          },
        ]),
        filled(C.damageCategories, [
          { 'Damage category': 'HH', Unit: 'DALY', 'Impact category': 'GW', Factor: 0.5 },
        ]),
        filled(C.nwSets, [
          {
            'Set name': 'Set',
            Level: 'Damage',
            Category: 'HH',
            'Normalization multiplier': 0.25,
            'Weighting factor': 10,
          },
        ]),
      ],
      'cf.xlsx',
    );

    const a = await run(processTemplateImporter, proc);
    const b = await run(cfTemplateImporter, cf);
    expect(a.summary.diagnostics).toEqual([]);
    expect(b.summary.diagnostics).toEqual([]);
    const method = (b.records[0] as { type: 'method'; method: Method }).method;
    const model = modelFromRecords(units, [{ library: 'FG', records: a.records }]);
    const setup: CalculationSetup = {
      name: 'S',
      calculation: 'analyze',
      method: { method: 'Round trip', nwSet: 'Set' },
      products: [{ amount: 1, unit: 'kg', product: 'Widget', project: 'FG' }],
      perSubCompartment: false,
      excludeInfrastructure: false,
      excludeLongTerm: false,
      chartOptions: {},
    };
    const result = calculate(model, setup, method);
    const impacts = result.columns[0]!.impacts!;

    // 1 kg Widget = 0.5 of the process: CO2 = m/2 = 2 kg; Steel = 3k/2 = 3 kg, CH4 = 1.5 kg.
    const gw = 2 * 1 + 1.5 * 28;
    const close = (x: number | undefined, y: number) => {
      expect(x).toBeDefined();
      expect(Math.abs((x as number) - y)).toBeLessThan(1e-12);
    };
    close(impacts.characterization[0], gw);
    close(impacts.damage?.[0], gw * 0.5);
    close(impacts.normalization?.[0], gw * 0.5 * 0.25);
    close(impacts.weighting?.[0], gw * 0.5 * 0.25 * 10);
    close(impacts.singleScore, gw * 0.5 * 0.25 * 10);
  });
});

describe('unit check through the registry', () => {
  const unit = (name: string, factor: number, referenceUnit: string, quantity: string): Unit => ({
    name,
    factor,
    referenceUnit,
    quantity,
    metric: true,
    calculate: true,
    edit: false,
  });
  const units = createUnitTable([unit('kg', 1, 'kg', 'Mass')]);
  const book = (productUnit: string, cfUnit: string) => ({
    proc: save(
      [
        filled(P.processes, [
          { Process: 'Steel production', 'Category type': 'Material', Type: 'Unit process' },
        ]),
        filled(P.products, [
          { Process: 'Steel production', 'Product name': 'Steel', Amount: 1, Unit: productUnit },
        ]),
      ],
      `p-${productUnit}.xlsx`,
    ),
    cf: save(
      [
        filled(C.method, [{ Name: 'Units' }]),
        filled(C.impactCategories, [{ 'Impact category': 'GW', Unit: 'kg CO2 eq' }]),
        filled(C.factors, [
          {
            'Impact category': 'GW',
            Compartment: 'Air',
            Substance: 'CO2',
            Factor: 1,
            'Unit (per)': cfUnit,
          },
        ]),
      ],
      `cf-${cfUnit}.xlsx`,
    ),
  });
  const runWithUnits = async (format: 'process-template' | 'cf-template', path: string) =>
    importerFor(format).import(path, { onRecord: () => undefined, units });

  it('warns about a unit the Units table lacks, with the case-only suggestion', async () => {
    const { proc, cf } = book('Kg', 'Kg');
    for (const [format, path, item] of [
      ['process-template', proc, 'Steel production'],
      ['cf-template', cf, 'Units / GW'],
    ] as const) {
      const s = await runWithUnits(format, path);
      expect(s.diagnostics.filter((d) => d.code === 'unknown-unit')).toEqual([
        expect.objectContaining({ severity: 'warning', item }),
      ]);
      expect(s.diagnostics.find((d) => d.code === 'unknown-unit')?.message).toContain(
        'did you mean "kg"?',
      );
    }
  });

  it('says nothing about units the table has', async () => {
    const { proc, cf } = book('kg', 'kg');
    for (const [format, path] of [
      ['process-template', proc],
      ['cf-template', cf],
    ] as const) {
      expect((await runWithUnits(format, path)).diagnosticCounts['unknown-unit']).toBeUndefined();
    }
  });
});
