import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiMappingProposal, ReviewRow } from '../../shared/dto';
import { buildDemoDatabase, DEMO } from '../../../test/helpers/demo-db';
import { MINI, writeMiniPackage } from '../../../test/helpers/mini-package';
import { coverageKey } from '../../core/mapping';
import { DatabaseService } from '../services/database';
import { findMethodId } from '../services/model-loader';
import { getProposal, insertProposals, insertRun, loadRules } from '../services/repositories';
import { WriteGate } from '../services/write-gate';
import { ImportSession, methodCoverage } from './job';
import { ImportService } from './service';

let dir: string;
let pkg: string;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-import-ai-'));
  pkg = writeMiniPackage(path.join(dir, 'mini-db.zip'));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let n = 0;
function demoDb(): string {
  const file = path.join(dir, `demo-${++n}.db`);
  buildDemoDatabase(file);
  return file;
}
function withDb<T>(dbPath: string, fn: (svc: DatabaseService) => T): T {
  const svc = DatabaseService.open(dbPath);
  try {
    return fn(svc);
  } finally {
    svc.close();
  }
}
const methodId = (dbPath: string) => withDb(dbPath, (s) => findMethodId(s.db, DEMO.method)!);
const rowOf = (rows: readonly ReviewRow[], name: string): ReviewRow => {
  const r = rows.find((x) => x.source.name === name);
  if (!r) throw new Error(`no review row for ${name}`);
  return r;
};

/** Opens a session, reviews, and has the assistant propose Carbon dioxide for the odd flow. */
async function proposed(opts: { condition?: '=' | '~'; audit?: boolean } = {}) {
  const dbPath = demoDb();
  const mid = methodId(dbPath);
  const session = await ImportSession.open({ sessionId: 's', dbPath, path: pkg });
  const review = session.reviewFor(mid);
  const odd = rowOf(review.rows, MINI.unmatched);
  const [target] = session.targets('carbon dioxide');
  expect(odd.group).toBe('unmatched');

  const [check] = session.aiCheck(mid, [
    {
      sourceKey: odd.key,
      target: { name: target!.name, context: target!.context, unit: target!.unit },
      condition: opts.condition ?? '~',
      confidence: 0.8,
      rationale: 'same gas',
    },
  ]);
  expect(check).toMatchObject({ ok: true });
  const proposal: AiMappingProposal = {
    ...check!.proposal!,
    id: 'prop-1',
    runId: 'run-1',
    model: 'claude-test',
  };
  if (opts.audit !== false) {
    withDb(dbPath, ({ db }) => {
      insertRun(db, {
        id: 'run-1',
        feature: 'suggest',
        provider: 'anthropic',
        model: 'claude-test',
        startedAt: new Date().toISOString(),
      });
      insertProposals(db, 'run-1', [
        {
          id: 'prop-1',
          kind: 'mapping',
          source: proposal.source,
          target: proposal.target,
          model: 'claude-test',
          createdAt: new Date().toISOString(),
        },
      ]);
    });
  }
  expect(session.aiAttach(mid, [proposal])).toBe(1);
  return { dbPath, mid, session, odd, target: target!, proposal };
}

