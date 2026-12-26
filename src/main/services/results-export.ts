/**
 * Writes result tables to CSV or XLSX (Electron-free; used by the calculation worker).
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeXlsx, type SheetSpec, type XlsxCell } from '../../core/io/xlsx/writer';
import { EXCLUDE_INFRASTRUCTURE, EXCLUDE_LONG_TERM } from '../../core/engine/results';
import type { ResultHeader, ResultTable } from '../../core/model';

export interface NamedTable {
  /** Sheet name (XLSX) or file-name suffix (CSV), e.g. `Inventory`, `Characterization`. */
  readonly name: string;
  readonly table: ResultTable;
}

/** Excel sheet names: at most 31 characters, none of `[]:*?/\`, unique ignoring case. */
function sheetNames(tables: readonly NamedTable[]): string[] {
  const used = new Set<string>();
  return tables.map((t, i) => {
    const base =
      t.name
        .replace(/[[\]:*?/\\]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim() || `Sheet ${i + 1}`;
    let name = base.slice(0, 31);
    for (let n = 2; used.has(name.toLowerCase()); n++) {
      const suffix = ` (${n})`;
      name = base.slice(0, 31 - suffix.length) + suffix;
    }
    used.add(name.toLowerCase());
    return name;
  });
}

/** A table without value columns is a list of names: no Unit column either. */
const isList = (t: ResultTable) => t.valueColumns.length === 0;

function columnHeader(t: ResultTable): string[] {
  return isList(t) ? [...t.keyColumns] : [...t.keyColumns, 'Unit', ...t.valueColumns];
}

function dataRows(t: ResultTable): XlsxCell[][] {
  return t.rows.map((r) => (isList(t) ? [...r.key] : [...r.key, r.unit, ...r.values]));
}

function headerBlock(t: ResultTable): XlsxCell[][] {
  const h = t.header;
  const rows: XlsxCell[][] = [
    ['Calculation', h.calculation === 'compare' ? 'Compare' : 'Analyze'],
    ['Results', h.results],
    ['Indicator', h.indicator],
  ];
  rows.push(...methodRows(h));
  for (const [k, v] of Object.entries(h.fields)) rows.push([k, v]);
  rows.push(...productRows(h), ...setRows(h), ...(isList(t) ? [] : [UNITS_NOTE]));
  return rows;
}

const UNITS_NOTE = ['Note', 'Values are in the reference units of each row.'];

function methodRows({ method: m }: ResultHeader): string[][] {
  if (!m) return [];
  return [
    ['Method', m.nwSet ? `${m.method} (${m.nwSet})` : m.method],
    ...(m.library !== undefined ? [['Method library', m.library]] : []),
  ];
}

function productRows(h: ResultHeader): string[][] {
  return h.products.map((p, i) => [
    h.products.length > 1 ? `Product line ${i + 1}` : 'Product line',
    `${p.amount} ${p.unit} ${p.product} (project ${p.project})`,
  ]);
}

/**
 * The values each column was calculated with: `Parameter set | Local | dist (LC) = 100 | …`.
 * One cell per parameter: a sheet's cell holds 32,767 characters at most.
 */
function setRows(h: ResultHeader): string[][] {
  return (h.parameterSets ?? []).map((s) => ['Parameter set', s.name, ...s.values]);
}

/** What the Info file says once, because it is the same for every table of a calculation. */
const COMMON_FIELDS = [EXCLUDE_INFRASTRUCTURE, EXCLUDE_LONG_TERM];

/**
 * The Info file next to CSV tables: what was calculated, then a line per file with what
 * its values are. The tables themselves keep their column names in the first line.
 */
function infoRows(files: readonly { name: string; table: ResultTable; file: string }[]) {
  const h = files[0]!.table.header;
  const own = (t: ResultTable) =>
    Object.entries(t.header.fields).filter(([k]) => !COMMON_FIELDS.includes(k));
  const labels = [...new Set(files.flatMap((f) => own(f.table).map(([k]) => k)))];
  return [
    ['Calculation', h.calculation === 'compare' ? 'Compare' : 'Analyze'],
    ...productRows(h),
    ...setRows(h),
    ...methodRows(h),
    ...COMMON_FIELDS.flatMap((k) => (h.fields[k] !== undefined ? [[k, h.fields[k]]] : [])),
    UNITS_NOTE,
    [],
    ['File', 'Table', 'Indicator', ...labels],
    ...files.map(({ name, table, file }) => [
      path.basename(file),
      name,
      table.header.indicator,
      ...labels.map((k) => table.header.fields[k] ?? ''),
    ]),
  ];
}

/** One workbook, one sheet per table, each with a header block then the table. */
export function writeResultsXlsx(filePath: string, tables: readonly NamedTable[]): void {
  const names = sheetNames(tables);
  const sheets: SheetSpec[] = tables.map((nt, i) => {
    const head = headerBlock(nt.table);
    const colHeader = columnHeader(nt.table);
    const rows: XlsxCell[][] = [...head, [], colHeader, ...dataRows(nt.table)];
    const widths = [28, ...colHeader.slice(1).map((c) => Math.min(Math.max(c.length + 2, 12), 40))];
    return { name: names[i] ?? `Sheet ${i + 1}`, rows, columnWidths: widths };
  });
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, writeXlsx({ sheets }));
}

function csvField(v: string | number): string {
  // Text that a spreadsheet would run as a formula (names come from imported data) gets a leading
  // apostrophe; numbers are written as numbers.
  const s =
    typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : v.replace(/^([=+\-@])/, "'$1");
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function csvText(rows: readonly (readonly XlsxCell[])[]): string {
  const lines = rows.map((row) => row.map((c) => csvField(c ?? '')).join(','));
  return `${BOM}${lines.join('\r\n')}\r\n`;
}

const BOM = String.fromCharCode(0xfeff);

const fileSafe = (s: string): string => s.replace(/[\\/:*?"<>|]/g, '_').trim() || 'table';

/**
 * One CSV per table. A single table is written to `filePath`; several go next to it as
 * `<stem> <name>.csv`. `<stem> Info.csv` says what they are. Returns the files written, the Info
 * file last.
 */
export function writeResultsCsv(filePath: string, tables: readonly NamedTable[]): string[] {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const stem = path.basename(filePath, path.extname(filePath));
  const beside = (name: string) => path.join(dir, `${stem} ${fileSafe(name)}.csv`);
  const targets = tables.map((nt) => ({
    ...nt,
    file: tables.length === 1 ? filePath : beside(nt.name),
  }));
  const info = beside('Info');
  const files = [...targets.map((t) => t.file), info];
  // The save dialog only confirmed `filePath`; never overwrite the other files silently. Replacing
  // a single table includes the Info file that was written with it.
  const confirmed = tables.length === 1 && fs.existsSync(filePath) ? [filePath, info] : [filePath];
  const existing = files.filter((f) => !confirmed.includes(f) && fs.existsSync(f));
  if (existing.length > 0) {
    throw new Error(
      `${existing.map((f) => path.basename(f)).join(', ')} already exist${existing.length === 1 ? 's' : ''}. Choose another file name.`,
    );
  }
  for (const { table: t, file } of targets) {
    fs.writeFileSync(file, csvText([columnHeader(t), ...dataRows(t)]), 'utf8');
  }
  fs.writeFileSync(info, csvText(infoRows(targets)), 'utf8');
  return files;
}
