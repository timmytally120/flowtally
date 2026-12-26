import type Database from 'better-sqlite3';
import type { AiFeature, AiRunStatus, AiUsage } from '../../../core/ai/types';
import type { AiActivityItem, AiActivityProposal, AiUsageTotals, Page } from '../../../shared/dto';
import { stmt } from './util';

/** The assistant's audit log (migration 4). Electron-free. */

export interface AiRunStart {
  id: string;
  feature: AiFeature;
  provider: string;
  model: string;
  prompt?: string;
  startedAt: string;
}

export function insertRun(db: Database.Database, run: AiRunStart): void {
  stmt(
    db,
    `INSERT INTO ai_runs (id, feature, provider, model, prompt, started_at, status)
     VALUES (?, ?, ?, ?, ?, ?, 'running')`,
  ).run(run.id, run.feature, run.provider, run.model, run.prompt ?? null, run.startedAt);
}

export interface AiRunFinish {
  status: AiRunStatus;
  finishedAt: string;
  iterations: number;
  usage: AiUsage;
  costUsd?: number;
  error?: string;
}

/**
 * Closes runs still marked `running` that aren't among `live` (the app quit or crashed during
 * them), as `cancelled`. Returns how many.
 */
export function closeStaleRuns(
  db: Database.Database,
  live: readonly string[],
  finishedAt: string,
): number {
  const runs = stmt(db, "SELECT id FROM ai_runs WHERE status = 'running'").all() as {
    id: string;
  }[];
  const close = stmt(
    db,
    `UPDATE ai_runs SET status = 'cancelled', finished_at = ?,
       error = 'The app was closed during this run' WHERE id = ?`,
  );
  let n = 0;
  for (const r of runs) {
    if (live.includes(r.id)) continue;
    n += close.run(finishedAt, r.id).changes;
  }
  return n;
}

export function finishRun(db: Database.Database, id: string, f: AiRunFinish): void {
  const info = stmt(
    db,
    `UPDATE ai_runs SET status = ?, finished_at = ?, iterations = ?, input_tokens = ?,
       output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?, cost_usd = ?, error = ?
     WHERE id = ?`,
  ).run(
    f.status,
    f.finishedAt,
    f.iterations,
    f.usage.inputTokens,
    f.usage.outputTokens,
    f.usage.cacheReadTokens,
    f.usage.cacheWriteTokens,
    f.costUsd ?? null,
    f.error ?? null,
    id,
  );
  if (info.changes === 0) throw new Error(`No assistant run with id ${id}`);
}

export interface AiProposalRow {
  id: string;
  kind: 'mapping' | 'equivalent';
  source: unknown;
  target: unknown;
  factor?: number;
  condition?: '=' | '~';
  confidence?: number;
  rationale?: string;
  model: string;
  createdAt: string;
}