describe('ImportSession assistant queries', () => {
  it('needs a review of the same method first', async () => {
    const dbPath = demoDb();
    const session = await ImportSession.open({ sessionId: 's', dbPath, path: pkg });
    try {
      expect(() => session.aiRows(1, ['k'])).toThrow(
        /Run the mapping review for this method first/,
      );
      session.reviewFor(methodId(dbPath));
      expect(() => session.aiCheck(methodId(dbPath) + 99, [])).toThrow(/Run the mapping review/);
    } finally {
      session.close();
    }
  });

  it('returns the rows as the assistant sees them, skipping unknown keys', async () => {
    const dbPath = demoDb();
    const mid = methodId(dbPath);
    const session = await ImportSession.open({ sessionId: 's', dbPath, path: pkg });
    try {
      const odd = rowOf(session.reviewFor(mid).rows, MINI.unmatched);
      const rows = session.aiRows(mid, [odd.key, 'unknown']);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        key: odd.key,
        name: MINI.unmatched,
        list: odd.source.list,
        context: odd.source.context,
        unit: odd.source.unit,
        uses: MINI.uses.unmatched,
      });
    } finally {
      session.close();
    }
  });

  it('checks proposals against the method and the unknown keys', async () => {
    const { session, mid, odd } = await proposed({ audit: false });
    try {
      const out = session.aiCheck(mid, [
        {
          sourceKey: 'nope',
          target: { name: 'Carbon dioxide', context: 'x', unit: 'kg' },
          condition: '=',
          confidence: 1,
          rationale: 'r',
        },
        {
          sourceKey: odd.key,
          target: { name: 'Not in the method', context: 'x', unit: 'kg' },
          condition: '=',
          confidence: 1,
          rationale: 'r',
        },
      ]);
      expect(out.map((o) => o.ok)).toEqual([false, false]);
    } finally {
      session.close();
    }
  });

  it('shows attached proposals as suggested ai rows, now and in later reviews', async () => {
    const { session, mid, odd } = await proposed({ audit: false });
    try {
      const again = session.reviewFor(mid);
      const row = rowOf(again.rows, MINI.unmatched);
      expect(row.key).toBe(odd.key);
      expect(row).toMatchObject({
        group: 'suggested',
        proposal: {
          origin: 'ai',
          condition: '~',
          model: 'claude-test',
          proposalId: 'prop-1',
          confidence: 0.8,
          rationale: 'same gas',
          target: { name: 'Carbon dioxide' },
        },
      });
      expect(again.counts).toEqual({ matched: 1, suggested: 2, unmatched: 0 });
    } finally {
      session.close();
    }
  });
});

describe('ImportSession commit with assistant proposals', () => {
  it('writes an ai rule and marks the proposal accepted with its rule id', async () => {
    const { session, dbPath, odd } = await proposed();
    const result = await session.commit({
      library: { name: 'Mini data', kind: 'library' },
      decisions: [{ key: odd.key, action: 'accept' }],
    });
    session.close();
    expect(result.rules.inserted).toBe(1);
    withDb(dbPath, ({ db }) => {
      const rule = loadRules(db).find((r) => r.sourceFlowName === MINI.unmatched)!;
      expect(rule).toMatchObject({
        origin: 'ai',
        status: 'accepted',
        matchCondition: '~',
        model: 'claude-test',
        mapper: 'flowtally assistant',
        verifier: 'user',
        confidence: 0.8,
      });
      const p = getProposal(db, 'prop-1')!;
      expect(p).toMatchObject({ decision: 'accepted', ruleId: rule.id });
      expect(p.decidedBy).toBeTruthy();
      expect(Number.isNaN(Date.parse(p.decidedAt!))).toBe(false);
    });
  });

  it('marks the proposal overridden when another target is chosen', async () => {
    const { session, dbPath, odd } = await proposed();
    const [methane] = session.targets('methane');
    await session.commit({
      library: { name: 'Mini data', kind: 'library' },
      decisions: [{ key: odd.key, action: 'accept', target: methane! }],
    });
    session.close();
    withDb(dbPath, ({ db }) => {
      const rule = loadRules(db).find((r) => r.sourceFlowName === MINI.unmatched)!;
      expect(rule).toMatchObject({
        origin: 'user',
        matchCondition: '=',
        targetFlowName: 'Methane',
      });
      expect(getProposal(db, 'prop-1')).toMatchObject({ decision: 'overridden', ruleId: rule.id });
    });
  });

  it('marks the proposal rejected and stores a rejected rule', async () => {
    const { session, dbPath, odd } = await proposed();
    await session.commit({
      library: { name: 'Mini data', kind: 'library' },
      decisions: [{ key: odd.key, action: 'reject' }],
    });
    session.close();
    withDb(dbPath, ({ db }) => {
      const rule = loadRules(db).find((r) => r.sourceFlowName === MINI.unmatched)!;
      expect(rule).toMatchObject({ status: 'rejected', origin: 'ai' });
      expect(getProposal(db, 'prop-1')).toMatchObject({ decision: 'rejected', ruleId: rule.id });
    });
  });

  it('leaves undecided proposals alone and tolerates missing audit rows', async () => {
    const withAudit = await proposed();
    await withAudit.session.commit({ library: { name: 'L', kind: 'library' }, decisions: [] });
    withAudit.session.close();
    withDb(withAudit.dbPath, ({ db }) => {
      expect(getProposal(db, 'prop-1')?.decision).toBeUndefined();
    });

    const noAudit = await proposed({ audit: false });
    await expect(
      noAudit.session.commit({
        library: { name: 'L', kind: 'library' },
        decisions: [{ key: noAudit.odd.key, action: 'accept' }],
      }),
    ).resolves.toMatchObject({ rules: { inserted: 1 } });
    noAudit.session.close();
  });

  it('saves the rules and the audit updates in one transaction', async () => {
    const { session, dbPath, odd } = await proposed();
    withDb(dbPath, ({ db }) =>
      db.exec(`CREATE TRIGGER no_audit_update BEFORE UPDATE ON ai_proposals
               BEGIN SELECT RAISE(ABORT, 'audit update refused'); END`),
    );
    await expect(
      session.commit({
        library: { name: 'Mini data', kind: 'library' },
        decisions: [{ key: odd.key, action: 'accept' }],
      }),
    ).rejects.toThrow(/audit update refused/);
    session.close();
    withDb(dbPath, ({ db }) => {
      expect(loadRules(db).filter((r) => r.sourceFlowName === MINI.unmatched)).toEqual([]);
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM libraries WHERE name = ?').get('Mini data'),
      ).toEqual({ n: 0 });
    });
  });
});

