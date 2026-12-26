/**
 * Calculates a model from a JSON file with the engine alone: no database, no app.
 *
 *   npm run engine -- <model.json> --product <name> [--product <name> …] [--amount <n>] [--unit <u>]
 *     [--method <method.json>] [--nw-set <name>] [--exclude-long-term] [--exclude-infrastructure]
 *     [--per-sub-compartment] [--table <name|all>] [--limit <n>] [--json]
 *
 * One product is analysed: a column for the total, then one per direct input. Several products are
 * compared, one column each. Without `--unit` the product's own unit is used, without `--nw-set`
 * the method's first normalisation-weighting set.
 *
 * Tables: inventory, characterization, damage, normalization, weighting, contribution, all
 * (default: every table except contribution).
 */
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { calculateSetup, EngineError, type LcaModel } from '../src/core/engine';
import { readJsonMethod, readJsonModel } from '../src/core/io/json-model';
import type { CalculationSetup } from '../src/core/model';
import {
  chooseTables,
  printDiagnostics,
  printSingleScore,
  printTable,
  TABLES,
  type TableName,
} from './tables';

const USAGE = `Usage: npm run engine -- <model.json> --product <name> [--product <name> ...] [--amount <n>]
  [--unit <unit>] [--method <method.json>] [--nw-set <name>] [--exclude-long-term]
  [--exclude-infrastructure] [--per-sub-compartment] [--table <name|all>] [--limit <n>] [--json]

Example: npm run engine -- examples/bracket.json --product Bracket --method examples/method.json`;

class UsageError extends Error {}

interface Output {
  readonly name: string;
  readonly unit: string;
  readonly library: string;
}

/** Every product, waste treatment and product stage that can be calculated. */
function outputs(model: LcaModel): Output[] {
  return model.libraries.flatMap((l) =>
    [
      ...l.processes.flatMap((p) => [...p.products, ...(p.wasteOutput ? [p.wasteOutput] : [])]),
      ...l.stages.flatMap((s) => s.products),
    ].map(({ name, unit }) => ({ name, unit, library: l.name })),
  );
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`Can't read ${file}: ${e instanceof Error ? e.message : String(e)}`, {
      cause: e,
    });
  }
}

function numberOf(text: string | undefined, option: string, fallback: number): number {
  if (text === undefined) return fallback;
  const n = Number(text);
  if (text.trim() === '' || !Number.isFinite(n)) {
    throw new UsageError(`--${option} needs a number, not "${text}"`);
  }
  return n;
}

function tablesOf(names: readonly string[] | undefined): TableName[] {
  if (!names) return TABLES.filter((t) => t !== 'contribution');
  if (names.includes('all')) return [...TABLES];
  const unknown = names.find((n) => !(TABLES as readonly string[]).includes(n));
  if (unknown !== undefined) {
    throw new UsageError(`Unknown table "${unknown}". Tables: ${TABLES.join(', ')}, all`);
  }
  return TABLES.filter((t) => names.includes(t));
}

function options() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        product: { type: 'string', multiple: true },
        amount: { type: 'string' },
        unit: { type: 'string' },
        method: { type: 'string' },
        'nw-set': { type: 'string' },
        'exclude-long-term': { type: 'boolean', default: false },
        'exclude-infrastructure': { type: 'boolean', default: false },
        'per-sub-compartment': { type: 'boolean', default: false },
        table: { type: 'string', multiple: true },
        limit: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
    });
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e));
  }
}

function main(): void {
  const { values: o, positionals } = options();
  const [file] = positionals;
  if (file === undefined || positionals.length > 1) throw new UsageError('Name one model file');
  const tables = tablesOf(o.table);
  const limit = numberOf(o.limit, 'limit', 25);
  const amount = numberOf(o.amount, 'amount', 1);

  const model = readJsonModel(readJson(file));
  const available = outputs(model);
  if (!o.product) {
    const names = available.map((p) => `  ${p.name} (${p.unit})`).join('\n');
    throw new UsageError(`Choose a product with --product. ${file} has:\n${names}`);
  }
  const products = o.product.map((name) => {
    const found = available.find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (!found) throw new Error(`${file} has no product "${name}"`);
    return { amount, unit: o.unit ?? found.unit, product: found.name, project: found.library };
  });
  const method = o.method === undefined ? undefined : readJsonMethod(readJson(o.method));
  const nwSet = o['nw-set'] ?? method?.nwSets[0]?.name;
  const setup: CalculationSetup = {
    name: products.map((p) => p.product).join(', '),
    calculation: products.length > 1 ? 'compare' : 'analyze',
    products,
    ...(method && { method: { method: method.name, ...(nwSet !== undefined && { nwSet }) } }),
    perSubCompartment: o['per-sub-compartment'],
    excludeInfrastructure: o['exclude-infrastructure'],
    excludeLongTerm: o['exclude-long-term'],
    chartOptions: {},
  };

  const r = calculateSetup(model, setup, method);
  const chosen = chooseTables(r, tables);
  if (o.json) {
    const present = chosen.filter(([, t]) => t);
    console.log(
      JSON.stringify({ ...Object.fromEntries(present), diagnostics: r.diagnostics }, null, 2),
    );
    return;
  }
  console.log(
    `${products.length > 1 ? 'Compare' : 'Analyze'}: ${products.map((p) => `${p.amount} ${p.unit} ${p.product}`).join('; ')}`,
  );
  if (method) console.log(`Method: ${method.name}${nwSet === undefined ? '' : ` / ${nwSet}`}`);
  printSingleScore(r);
  printDiagnostics(r.diagnostics);
  for (const [name, t] of chosen) {
    if (t) printTable(name, t, limit);
    else if (o.table?.includes(name)) console.log(`\n== ${name}: not available here ==`);
  }
}

try {
  main();
} catch (err: unknown) {
  console.error(err instanceof Error ? err.message : err);
  if (err instanceof UsageError) console.error(`\n${USAGE}`);
  if (err instanceof EngineError) printDiagnostics(err.diagnostics);
  process.exit(err instanceof UsageError ? 2 : 1);
}
