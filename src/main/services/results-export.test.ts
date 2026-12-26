import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listSheets, readXlsxRows } from '../../core/io/xlsx';
import type { ResultTable } from '../../core/model';
import { writeResultsCsv, writeResultsXlsx, type NamedTable } from './results-export';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-export-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const table = (indicator: string, value: number): ResultTable => ({
  header: {
    calculation: 'analyze',
    results: 'Impact assessment',
    products: [{ amount: 1, unit: 'p', product: 'Widget', project: 'Demo project' }],
    method: { method: 'Demo method', nwSet: 'Demo NW' },
    indicator,
    fields: {},
  },
  keyColumns: ['Impact category'],
  valueColumns: ['Total', 'Widget'],
  rows: [
    { key: ['Climate, "net"'], unit: 'kg CO2 eq', values: [value, 0.1 + 0.2] },
    { key: ['Acidification'], unit: 'kg SO2 eq', values: [1e-9, -2] },
  ],
});

const tables: NamedTable[] = [
  { name: 'Characterization', table: table('Characterization', 1.5) },
  { name: 'Very long sheet name: more than 31 chars/\\?', table: table('Weighting', 2) },
];

async function rows(file: string, sheetName: string): Promise<string[][]> {
  const out: string[][] = [];
  for await (const r of readXlsxRows(file, { sheetName })) out.push(r);
  return out;
}

describe('writeResultsXlsx', () => {
  it('writes one valid sheet per table with a header block', async () => {
    const file = path.join(dir, 'out.xlsx');
    writeResultsXlsx(file, tables);
    const sheets = await listSheets(file);
    expect(sheets).toHaveLength(2);
    for (const s of sheets) {
      expect(s.name.length).toBeLessThanOrEqual(31);
      expect(s.name).not.toMatch(/[[\]:*?/\\]/);
    }
    expect(sheets[0]?.name).toBe('Characterization');

    const r = await rows(file, 'Characterization');
    expect(r[0]).toEqual(['Calculation', 'Analyze']);
    expect(r[1]).toEqual(['Results', 'Impact assessment']);
    expect(r[2]).toEqual(['Indicator', 'Characterization']);
    expect(r[3]).toEqual(['Method', 'Demo method (Demo NW)']);
    expect(r[4]?.[0]).toBe('Product line');
    expect(r[4]?.[1]).toContain('Widget');
    expect(r[5]?.[1]).toMatch(/reference units/);
    expect(r[6]).toEqual([]);
    expect(r[7]).toEqual(['Impact category', 'Unit', 'Total', 'Widget']);
    expect(r[8]?.slice(0, 2)).toEqual(['Climate, "net"', 'kg CO2 eq']);
    expect(Number(r[8]?.[2])).toBe(1.5);
    expect(Number(r[9]?.[2])).toBe(1e-9);
  });

  it('writes a table without value columns as a list of names', async () => {
    const t: ResultTable = {
      ...table('Materials without waste type', 0),
      keyColumns: ['Material', 'Project', 'Used in'],
      valueColumns: [],
      rows: [{ key: ['PET', 'P', 'Bottle'], unit: '', values: [] }],
    };
    const file = path.join(dir, 'list.xlsx');
    writeResultsXlsx(file, [{ name: 'Materials without waste type', table: t }]);
    const r = await rows(file, 'Materials without waste type');
    expect(r.slice(-3)).toEqual([[], ['Material', 'Project', 'Used in'], ['PET', 'P', 'Bottle']]);
    expect(r.flat()).not.toContain('Note');
  });

  it('writes the header fields after the method', async () => {
    const t = table('Weighting', 1);
    const file = path.join(dir, 'fields.xlsx');
    writeResultsXlsx(file, [
      {
        name: 'Weighting',
        table: { ...t, header: { ...t.header, fields: { 'Per impact category': 'Yes' } } },
      },
    ]);
    const r = await rows(file, 'Weighting');
    expect(r[3]).toEqual(['Method', 'Demo method (Demo NW)']);
    expect(r[4]).toEqual(['Per impact category', 'Yes']);
    expect(r[5]?.[0]).toBe('Product line');
  });

  it('keeps duplicate sheet names apart', async () => {
    const file = path.join(dir, 'dup.xlsx');
    writeResultsXlsx(file, [tables[0]!, tables[0]!]);
    const names = (await listSheets(file)).map((s) => s.name);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(2);
  });
});

