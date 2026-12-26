/**
 * Synthetic golden: fixture B24 through the app's own import and storage. There is
 * one database parameter per name, whichever project it was imported with. The fixture's two files
 * go into two projects of one database, and `B24 user` (first project) is then calculated with only
 * its own project loaded, against the reference inventories.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LibraryData } from '../../core/engine/model';
import { expectInventory, loadFixture, setupOf } from '../../../test/helpers/golden-synthetic';
import { writePackage } from '../../../test/helpers/jsonld-package';
import { CalcJob } from '../calc/job';
import { ImportSession } from '../import/job';
import { DatabaseService } from './database';
import { importIntoDatabase, type PersistOptions } from './import-service';
import { loadModel } from './model-loader';
import { upsertLibrary } from './repositories';

const FOLDER = fileURLToPath(
  new URL('../../../test/fixtures/golden-synthetic/b24/', import.meta.url),
);
const { cases } = loadFixture('b24');
const caseOf = (label: string) => cases.find((c) => c.experiment === label)!;

let dir: string;
let svc: DatabaseService;

/** Writes one of the fixture's models as an openLCA JSON-LD package. */
function writeFile(model: string, project: string): string {
  const raw = JSON.parse(fs.readFileSync(path.join(FOLDER, model), 'utf8')) as {
    libraries: LibraryData[];
  };
  const { processes, parameters = [] } = raw.libraries[0]!;
  const values = Object.fromEntries(
    parameters.flatMap((p) => (p.kind === 'input' ? [[p.name, p.value]] : [])),
  );
  return writePackage(path.join(dir, `${project}.zip`), {
    parameters: values,
    processes: processes.map((p, i) => ({
      id: `${project}-${i}`,
      name: p.name,
      emissions: p.elementary.map((e) =>
        typeof e.amount === 'number'
          ? { flow: e.substance, amount: e.amount, unit: e.unit }
          : { flow: e.substance, amount: values[e.amount]!, unit: e.unit, formula: e.amount },
      ),
    })),
  });
}

/** Imports one of the fixture's models into its own project. */
const importFile = (model: string, project: string, opts: PersistOptions = {}) =>
  importIntoDatabase(svc.db, writeFile(model, project), {
    library: { name: project, kind: 'project' },
    ...opts,
  });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-b24-'));
  svc = DatabaseService.open(path.join(dir, 'test.db'));
});

afterEach(() => {
  svc.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 1 kg `B24 user` with only the project named `library` loaded. */
function expectUser(label: string, library = 'B24 first') {
  const model = loadModel(svc.db, [library]);
  expectInventory(model, caseOf(label), model.units);
}

describe('Synthetic golden: fixture B24 through import and storage', () => {
  it('B24-A: the first import defines grid = 2', async () => {
    await importFile('model.json', 'B24 first');
    expectUser('B24-A');
  });

  it('B24-skip: a second project brings grid = 5 and it is skipped (the default)', async () => {
    await importFile('model.json', 'B24 first');
    const { summary } = await importFile('model-2.json', 'B24 second');
    expectUser('B24-skip');
    expect(summary.diagnosticCounts['database-parameter-kept']).toBe(1);
  });

  it('B24-replace: replacing it counts for the first project too', async () => {
    await importFile('model.json', 'B24 first');
    await importFile('model-2.json', 'B24 second', { replaceDatabaseParameters: ['grid'] });
    expectUser('B24-replace');
  });

  it('the import wizard asks before replacing, and does what was chosen', async () => {
    await importFile('model.json', 'B24 first');
    const file = writeFile('model-2.json', 'B24 second');
    const session = await ImportSession.open({ sessionId: 's', dbPath: svc.path, path: file });
    try {
      expect(session.databaseParameterConflicts()).toMatchObject([
        { current: { name: 'grid', value: 2 }, imported: { name: 'grid', value: 5 } },
      ]);
      const library = { name: 'B24 second', kind: 'project' } as const;
      const skipped = await session.commit({ library, decisions: [] });
      expect(skipped).toMatchObject({ parametersKept: 1, replaced: {} });
      expect(skipped.counts.parameters).toBeUndefined();
      expectUser('B24-skip');
      const replaced = await session.commit({
        library,
        decisions: [],
        replaceDatabaseParameters: ['grid'],
      });
      expect(replaced).toMatchObject({ parametersKept: 0, counts: { parameters: 1 } });
      expect(replaced.replaced.parameters).toBe(1);
      expectUser('B24-replace');
      expect(session.databaseParameterConflicts()).toEqual([]);
    } finally {
      session.close();
    }
  });

  it('a change saved while the calculation loads the model does not count in it', async () => {
    await importFile('model.json', 'B24 first');
    upsertLibrary(svc.db, { name: 'Other', kind: 'project' });
    const c = caseOf('B24-A');
    const setup = setupOf(c, 'B24 first');
    const co2 = (libraries: string[]) =>
      CalcJob.run({ calcId: 'c', dbPath: svc.path, request: { setup, libraries } }).table(
        'inventory',
      ).rows[0]!.values[0];

    // The second library is asked for once the first one's processes are read; then another
    // connection saves both the amount and the database parameter, which is read last.
    let saved = 0;
    const libraries = ['B24 first', 'Other'];
    Object.defineProperty(libraries, 1, {
      get: () => {
        if (saved === 0) {
          svc.db.transaction(() => {
            saved = svc.db
              .prepare("UPDATE database_parameters SET value = 5 WHERE name = 'grid'")
              .run().changes;
          })();
        }
        return 'Other';
      },
    });
    const expected = c.rows[0]!.values[0]!;
    expect(co2(libraries)).toBe(expected);
    expect(saved).toBe(1);
    // The next calculation has the saved value.
    expect(co2(['B24 first', 'Other'])).toBe(caseOf('B24-replace').rows[0]!.values[0]);
  });

  it('whichever file came first defines it: the user process follows grid = 5', async () => {
    await importFile('model-2.json', 'B24 second');
    await importFile('model.json', 'B24 first');
    expectUser('B24-replace');
  });
});