export function insertProposals(
  db: Database.Database,
  runId: string,
  rows: readonly AiProposalRow[],
): void {
  const ins = stmt(
    db,
    `INSERT INTO ai_proposals (id, run_id, kind, source, target, factor, condition, confidence,
       rationale, model, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  db.transaction(() => {
    for (const r of rows) {
      ins.run(
        r.id,
        runId,
        r.kind,
        JSON.stringify(r.source),
        JSON.stringify(r.target),
        r.factor ?? null,
        r.condition ?? null,
        r.confidence ?? null,
        r.rationale ?? null,
        r.model,
        r.createdAt,
      );
    }
  })();
}

export type AiDecision = 'accepted' | 'rejected' | 'overridden';

interface ProposalDbRow {
  id: string;
  run_id: string;
  kind: 'mapping' | 'equivalent';
  source: string;
  target: string;
  factor: number | null;
  condition: '=' | '~' | null;
  confidence: number | null;
  rationale: string | null;
  model: string;
  created_at: string;
  decision: AiDecision | null;
  decided_at: string | null;
  decided_by: string | null;
  rule_id: number | null;
}

export interface AiStoredProposal extends AiProposalRow {
  runId: string;
  decision?: AiDecision;
  decidedAt?: string;
  decidedBy?: string;
  ruleId?: number;
}

function toStored(r: ProposalDbRow): AiStoredProposal {
  return {
    id: r.id,
    runId: r.run_id,
    kind: r.kind,
    source: JSON.parse(r.source) as unknown,
    target: JSON.parse(r.target) as unknown,
    ...(r.factor !== null && { factor: r.factor }),
    ...(r.condition !== null && { condition: r.condition }),
    ...(r.confidence !== null && { confidence: r.confidence }),
    ...(r.rationale !== null && { rationale: r.rationale }),
    model: r.model,
    createdAt: r.created_at,
    ...(r.decision !== null && { decision: r.decision }),
    ...(r.decided_at !== null && { decidedAt: r.decided_at }),
    ...(r.decided_by !== null && { decidedBy: r.decided_by }),
    ...(r.rule_id !== null && { ruleId: r.rule_id }),
  };
}

export function getProposal(db: Database.Database, id: string): AiStoredProposal | undefined {
  const r = stmt(db, 'SELECT * FROM ai_proposals WHERE id = ?').get(id) as
    ProposalDbRow | undefined;
  return r && toStored(r);
}

/** Records the user's decision; returns whether the proposal exists. */
export function setProposalDecision(
  db: Database.Database,
  id: string,
  d: { decision: AiDecision; decidedAt: string; decidedBy: string; ruleId?: number },
): boolean {
  return (
    stmt(
      db,
      `UPDATE ai_proposals SET decision = ?, decided_at = ?, decided_by = ?, rule_id = ?
       WHERE id = ?`,
    ).run(d.decision, d.decidedAt, d.decidedBy, d.ruleId ?? null, id).changes > 0
  );
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

interface RunDbRow {
  id: string;
  feature: AiFeature;
  provider: string;
  model: string;
  prompt: string | null;
  started_at: string;
  finished_at: string | null;
  status: AiRunStatus | 'running';
  iterations: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number | null;
  error: string | null;
}

/** A flow or process as a short label for the activity list. */
function label(kind: 'mapping' | 'equivalent', json: string): string {
  try {
    const v = JSON.parse(json) as Record<string, unknown>;
    const name = typeof v.name === 'string' ? v.name : '?';
    if (kind === 'equivalent') {
      return typeof v.library === 'string' ? `${name} [${v.library}]` : name;
    }
    const extra = [v.context, v.unit].filter((x): x is string => typeof x === 'string');
    return extra.length > 0 ? `${name} (${extra.join(', ')})` : name;
  } catch {
    return json;
  }
}

/** Runs newest first, each with its proposals in creation order. */
export function listActivity(
  db: Database.Database,
  opts: { offset?: number; limit?: number } = {},
): Page<AiActivityItem> {
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(opts.limit ?? DEFAULT_LIMIT)));
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const total = (stmt(db, 'SELECT COUNT(*) AS n FROM ai_runs').get() as { n: number }).n;
  const runs = stmt(
    db,
    'SELECT * FROM ai_runs ORDER BY started_at DESC, rowid DESC LIMIT ? OFFSET ?',
  ).all(limit, offset) as RunDbRow[];
  const byRun = stmt(db, 'SELECT * FROM ai_proposals WHERE run_id = ? ORDER BY created_at, rowid');
  const items = runs.map((r): AiActivityItem => {
    const proposals = (byRun.all(r.id) as ProposalDbRow[]).map((p): AiActivityProposal => ({
      id: p.id,
      kind: p.kind,
      source: label(p.kind, p.source),
      target: label(p.kind, p.target),
      ...(p.factor !== null && { factor: p.factor }),
      ...(p.condition !== null && { condition: p.condition }),
      ...(p.confidence !== null && { confidence: p.confidence }),
      ...(p.rationale !== null && { rationale: p.rationale }),
      ...(p.decision !== null && { decision: p.decision }),
      ...(p.decided_at !== null && { decidedAt: p.decided_at }),
      ...(p.decided_by !== null && { decidedBy: p.decided_by }),
      ...(p.rule_id !== null && { ruleId: p.rule_id }),
    }));
    return {
      runId: r.id,
      feature: r.feature,
      provider: r.provider,
      model: r.model,
      ...(r.prompt !== null && { prompt: r.prompt }),
      startedAt: r.started_at,
      ...(r.finished_at !== null && { finishedAt: r.finished_at }),
      status: r.status,
      iterations: r.iterations,
      usage: {
        inputTokens: r.input_tokens,
        outputTokens: r.output_tokens,
        cacheReadTokens: r.cache_read_tokens,
        cacheWriteTokens: r.cache_write_tokens,
      },
      ...(r.cost_usd !== null && { costUsd: r.cost_usd }),
      ...(r.error !== null && { error: r.error }),
      proposals,
    };
  });
  return { items, total, offset };
}

export function usageTotals(db: Database.Database): AiUsageTotals {
  const r = stmt(
    db,
    `SELECT COUNT(*) AS runs, COALESCE(SUM(input_tokens), 0) AS i,
       COALESCE(SUM(output_tokens), 0) AS o, COALESCE(SUM(cache_read_tokens), 0) AS cr,
       COALESCE(SUM(cache_write_tokens), 0) AS cw, COALESCE(SUM(cost_usd), 0) AS cost
     FROM ai_runs`,
  ).get() as { runs: number; i: number; o: number; cr: number; cw: number; cost: number };
  return {
    runs: r.runs,
    usage: {
      inputTokens: r.i,
      outputTokens: r.o,
      cacheReadTokens: r.cr,
      cacheWriteTokens: r.cw,
    },
    costUsd: r.cost,
  };
}