describe('writeResultsCsv', () => {
  it('writes a single table to the given path with BOM and quoting', () => {
    const file = path.join(dir, 'one.csv');
    expect(writeResultsCsv(file, [tables[0]!])).toEqual([file, path.join(dir, 'one Info.csv')]);
    const text = fs.readFileSync(file, 'utf8');
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text.slice(1).split('\r\n')).toEqual([
      'Impact category,Unit,Total,Widget',
      '"Climate, ""net""",kg CO2 eq,1.5,0.30000000000000004',
      'Acidification,kg SO2 eq,1e-9,-2',
      '',
    ]);
  });

  it('writes one file per table next to the path', () => {
    const file = path.join(dir, 'res.csv');
    const files = writeResultsCsv(file, tables);
    expect(files).toHaveLength(3);
    expect(path.basename(files[0]!)).toBe('res Characterization.csv');
    for (const f of files) expect(fs.existsSync(f)).toBe(true);
    expect(fs.existsSync(file)).toBe(false);
  });

  // Two views in Pt look alike, so the Info file names each one's indicator and category.
  it('says in an Info file what was calculated and what each file holds', () => {
    const switches = {
      'Exclude infrastructure processes': 'Yes',
      'Exclude long-term emissions': 'No',
    };
    const view = (indicator: string, fields: Record<string, string>): ResultTable => {
      const t = table(indicator, 1);
      const method = { ...t.header.method!, library: 'Demo methods' };
      return { ...t, header: { ...t.header, method, fields: { ...fields, ...switches } } };
    };
    const files = writeResultsCsv(path.join(dir, 'res.csv'), [
      { name: 'Inventory', table: view('Inventory', { 'Per sub-compartment': 'No' }) },
      { name: 'Process contribution', table: view('Weighting', { Category: 'Human health' }) },
    ]);
    expect(path.basename(files.at(-1)!)).toBe('res Info.csv');
    expect(fs.readFileSync(files.at(-1)!, 'utf8').slice(1).split('\r\n')).toEqual([
      'Calculation,Analyze',
      'Product line,1 p Widget (project Demo project)',
      'Method,Demo method (Demo NW)',
      'Method library,Demo methods',
      'Exclude infrastructure processes,Yes',
      'Exclude long-term emissions,No',
      'Note,Values are in the reference units of each row.',
      '',
      'File,Table,Indicator,Per sub-compartment,Category',
      'res Inventory.csv,Inventory,Inventory,No,',
      'res Process contribution.csv,Process contribution,Weighting,,Human health',
      '',
    ]);
  });

  it('refuses before writing anything when the Info file exists', () => {
    const file = path.join(dir, 'one.csv');
    fs.writeFileSync(path.join(dir, 'one Info.csv'), 'keep');
    expect(() => writeResultsCsv(file, [tables[0]!])).toThrow(/one Info.csv already exists/);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('replaces a single table with its Info file, which the save dialog confirmed', () => {
    const file = path.join(dir, 'one.csv');
    writeResultsCsv(file, [tables[0]!]);
    const files = writeResultsCsv(file, [tables[1]!]);
    expect(fs.readFileSync(files[1]!, 'utf8')).toContain('Weighting');
  });

  it('never overwrites per-table files the save dialog did not ask about', () => {
    const file = path.join(dir, 'res.csv');
    fs.writeFileSync(path.join(dir, 'res Characterization.csv'), 'keep');
    expect(() => writeResultsCsv(file, tables)).toThrow(/res Characterization.csv already exists/);
    expect(fs.readFileSync(path.join(dir, 'res Characterization.csv'), 'utf8')).toBe('keep');
  });

  it('neutralises text a spreadsheet would run as a formula', () => {
    const t = table('Characterization', 1);
    const hostile: ResultTable = {
      ...t,
      rows: [{ key: ['=HYPERLINK("x")'], unit: '-kg', values: [-1] }],
    };
    const file = path.join(dir, 'f.csv');
    writeResultsCsv(file, [{ name: 'X', table: hostile }]);
    expect(fs.readFileSync(file, 'utf8').split('\r\n')[1]).toBe(`"'=HYPERLINK(""x"")",'-kg,-1`);
  });
});
