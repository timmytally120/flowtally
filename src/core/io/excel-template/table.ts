import { basename, extname } from 'node:path';
import { createDiagnosticSink } from '../../model';
import type { Amount, DiagnosticCode, DiagnosticSink, Severity } from '../../model';
import { parseAmount, parseDistribution, parseNumber, parseUncertainty } from '../numbers';
import { listSheets, readXlsxRows } from '../xlsx';
import type { SheetDef } from './definitions';
import type { Uncertainty } from '../../model';

/** Reports diagnostics with a sheet row and an item label. */
export interface Reporter {
  readonly sink: DiagnosticSink;
  report(
    severity: Severity,
    code: DiagnosticCode,
    row: number | undefined,
    message: string,
    item?: string,
  ): void;
}

export function createReporter(maxPerCode?: number): Reporter {
  const sink = createDiagnosticSink(maxPerCode);
  return {
    sink,
    report(severity, code, row, message, item) {
      sink.report({
        severity,
        code,
        message,
        ...(row !== undefined && { row }),
        ...(item !== undefined && { item }),
      });
    },
  };
}

/** One non-empty data row of a sheet, with cells looked up by header name. */
export interface TableRow {
  /** 1-based sheet row. */
  readonly row: number;
  /** The trimmed cell under `column`; `''` when absent or the column is missing. */
  get(column: string): string;
}

export interface Table {
  readonly rows: readonly TableRow[];
  /** Last row number read from the sheet (the header row for an empty sheet). */
  readonly lastRow: number;
}

/** Header comparison key: trimmed, lower case, `²` read as `2`. */
function headerKey(s: string): string {
  return s.trim().toLowerCase().replace(/²/g, '2');
}

/**
 * Reads a sheet into rows keyed by header name (row 1; order-independent, case-insensitive).
 * Reports `bad-header` (error) for each missing required column and returns undefined then.
 * A sheet that is absent is not an error here: callers decide (`sheets` is the workbook's list).
 */
export async function readTable(
  path: string,
  def: SheetDef,
  sheets: ReadonlySet<string>,
  reporter: Reporter,
): Promise<Table | undefined> {
  if (!sheets.has(def.name.toLowerCase())) return undefined;
  const index = new Map<string, number>();
  const rows: TableRow[] = [];
  let n = 0;
  let headerSeen = false;
  for await (const cells of readXlsxRows(path, { sheetName: def.name })) {
    n++;
    if (n === 1) {
      headerSeen = true;
      cells.forEach((c, i) => {
        const k = headerKey(c);
        if (k !== '' && !index.has(k)) index.set(k, i);
      });
      continue;
    }
    if (cells.every((c) => c.trim() === '')) continue;
    const row = n;
    rows.push({
      row,
      get(column) {
        const i = index.get(headerKey(column));
        return i === undefined ? '' : (cells[i] ?? '').trim();
      },
    });
  }
  const missing = def.columns.filter((c) => c.required === true && !index.has(headerKey(c.name)));
  if (!headerSeen || missing.length > 0) {
    const names = (headerSeen ? missing : def.columns.filter((c) => c.required === true))
      .map((c) => `"${c.name}"`)
      .join(', ');
    reporter.report(
      'error',
      'bad-header',
      1,
      `Sheet "${def.name}" is missing required column(s): ${names}`,
      def.name,
    );
    return undefined;
  }
  return { rows, lastRow: n };
}

/** The workbook's sheet names, lower-cased. */
export async function sheetNameSet(path: string): Promise<Set<string>> {
  return new Set((await listSheets(path)).map((s) => s.name.trim().toLowerCase()));
}

/**
 * An amount cell: a number stays a number; other text is a Flowtally expression, with a leading `=`
 * (a formula typed as text) dropped. Blank gives undefined.
 */
export function amountCell(text: string): Amount | undefined {
  const t = text.startsWith('=') ? text.slice(1) : text;
  return parseAmount(t);
}

/** The uncertainty columns of a row (`Distribution`, `SD²`, `Min`, `Max`); undefined if blank. */
export function uncertaintyCells(
  r: TableRow,
  reporter: Reporter,
  item: string,
): Uncertainty | undefined {
  const text = r.get('Distribution');
  if (text === '') return undefined;
  const d = parseDistribution(text);
  if (!d) {
    reporter.report('warning', 'bad-value', r.row, `Unknown distribution "${text}"`, item);
    return undefined;
  }
  const cells = [r.get('SD²'), r.get('Min'), r.get('Max')];
  cells.forEach((c, i) => {
    if (c !== '' && parseNumber(c) === undefined) {
      const label = ['SD²', 'Min', 'Max'][i];
      reporter.report('warning', 'bad-number', r.row, `${label} "${c}" is not a number`, item);
    }
  });
  return parseUncertainty(d, cells);
}

/** `Foo.xlsx` gives `Foo`. */
export function projectName(path: string): string {
  return basename(path, extname(path));
}

/** Optional property for a non-blank string. */
export function opt<K extends string>(key: K, value: string): { [P in K]?: string } {
  return (value === '' ? {} : { [key]: value }) as { [P in K]?: string };
}
