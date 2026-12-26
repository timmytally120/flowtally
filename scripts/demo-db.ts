/**
 * Builds the synthetic demo database (made-up data, safe for CI) and prints the expected single
 * score of the setup "Widget analysis", so a packaged self-test can be checked against it.
 *
 *   npm run demo-db -- <out.db>
 *
 * Refuses to overwrite an existing file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { calculateSetup, resultTables } from '../src/core/engine';
import { DatabaseService } from '../src/main/services/database';
import { findMethod, findSetup, loadModel } from '../src/main/services/model-loader';
import { stmt } from '../src/main/services/repositories/util';
import { buildDemoDatabase, DEMO } from '../test/helpers/demo-db';

function main(): void {
  const out = process.argv[2];
  if (!out || out.startsWith('--')) {
    console.error('Usage: npm run demo-db -- <out.db>');
    process.exit(2);
  }
  const dbPath = path.resolve(out);
  if (fs.existsSync(dbPath)) throw new Error(`Refusing to overwrite ${dbPath}`);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  buildDemoDatabase(dbPath);
  console.log(dbPath);

  // Expected score, calculated the same way as scripts/calc.ts.
  const svc = DatabaseService.open(dbPath);
  try {
    const found = findSetup(svc.db, DEMO.analyzeSetup);
    if (!found) throw new Error(`No setup "${DEMO.analyzeSetup}" in the demo database`);
    const { setup } = found;
    const libraries = [
      ...new Set([
        ...setup.products.map((p) => p.project).filter(Boolean),
        ...(
          stmt(
            svc.db,
            "SELECT name FROM libraries WHERE kind = 'aggregated' ORDER BY id",
          ).all() as {
            name: string;
          }[]
        ).map((r) => r.name),
      ]),
    ];
    const method = setup.method && findMethod(svc.db, setup.method.method, setup.method.library);
    const r = calculateSetup(loadModel(svc.db, libraries), setup, method);
    const total = resultTables(r).weighting?.rows[0];
    if (total)
      console.log(`Expected single score (${setup.name}): ${total.values[0]} ${total.unit}`);
  } finally {
    svc.close();
  }
}

try {
  main();
} catch (err: unknown) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
