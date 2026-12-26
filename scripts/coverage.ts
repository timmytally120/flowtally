/**
 * Coverage of a library's elementary flows by a method, through the stored mapping rules.
 *
 *   npm run coverage -- --db <path> --library <name>[,<name>…] --method <name> [--json] [--top <n>]
 */
import path from 'node:path';
import { coverageReport, type MappingOutcome } from '../src/core/mapping';
import { DatabaseService } from '../src/main/services/database';
import { findMethod, loadMappingSession, loadModel } from '../src/main/services/model-loader';

function usage(): never {
  console.error(
    'Usage: npm run coverage -- --db <path> --library <a,b> --method <name> [--method-library <name>] [--json] [--top <n>]',
  );
  process.exit(2);
}

function parseArgs(argv: string[]) {
  const opts: Record<string, string> = {};
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--json') json = true;
    else if (a.startsWith('--')) opts[a.slice(2)] = argv[++i] ?? usage();
    else usage();
  }
  return {
    db: opts.db ?? usage(),
    libraries: (opts.library ?? usage()).split(','),
    method: opts.method ?? usage(),
    methodLibrary: opts['method-library'],
    top: Number(opts.top ?? 15),
    json,
  };
}

const pct = (x: number) => `${(x * 100).toFixed(1)} %`;

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const svc = DatabaseService.open(path.resolve(args.db));
  try {
    const method = findMethod(svc.db, args.method, args.methodLibrary);
    if (!method) throw new Error(`No method named "${args.method}"`);
    const report = coverageReport(
      loadModel(svc.db, args.libraries),
      loadMappingSession(svc.db, method),
      args.libraries,
    );
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    const lines = [
      `Method:      ${report.method}   (CF flow lists: ${report.methodLists.map((l) => `${l.list} ${l.cfs}`).join(', ')})`,
      `Libraries:   ${report.libraries.join(', ')}   (flow lists: ${report.sourceLists.map((l) => `${l.list} ${l.flows}`).join(', ')})`,
      `Flows:       ${report.total.flows.toLocaleString('en')} distinct, ${report.total.exchanges.toLocaleString('en')} exchanges`,
      '',
      'Outcome      Flows      Exchanges',
    ];
    for (const [o, c] of Object.entries(report.byOutcome) as [
      MappingOutcome,
      { flows: number; exchanges: number },
    ][]) {
      lines.push(
        `${o.padEnd(10)} ${String(c.flows).padStart(7)} ${String(c.exchanges).padStart(14)}`,
      );
    }
    lines.push(
      '',
      `Covered (direct + UUID + accepted rules):  ${pct(report.covered.flows)} of flows, ${pct(report.covered.exchanges)} of exchanges`,
      `Covered including proposed rules:         ${pct(report.coveredWithProposed.flows)} of flows, ${pct(report.coveredWithProposed.exchanges)} of exchanges`,
      '',
      `Most used uncovered flows (top ${args.top}):`,
      ...report.uncovered
        .slice(0, args.top)
        .map(
          (u) => `  ${String(u.occurrences).padStart(5)}× ${u.name} [${u.context}] (${u.outcome})`,
        ),
    );
    console.log(lines.join('\n'));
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