describe('method coverage', () => {
  it('reports total, covered and the uncovered flows with descriptors on the demo database', () => {
    const dbPath = demoDb();
    const { coverage, descriptors } = methodCoverage(dbPath, methodId(dbPath));
    expect(coverage).toMatchObject({ method: DEMO.method, methodId: methodId(dbPath) });
    expect(coverage.library).toBeUndefined();
    expect(coverage.total).toBeGreaterThan(0);
    expect(coverage.covered).toBeGreaterThan(0);
    expect(coverage.covered).toBeLessThanOrEqual(coverage.total);
    expect(coverage.uncovered.length).toBe(coverage.total - coverage.covered);
    for (const u of coverage.uncovered) {
      expect(descriptors[u.key]).toBeDefined();
      expect(u.key).toBe(coverageKey(descriptors[u.key]!));
      expect(descriptors[u.key]).toMatchObject({ name: u.name, context: u.context, unit: u.unit });
      expect(u.uses).toBeGreaterThan(0);
    }
    expect(Object.keys(descriptors)).toHaveLength(coverage.uncovered.length);
  });

  it('limits to one library and rejects an unknown one', () => {
    const dbPath = demoDb();
    const mid = methodId(dbPath);
    const libId = withDb(
      dbPath,
      ({ db }) =>
        (
          db.prepare('SELECT id FROM libraries WHERE name = ?').get(DEMO.background) as {
            id: number;
          }
        ).id,
    );
    const { coverage } = methodCoverage(dbPath, mid, libId);
    expect(coverage.library).toBe(DEMO.background);
    expect(() => methodCoverage(dbPath, mid, 9999)).toThrow(/No library/);
  });
});

describe('ImportService.coverage (worker thread)', () => {
  const tsx = pathToFileURL(createRequire(__filename).resolve('tsx')).href;

  it('reads coverage in a worker without closing the gate, beside an open session', async () => {
    const dbPath = demoDb();
    const gate = new WriteGate();
    const svc = new ImportService({
      workerPath: path.resolve(__dirname, '../import-worker.ts'),
      execArgv: ['--import', tsx],
      dbPath: () => dbPath,
      gate,
      onProgress: () => undefined,
      onDone: () => undefined,
    });
    try {
      const p = svc.coverage(methodId(dbPath));
      expect(gate.closed).toBe(false);
      const direct = methodCoverage(dbPath, methodId(dbPath));
      await expect(p).resolves.toEqual(direct);
      expect(gate.closed).toBe(false);
      await expect(svc.coverage(9999)).rejects.toThrow();
    } finally {
      svc.shutdown();
    }
  }, 60_000);

  it('rejects when the worker cannot start', async () => {
    const svc = new ImportService({
      workerPath: path.join(dir, 'no-such-worker.js'),
      dbPath: () => path.join(dir, 'none.db'),
      gate: new WriteGate(),
      onProgress: () => undefined,
      onDone: () => undefined,
    });
    await expect(svc.coverage(1)).rejects.toThrow();
  });
});
