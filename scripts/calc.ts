/**
 * Runs a calculation setup from a SQLite database and prints its result tables.
 *
 *   npm run calc -- <setup> --db <path> [--libraries <a,b,…>] [--table <name>] [--limit <n>] [--json]
 *
 * The database is one of the app's, or the demo database (`npm run demo-db`). By default the model
 * holds the libraries the app would use: the setup's projects, then the libraries each project lists.
 * Flows are used as they are stored; the app also maps them to the method's flows.
 *
 * Tables: inventory, characterization, damage, normalization, weighting, contribution, all
 * (default: every impact table; inventory and contribution only when named or with `all`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { calculateSetup, EngineError } from '../src/core/engine';
import { DatabaseService } from '../src/main/services/database';
import {
  defaultLibraries,
  findMethod,
  findSetup,
  loadModel,
} from '../src/main/services/model-loader';
import {
  chooseTables,
  printDiagnostics,
  printSingleScore,
  printTable,
  TABLES,
  type TableName,
} from './tables';

function usage(): never {
  console.error(
    'Usage: npm run calc -- <setup> --db <path> [--libraries <a,b>] [--table <name|all>] [--limit <n>] [--json]',
  );
  process.exit(2);
}

function parseArgs(argv: string[]) {
  let setup: string | undefined;
  let db: string | undefined;
  let libraries: string[] | undefined;
  let tables: TableName[] = ['characterization', 'damage', 'normalization', 'weighting'];
  let limit = 25;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db') db = argv[++i] ?? usage();
    else if (a === '--libraries')
      libraries = (argv[++i] ?? usage())
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    else if (a === '--table') {
      const t = argv[++i] ?? usage();
      if (t === 'all') tables = [...TABLES];
      else if ((TABLES as readonly string[]).includes(t)) tables = [t as TableName];
      else usage();
    } else if (a === '--limit') limit = Number(argv[++i] ?? usage());
    else if (a === '--json') json = true;
    else if (a?.startsWith('--')) usage();
    else setup = a;
  }
  if (!setup || !db || !Number.isFinite(limit)) usage();
  return { setup, db, libraries, tables, limit, json };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const dbPath = path.resolve(args.db);
  if (!fs.existsSync(dbPath)) throw new Error(`No database at ${dbPath}`);
  const svc = DatabaseService.open(dbPath);
  try {
    const found = findSetup(svc.db, args.setup);
    if (!found) throw new Error(`No calculation setup named "${args.setup}"`);
    const { setup } = found;
    const libraries = args.libraries ?? defaultLibraries(svc.db, setup);
    const method = setup.method && findMethod(svc.db, setup.method.method, setup.method.library);
    const model = loadModel(svc.db, libraries);
    const t0 = performance.now();
    const r = calculateSetup(model, setup, method);
    const ms = performance.now() - t0;

    const chosen = chooseTables(r, args.tables);
    if (args.json) {
      console.log(JSON.stringify(Object.fromEntries(chosen.filter(([, t]) => t)), null, 2));
      return;
    }
    console.log(
      `Setup:       ${setup.name} (${setup.calculation === 'analyze' ? 'Analyze' : 'Compare'})`,
    );
    console.log(
      `Products:    ${setup.products.map((p) => `${p.amount} ${p.unit} ${p.product}`).join('; ')}`,
    );
    console.log(
      `Method:      ${setup.method ? `${setup.method.method} / ${setup.method.nwSet ?? '-'}` : '(none)'}`,
    );
    console.log(`Libraries:   ${libraries.join(', ')}`);
    console.log(
      `System:      ${r.system.activities.length} activities, ${r.system.flows.length} flows (${ms.toFixed(0)} ms)`,
    );
    printSingleScore(r);
    printDiagnostics(r.diagnostics);
    for (const [name, t] of chosen) {
      if (t) printTable(name, t, args.limit);
      else console.log(`\n== ${name}: not available for this setup ==`);
    }
  } finally {
    svc.close();
  }
}

try {
  main();
} catch (err: unknown) {
  if (err instanceof EngineError) {
    console.error(err.message);
    printDiagnostics(err.diagnostics);
  } else console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
