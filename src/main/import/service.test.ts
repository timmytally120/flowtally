import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ImportDone, ImportProgress, ImportResult, ReviewRow } from '../../shared/dto';
import { buildDemoDatabase, DEMO } from '../../../test/helpers/demo-db';
import { MINI, writeMiniPackage } from '../../../test/helpers/mini-package';
import { DatabaseService } from '../services/database';
import { findMethodId } from '../services/model-loader';
import {
  getLibraryId,
  listImports,
  loadDatabaseParameters,
  loadRules,
  replaceDatabaseParameters,
} from '../services/repositories';
import { WriteGate } from '../services/write-gate';
import { ImportSession } from './job';
import { ImportService } from './service';

let dir: string;
let pkg: string;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-import-'));
  pkg = writeMiniPackage(path.join(dir, 'mini-db.zip'));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let n = 0;
/** A fresh demo database per test. */
function demoDb(): string {
  const file = path.join(dir, `demo-${++n}.db`);
  buildDemoDatabase(file);
  return file;
}

function methodId(dbPath: string): number {
  const svc = DatabaseService.open(dbPath);
  try {
    return findMethodId(svc.db, DEMO.method)!;
  } finally {
    svc.close();
  }
}

const rowOf = (rows: readonly ReviewRow[], name: string): ReviewRow => {
  const r = rows.find((x) => x.source.name === name);
  if (!r) throw new Error(`no review row for ${name}`);
  return r;
};

describe('ImportSession (worker-side job)', () => {
  it('previews without storing, reviews flows, saves decisions as rules, and imports', async () => {
    const dbPath = demoDb();
    const session = await ImportSession.open({ sessionId: 's1', dbPath, path: pkg });
    const p = session.preview;
    expect(p.format).toBe('olca-jsonld');
    expect(p.summary.counts.process).toBe(2);
    expect(p.library).toEqual({ name: 'mini-db', kind: 'library' });
    expect(p.blockers).toEqual([]);
    expect(p.flows).toBe(3);
    expect(p.exchanges).toBe(4);

    // Nothing was stored by the preview.
    const before = DatabaseService.open(dbPath);
    expect(getLibraryId(before.db, 'mini-db')).toBeUndefined();
    before.close();

    const review = session.reviewFor(methodId(dbPath));
    expect(review.method).toBe(DEMO.method);
    expect(rowOf(review.rows, MINI.co2)).toMatchObject({ group: 'matched', outcome: 'direct' });
    expect(rowOf(review.rows, MINI.methane)).toMatchObject({ group: 'suggested' });
    expect(rowOf(review.rows, MINI.methane).proposal?.target.name).toBe('Methane');
    const odd = rowOf(review.rows, MINI.unmatched);
    expect(odd).toMatchObject({ group: 'unmatched', uses: MINI.uses.unmatched });

    const [target] = session.targets('carbon');
    expect(target?.name).toBe('Carbon dioxide');
    const result = await session.commit({
      library: { name: 'Mini data', kind: 'library' },
      decisions: [{ key: odd.key, action: 'accept', target: target! }],
    });
    session.close();
    expect(result.library).toBe('Mini data');
    expect(result.counts.process).toBe(2);
    expect(result.rules.inserted).toBe(1);

    const after = DatabaseService.open(dbPath);
    try {
      expect(getLibraryId(after.db, 'Mini data')).toBe(result.libraryId);
      const rules = loadRules(after.db).filter((r) => r.sourceFlowName === MINI.unmatched);
      expect(rules).toHaveLength(1);
      expect(rules[0]).toMatchObject({
        status: 'accepted',
        origin: 'user',
        verifier: 'user',
        targetFlowName: 'Carbon dioxide',
      });
      expect(listImports(after.db)[0]).toMatchObject({ id: result.importId, library: 'Mini data' });
    } finally {
      after.close();
    }

    // The saved rule matches the flow on the next import of the same file.
    const again = await ImportSession.open({ sessionId: 's2', dbPath, path: pkg });
    try {
      const row = rowOf(again.reviewFor(methodId(dbPath)).rows, MINI.unmatched);
      expect(row).toMatchObject({ group: 'matched', outcome: 'accepted', ruleOrigin: 'user' });

      // Into the same library, both processes replace theirs (same UUID identifier);
      // the dry run says so before, the commit and the history after.
      expect(result.replaced).toEqual({});
      const plan = again.replacements('Mini data');
      expect(plan).toMatchObject({ library: 'Mini data', exists: true, total: 2 });
      expect(plan.groups).toHaveLength(1);
      expect(plan.groups[0]).toMatchObject({ kind: 'process', by: 'identifier', count: 2 });
      expect(plan.groups[0]?.names).toHaveLength(2);
      expect(again.replacements('Not there')).toEqual({
        library: 'Not there',
        exists: false,
        groups: [],
        total: 0,
      });
      const second = await again.commit({
        library: { name: 'Mini data', kind: 'library' },
        decisions: [],
      });
      expect(second.counts.process).toBe(2);
      expect(second.replaced).toEqual({ process: 2 });
      const db = DatabaseService.open(dbPath);
      try {
        expect(listImports(db.db)[0]).toMatchObject({
          id: second.importId,
          replaced: { process: 2 },
        });
        expect(listImports(db.db)[1]).toMatchObject({ id: result.importId, replaced: {} });
      } finally {
        db.close();
      }
    } finally {
      again.close();
    }
  });

  it('refuses files it cannot read', async () => {
    const junk = path.join(dir, 'junk.zip');
    fs.writeFileSync(junk, 'not a package');
    await expect(
      ImportSession.open({ sessionId: 'x', dbPath: demoDb(), path: junk }),
    ).rejects.toThrow(/not a format Flowtally can import/);
  });
});

