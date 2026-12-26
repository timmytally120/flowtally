import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ZERO_USAGE } from '../../../core/ai/types';
import { DatabaseService } from '../database';
import {
  closeStaleRuns,
  finishRun,
  findRuleId,
  getProposal,
  insertProposals,
  insertRun,
  listActivity,
  saveRules,
  setProposalDecision,
  usageTotals,
} from './index';
import type { MappingRule } from '../../../core/mapping/types';

let dir: string;
let svc: DatabaseService;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-ai-audit-'));
  svc = DatabaseService.open(path.join(dir, 'a.db'));
});
afterAll(() => {
  svc.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: 7 };
const mappingRow = (id: string, createdAt: string) => ({
  id,
  kind: 'mapping' as const,
  source: { name: 'CO2', context: 'Air/low', unit: 'g' },
  target: { name: 'Carbon dioxide', context: 'Air/(unspecified)', unit: 'kg' },
  factor: 0.001,
  condition: '~' as const,
  confidence: 0.9,
  rationale: 'same',
  model: 'm1',
  createdAt,
});

describe('ai-audit repository', () => {
  it('records runs, proposals and decisions, and lists activity newest first', () => {
    const db = svc.db;
    insertRun(db, {
      id: 'r1',
      feature: 'suggest',
      provider: 'anthropic',
      model: 'm1',
      prompt: 'Method X',
      startedAt: '2026-01-01T10:00:00.000Z',
    });
    insertRun(db, {
      id: 'r2',
      feature: 'equivalents',
      provider: 'anthropic',
      model: 'm1',
      startedAt: '2026-01-02T10:00:00.000Z',
    });
    expect(listActivity(db).items.map((i) => [i.runId, i.status])).toEqual([
      ['r2', 'running'],
      ['r1', 'running'],
    ]);

    finishRun(db, 'r1', {
      status: 'ok',
      finishedAt: '2026-01-01T10:00:05.000Z',
      iterations: 3,
      usage,
      costUsd: 0.25,
    });
    finishRun(db, 'r2', {
      status: 'error',
      finishedAt: '2026-01-02T10:00:01.000Z',
      iterations: 1,
      usage: ZERO_USAGE,
      error: 'boom',
    });
    expect(() =>
      finishRun(db, 'nope', { status: 'ok', finishedAt: 'x', iterations: 0, usage }),
    ).toThrow();

    insertProposals(db, 'r1', [
      mappingRow('p1', '2026-01-01T10:00:02.000Z'),
      mappingRow('p2', '2026-01-01T10:00:03.000Z'),
    ]);
    insertProposals(db, 'r2', [
      {
        id: 'p3',
        kind: 'equivalent',
        source: { name: 'Steel', library: 'A' },
        target: { name: 'Steel, low alloyed', library: 'B' },
        model: 'm1',
        createdAt: '2026-01-02T10:00:00.500Z',
      },
    ]);

    expect(getProposal(db, 'p1')).toMatchObject({
      runId: 'r1',
      kind: 'mapping',
      source: { name: 'CO2', context: 'Air/low', unit: 'g' },
      factor: 0.001,
      condition: '~',
      confidence: 0.9,
      model: 'm1',
    });
    expect(getProposal(db, 'p1')?.decision).toBeUndefined();
    expect(getProposal(db, 'nope')).toBeUndefined();

    expect(
      setProposalDecision(db, 'p1', {
        decision: 'accepted',
        decidedAt: '2026-01-03T00:00:00.000Z',
        decidedBy: 'me',
      }),
    ).toBe(true);
    expect(
      setProposalDecision(db, 'ghost', { decision: 'rejected', decidedAt: 'x', decidedBy: 'me' }),
    ).toBe(false);

    const page = listActivity(db);
    expect(page.total).toBe(2);
    expect(page.items.map((i) => i.runId)).toEqual(['r2', 'r1']);
    const r1 = page.items[1]!;
    expect(r1).toMatchObject({
      feature: 'suggest',
      prompt: 'Method X',
      status: 'ok',
      iterations: 3,
      usage,
      costUsd: 0.25,
      finishedAt: '2026-01-01T10:00:05.000Z',
    });
    expect(r1.proposals).toHaveLength(2);
    expect(r1.proposals[0]).toMatchObject({
      id: 'p1',
      source: 'CO2 (Air/low, g)',
      target: 'Carbon dioxide (Air/(unspecified), kg)',
      decision: 'accepted',
      decidedBy: 'me',
      confidence: 0.9,
    });
    expect(page.items[0]).toMatchObject({ error: 'boom' });
    expect(page.items[0]!.proposals[0]).toMatchObject({
      kind: 'equivalent',
      source: 'Steel [A]',
      target: 'Steel, low alloyed [B]',
    });

    expect(listActivity(db, { limit: 1, offset: 1 })).toMatchObject({
      total: 2,
      offset: 1,
      items: [{ runId: 'r1' }],
    });
    expect(listActivity(db, { limit: 5000 }).items).toHaveLength(2);
  });

  it('sums token usage and the known costs', () => {
    expect(usageTotals(svc.db)).toEqual({
      runs: 2,
      usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: 7 },
      costUsd: 0.25,
    });
  });

  it('reports zero totals for an empty log', () => {
    const empty = DatabaseService.open(path.join(dir, 'empty.db'));
    try {
      expect(usageTotals(empty.db)).toEqual({ runs: 0, usage: ZERO_USAGE, costUsd: 0 });
      expect(listActivity(empty.db)).toEqual({ items: [], total: 0, offset: 0 });
    } finally {
      empty.close();
    }
  });
});

describe('findRuleId', () => {
  const rule: MappingRule = {
    sourceListName: 'Flowtally',
    sourceFlowName: 'Foo',
    sourceFlowContext: 'Air/low',
    sourceUnit: 'kg',
    matchCondition: '=',
    conversionFactor: 1,
    targetFlowName: 'Bar',
    targetFlowContext: 'Air/(unspecified)',
    targetUnit: 'kg',
    targetListName: 'Flowtally',
    status: 'accepted',
    origin: 'user',
  };

  it('finds the stored rule for a pair, ignoring case', () => {
    expect(findRuleId(svc.db, rule)).toBeUndefined();
    saveRules(svc.db, [rule]);
    const id = findRuleId(svc.db, rule);
    expect(id).toBeGreaterThan(0);
    expect(findRuleId(svc.db, { ...rule, sourceFlowName: 'FOO' })).toBe(id);
    expect(findRuleId(svc.db, { ...rule, targetFlowName: 'Other' })).toBeUndefined();
  });
});

describe('closeStaleRuns', () => {
  it('cancels runs left running by an earlier app session, not the live ones', () => {
    const { db } = svc;
    const start = (id: string) =>
      insertRun(db, {
        id,
        feature: 'search',
        provider: 'anthropic',
        model: 'm',
        startedAt: '2026-01-01T00:00:00Z',
      });
    start('stale-1');
    start('live-1');
    expect(closeStaleRuns(db, ['live-1'], '2026-01-02T00:00:00Z')).toBe(1);
    const status = (id: string) =>
      db.prepare('SELECT status, error FROM ai_runs WHERE id = ?').get(id) as {
        status: string;
        error: string | null;
      };
    expect(status('stale-1')).toEqual({
      status: 'cancelled',
      error: 'The app was closed during this run',
    });
    expect(status('live-1').status).toBe('running');
    expect(closeStaleRuns(db, ['live-1'], '2026-01-02T00:00:00Z')).toBe(0);
  });
});
