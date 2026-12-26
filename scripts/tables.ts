/** Prints result tables and diagnostics for the command-line scripts. */
import {
  processContributionTable,
  resultTables,
  type EngineDiagnostic,
  type SetupResult,
} from '../src/core/engine';
import type { ResultTable } from '../src/core/model';

export const TABLES = [
  'inventory',
  'characterization',
  'damage',
  'normalization',
  'weighting',
  'contribution',
] as const;
export type TableName = (typeof TABLES)[number];

/** The named tables of a result; undefined for a table that the result doesn't have. */
export function chooseTables(
  r: SetupResult,
  names: readonly TableName[],
): [TableName, ResultTable | undefined][] {
  const tables = resultTables(r);
  return names.map((t) => [
    t,
    t === 'contribution' ? (r.method ? processContributionTable(r) : undefined) : tables[t],
  ]);
}

const num = (v: number) => (v === 0 ? '0' : Number(v.toPrecision(8)).toString());

export function printTable(name: string, t: ResultTable, limit: number): void {
  console.log(`\n== ${name} (${t.header.indicator}) ==`);
  t.valueColumns.forEach((c, i) => console.log(`  [${i + 1}] ${c}`));
  const rows = t.rows.slice(0, limit);
  const head = [...t.keyColumns, 'Unit', ...t.valueColumns.map((_, i) => `[${i + 1}]`)];
  const body = rows.map((r) => [...r.key, r.unit, ...r.values.map(num)]);
  const widths = head.map((h, c) =>
    Math.min(60, Math.max(h.length, ...body.map((b) => (b[c] ?? '').length))),
  );
  const fmt = (cells: string[]) =>
    cells
      .map((s, c) =>
        s.length > widths[c]! ? s.slice(0, widths[c]! - 1) + '…' : s.padEnd(widths[c]!),
      )
      .join('  ');
  console.log(fmt(head));
  for (const b of body) console.log(fmt(b));
  if (t.rows.length > rows.length)
    console.log(`  … ${t.rows.length - rows.length} more rows (--limit)`);
}

export function printDiagnostics(diags: readonly EngineDiagnostic[]): void {
  const byCode = new Map<string, EngineDiagnostic[]>();
  for (const d of diags) byCode.set(d.code, [...(byCode.get(d.code) ?? []), d]);
  if (byCode.size === 0) return console.log('Diagnostics: none');
  console.log('Diagnostics:');
  for (const [code, list] of byCode) {
    console.log(`  ${code} (${list[0]!.severity}) × ${list.length}`);
    for (const d of list.slice(0, 3)) console.log(`    ${d.item ? `${d.item}: ` : ''}${d.message}`);
  }
}

/** One line with the single score per column, when the method adds its weighted results up. */
export function printSingleScore(r: SetupResult): void {
  if (r.columns.some((c) => c.impacts?.singleScore === undefined)) return;
  const weighting = resultTables(r).weighting;
  const total = weighting?.rows[0];
  if (!weighting || !total) return;
  console.log(
    `Single score: ${weighting.valueColumns.map((c, i) => `${c} = ${num(total.values[i]!)} ${total.unit}`).join('; ')}`,
  );
}
