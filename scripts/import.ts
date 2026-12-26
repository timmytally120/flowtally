/**
 * Imports any supported file (openLCA JSON-LD, ILCD, EcoSpold, flowtally
 * templates), detected through the importer registry, and prints a diagnostics summary.
 *
 *   npm run import -- <file> [--db <path>] [--library <name>] [--kind project|library]
 *                            [--format <format>] [--replace-database-parameters]
 *
 * Without --db the file is only parsed (records are counted, nothing is stored). With --db it is
 * imported into that SQLite file (created and migrated if needed). A database parameter that exists
 * with another definition is skipped and reported, unless --replace-database-parameters is given.
 */
import path from 'node:path';
import { detectImporter, importerFor } from '../src/core/io/registry';
import { IMPORT_FORMATS, type ImportFormat, type ImportSummary } from '../src/core/model';
import { DatabaseService } from '../src/main/services/database';
import { importIntoDatabase } from '../src/main/services/import-service';

function usage(): never {
  console.error(
    'Usage: npm run import -- <file> [--db <path>] [--library <name>] [--kind project|library]' +
      ` [--format ${IMPORT_FORMATS.join('|')}] [--replace-database-parameters]`,
  );
  process.exit(2);
}

function parseArgs(argv: string[]) {
  let file: string | undefined;
  let db: string | undefined;
  let library: string | undefined;
  let kind: 'project' | 'library' = 'library';
  let format: ImportFormat | undefined;
  let replaceParameters = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db') db = argv[++i] ?? usage();
    else if (a === '--library') library = argv[++i] ?? usage();
    else if (a === '--kind') {
      const k = argv[++i];
      if (k !== 'project' && k !== 'library') usage();
      kind = k;
    } else if (a === '--format') {
      const f = argv[++i] as ImportFormat | undefined;
      if (f === undefined || !IMPORT_FORMATS.includes(f)) usage();
      format = f;
    } else if (a === '--replace-database-parameters') replaceParameters = true;
    else if (a?.startsWith('--')) usage();
    else file = a;
  }
  return { file: file ?? usage(), db, library, kind, format, replaceParameters };
}

export function printSummary(file: string, s: ImportSummary, ms: number): void {
  const lines = [
    `File:        ${file}`,
    `Format:      ${s.format} (${s.frontEnd})${s.kind ? `, ${s.kind}` : ''}`,
    `Package:     ${s.project ?? '?'}`,
  ];
  if (s.details && Object.keys(s.details).length > 0) {
    lines.push(
      `Details:     ${Object.entries(s.details)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ')}`,
    );
  }
  lines.push(
    `Time:        ${(ms / 1000).toFixed(1)} s${s.lastRow > 0 ? `   (${s.lastRow.toLocaleString('en')} rows)` : ''}`,
    `Records:     ${
      Object.entries(s.counts)
        .map(([k, v]) => `${k} ${v?.toLocaleString('en')}`)
        .join(', ') || 'none'
    }`,
    `Truncated:   ${s.truncated ? 'YES' : 'no'}${
      s.incompleteItem ? `   (not imported: ${s.incompleteItem})` : ''
    }`,
  );
  const codes = Object.entries(s.diagnosticCounts);
  lines.push(`Diagnostics: ${codes.length === 0 ? 'none' : ''}`);
  for (const [code, count] of codes) {
    const examples = s.diagnostics.filter((d) => d.code === code).slice(0, 3);
    lines.push(`  ${code} (${examples[0]?.severity ?? ''}) × ${count?.toLocaleString('en')}`);
    for (const d of examples) {
      const where = [d.row !== undefined ? `r${d.row}` : '', d.item ?? '']
        .filter(Boolean)
        .join(' ');
      lines.push(`    ${where ? `${where}: ` : ''}${d.message}`);
    }
  }
  console.log(lines.join('\n'));
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const file = path.resolve(args.file);
  const t0 = performance.now();
  if (args.db) {
    const svc = DatabaseService.open(path.resolve(args.db));
    try {
      const out = await importIntoDatabase(svc.db, file, {
        ...(args.library !== undefined && { library: { name: args.library, kind: args.kind } }),
        ...(args.format !== undefined && { format: args.format }),
        ...(args.replaceParameters && { replaceDatabaseParameters: 'all' as const }),
      });
      printSummary(file, out.summary, performance.now() - t0);
      console.log(
        `Stored:      import #${out.importId}${out.library ? ` into library "${out.library}"` : ''} in ${svc.path}`,
      );
    } finally {
      svc.close();
    }
    return;
  }
  const importer = args.format ? importerFor(args.format) : (await detectImporter(file))?.importer;
  if (!importer) throw new Error(`Unrecognised file format: ${file}`);
  const summary = await importer.import(file, { onRecord: () => {} });
  printSummary(file, summary, performance.now() - t0);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