describe('ImportService (worker thread)', () => {
  const tsx = pathToFileURL(createRequire(__filename).resolve('tsx')).href;
  const make = (dbPath: string, gate: WriteGate, events: (ImportProgress | ImportDone)[]) => {
    const committed: ImportResult[] = [];
    const svc = new ImportService({
      workerPath: path.resolve(__dirname, '../import-worker.ts'),
      execArgv: ['--import', tsx],
      dbPath: () => dbPath,
      gate,
      onProgress: (p) => events.push(p),
      onDone: (d) => events.push(d),
      onCommitted: (r) => committed.push(r),
    });
    return { svc, committed };
  };
  const waitFor = <T>(fn: () => T | undefined, ms = 20_000): Promise<T> =>
    new Promise((resolve, reject) => {
      const t0 = Date.now();
      const t = setInterval(() => {
        const v = fn();
        if (v !== undefined) {
          clearInterval(t);
          resolve(v);
        } else if (Date.now() - t0 > ms) {
          clearInterval(t);
          reject(new Error('timed out'));
        }
      }, 20);
    });
  const done = (events: (ImportProgress | ImportDone)[], step: ImportDone['step']) =>
    waitFor(() => events.find((e): e is ImportDone => 'step' in e && e.step === step));

  it('previews, reviews and commits in a worker, closing the gate while it writes', async () => {
    const dbPath = demoDb();
    const gate = new WriteGate();
    const events: (ImportProgress | ImportDone)[] = [];
    const { svc, committed } = make(dbPath, gate, events);
    try {
      const id = svc.preview(pkg);
      expect(svc.state()?.phase).toBe('reading');
      const preview = await done(events, 'preview');
      expect(preview).toMatchObject({ sessionId: id, status: 'ok' });
      expect(svc.state()).toMatchObject({ phase: 'ready', preview: { flows: 3 } });

      const review = await svc.query(id, { kind: 'review', methodId: methodId(dbPath) });
      expect(review.counts).toEqual({ matched: 1, suggested: 1, unmatched: 1 });
      const methane = rowOf(review.rows, MINI.methane);

      svc.commit({
        sessionId: id,
        library: { name: 'Mini', kind: 'library' },
        decisions: [{ key: methane.key, action: 'reject' }],
      });
      expect(gate.closed).toBe(true);
      expect(svc.writing).toBe(true);
      expect(() => svc.preview(pkg)).toThrow(/being saved/);
      const commit = await done(events, 'commit');
      expect(commit.status).toBe('ok');
      expect(commit.result?.library).toBe('Mini');
      expect(gate.closed).toBe(false);
      expect(svc.writing).toBe(false);
      expect(committed).toHaveLength(1);
      expect(svc.state()?.phase).toBe('done');

      const db = DatabaseService.open(dbPath);
      try {
        const rejected = loadRules(db.db).filter((r) => r.sourceFlowName === MINI.methane);
        expect(rejected).toMatchObject([{ status: 'rejected', verifier: 'user' }]);
      } finally {
        db.close();
      }

      // The rejected suggestion is not offered again.
      const again = await ImportSession.open({ sessionId: 'again', dbPath, path: pkg });
      try {
        const row = rowOf(again.reviewFor(methodId(dbPath)).rows, MINI.methane);
        expect(row.group).toBe('unmatched');
        expect(row.proposal).toBeUndefined();
      } finally {
        again.close();
      }
    } finally {
      svc.shutdown();
    }
  });

  it('passes the database parameters to replace on to the worker', async () => {
    const dbPath = demoDb();
    const grid = (value: number) =>
      [{ kind: 'input', scope: 'database', name: 'grid', value, hidden: false }] as const;
    let db = DatabaseService.open(dbPath);
    replaceDatabaseParameters(db.db, grid(2));
    db.close();
    const events: (ImportProgress | ImportDone)[] = [];
    const { svc } = make(dbPath, new WriteGate(), events);
    try {
      const id = svc.preview(writeMiniPackage(path.join(dir, 'grid.zip'), { grid: 5 }));
      await done(events, 'preview');
      expect(await svc.query(id, { kind: 'databaseParameters' })).toEqual([
        { current: grid(2)[0], imported: grid(5)[0] },
      ]);
      svc.commit({
        sessionId: id,
        library: { name: 'Grid', kind: 'library' },
        decisions: [],
        replaceDatabaseParameters: ['grid'],
      });
      const commit = await done(events, 'commit');
      expect(commit.result).toMatchObject({ parametersKept: 0, replaced: { parameters: 1 } });
    } finally {
      svc.shutdown();
    }
    db = DatabaseService.open(dbPath);
    expect(loadDatabaseParameters(db.db)).toEqual(grid(5));
    db.close();
  });

  it('closes an idle session on cancel and reports a failed preview', async () => {
    const dbPath = demoDb();
    const gate = new WriteGate();
    const events: (ImportProgress | ImportDone)[] = [];
    const { svc } = make(dbPath, gate, events);
    try {
      const id = svc.preview(pkg);
      await done(events, 'preview');
      svc.cancel(id);
      expect(svc.state()).toBeUndefined();
      await expect(svc.query(id, { kind: 'targets', text: 'x' })).rejects.toThrow(/closed/);

      events.length = 0;
      const junk = path.join(dir, 'junk2.txt');
      fs.writeFileSync(junk, 'hello');
      svc.preview(junk);
      const failed = await done(events, 'preview');
      expect(failed.status).toBe('error');
      expect(svc.state()?.phase).toBe('failed');
    } finally {
      svc.shutdown();
    }
  });
});

describe('ImportService rule seeding', () => {
  it('reopens the gate when the seeding worker cannot start', async () => {
    const gate = new WriteGate();
    const svc = new ImportService({
      workerPath: path.join(dir, 'no-such-worker.js'),
      dbPath: () => path.join(dir, 'none.db'),
      gate,
      onProgress: () => undefined,
      onDone: () => undefined,
    });
    await expect(svc.seed([path.join(dir, 'x.csv')])).rejects.toThrow();
    expect(gate.closed).toBe(false);
    expect(svc.writing).toBe(false);
  });
});
