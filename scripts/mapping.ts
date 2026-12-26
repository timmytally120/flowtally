/**
 * Flow-mapping rules.
 *
 *   npm run mapping -- seed-fedefl --db <path> --dir <folder with FEDEFL mapping CSVs>
 *   npm run mapping -- propose --db <path> --library <name>[,<name>…] --method <name> [--method-library <name>]
 *   npm run mapping -- export --db <path> --out <file.csv> [--status accepted|proposed]
 *   npm run mapping -- import-csv --db <path> <file.csv>
 *   npm run mapping -- stats --db <path>
 *
 * `seed-fedefl` loads FEDEFL files as accepted rules (rows with a Verifier) into the FEDEFL list.
 * `propose` runs the matcher (UUID, name, CAS, synonym) for the library flows the method doesn't
 * characterise yet, against the method's CF flows, and stores the matches as proposed rules.
 * Reviewed rules are never overwritten.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  createMatcher,
  describeCf,
  describeExchange,
  descriptorKey,
  parseFedeflMapping,
  proposalToRule,
  toFedeflCsv,
  type FlowDescriptor,
  type MappingRule,
  type RuleStatus,
} from '../src/core/mapping';
import { DatabaseService } from '../src/main/services/database';
import {
  findMethod,
  loadFlowIndex,
  loadMappingSession,
  loadModel,
} from '../src/main/services/model-loader';
import { seedFedeflFiles } from '../src/main/services/mapping-service';
import { countRules, loadRules, loadUnitTable, saveRules } from '../src/main/services/repositories';

function usage(): never {
  console.error(
    [
      'Usage: npm run mapping -- seed-fedefl --db <path> --dir <folder>',
      '       npm run mapping -- propose --db <path> --library <a,b> --method <name> [--method-library <name>]',
      '       npm run mapping -- export --db <path> --out <file.csv> [--status accepted|proposed]',
      '       npm run mapping -- import-csv --db <path> <file.csv>',
      '       npm run mapping -- stats --db <path>',
    ].join('\n'),
  );
  process.exit(2);
}

function parseArgs(argv: string[]) {
  const [command, ...rest] = argv;
  const opts: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a.startsWith('--')) opts[a.slice(2)] = rest[++i] ?? usage();
    else positional.push(a);
  }
  if (!command || !opts.db) usage();
  return { command, opts, positional, db: opts.db };
}

function seedFedefl(svc: DatabaseService, dir: string): void {
  const files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.csv'));
  if (files.length === 0) throw new Error(`No CSV files in ${dir}`);
  const results = seedFedeflFiles(
    svc.db,
    files.map((f) => path.join(dir, f)),
  );
  for (const r of results.files) {
    console.log(
      `${r.file.padEnd(28)} ${(r.inserted + r.updated + r.kept).toLocaleString('en').padStart(7)} rules: ` +
        `${r.inserted} new, ${r.updated} updated, ${r.kept} kept; ${r.skipped} rows skipped`,
    );
  }
}

function propose(
  svc: DatabaseService,
  libraries: string[],
  methodName: string,
  methodLibrary: string | undefined,
): void {
  const method = findMethod(svc.db, methodName, methodLibrary);
  if (!method) throw new Error(`No method named "${methodName}"`);
  const flows = loadFlowIndex(svc.db);
  const units = loadUnitTable(svc.db);
  const session = loadMappingSession(svc.db, method);
  const model = loadModel(svc.db, libraries);

  const targets: FlowDescriptor[] = method.impactCategories.flatMap((c) =>
    c.factors.map((cf) => describeCf(cf, flows)),
  );
  const matcher = createMatcher(targets, units);
  const seen = new Set<string>();
  const proposals: MappingRule[] = [];
  const steps: Record<string, number> = {};
  let open = 0;
  let ambiguous = 0;
  for (const lib of model.libraries) {
    for (const p of lib.processes) {
      for (const ex of p.elementary) {
        const r = session.resolve(ex);
        if (r.outcome !== 'unmapped' && r.outcome !== 'no-cf') continue;
        const src = describeExchange(ex, flows);
        const key = descriptorKey(src);
        if (seen.has(key)) continue;
        seen.add(key);
        open++;
        const m = matcher.match(src);
        if (m.ambiguous) ambiguous++;
        if (!m.proposal || m.proposal.step === 'uuid') continue;
        steps[m.proposal.step] = (steps[m.proposal.step] ?? 0) + 1;
        proposals.push(proposalToRule(src, m.proposal));
      }
    }
  }
  const saved = saveRules(svc.db, proposals);
  console.log(
    `${open} flows not yet characterised by "${method.name}"; proposals: ${proposals.length} ` +
      `(${Object.entries(steps)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ')}); ambiguous ${ambiguous}; ` +
      `stored ${saved.inserted} new, ${saved.updated} updated, ${saved.kept} kept`,
  );
}

function main(): void {
  const { command, opts, positional, db } = parseArgs(process.argv.slice(2));
  const svc = DatabaseService.open(path.resolve(db));
  try {
    switch (command) {
      case 'seed-fedefl': {
        const dir = opts.dir ?? usage();
        if (!existsSync(dir)) throw new Error(`No folder ${dir}`);
        seedFedefl(svc, dir);
        break;
      }
      case 'propose':
        propose(
          svc,
          (opts.library ?? usage()).split(','),
          opts.method ?? usage(),
          opts['method-library'],
        );
        break;
      case 'export': {
        const status = opts.status as RuleStatus | undefined;
        const rules = loadRules(svc.db, status ? { statuses: [status] } : {});
        writeFileSync(opts.out ?? usage(), toFedeflCsv(rules), 'utf8');
        console.log(`Wrote ${rules.length} rules (14 FEDEFL columns) to ${opts.out}`);
        break;
      }
      case 'import-csv': {
        const file = positional[0] ?? usage();
        const { rules, skipped } = parseFedeflMapping(readFileSync(file, 'utf8'), {
          file: path.basename(file),
          origin: 'csv',
        });
        const r = saveRules(svc.db, rules);
        console.log(
          `${r.inserted} new, ${r.updated} updated, ${r.kept} kept; ${skipped.length} skipped`,
        );
        break;
      }
      case 'stats':
        for (const r of countRules(svc.db))
          console.log(`${r.status.padEnd(9)} ${r.origin.padEnd(28)} ${r.n}`);
        break;
      default:
        usage();
    }
  } finally {
    svc.close();
  }
}

try {
  main();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
