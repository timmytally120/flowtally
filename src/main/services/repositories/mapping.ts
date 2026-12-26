import type Database from 'better-sqlite3';
import type {
  MappingRule,
  MatchCondition,
  RuleOrigin,
  RuleStatus,
} from '../../../core/mapping/types';
import { optional, stmt } from './util';

/**
 * How `saveRules` treats a rule that already exists for the same (source flow, target flow) pair:
 * - `keep-reviewed` (default): update it only while it is an unreviewed proposal (status
 *   `proposed`, not made by a user), so seeding never overwrites a person's decision;
 * - `always`: overwrite (used when re-loading a FEDEFL file the rule came from);
 * - `never`: leave every existing rule alone.
 */
export type RuleReplacePolicy = 'keep-reviewed' | 'always' | 'never';

export interface SaveRulesResult {
  readonly inserted: number;
  readonly updated: number;
  readonly kept: number;
}

const KEY_WHERE = `source_list_name = ? AND IFNULL(source_flow_uuid, '') = ?
  AND lower(source_flow_name) = lower(?) AND lower(source_flow_context) = lower(?)
  AND target_list_name = ? AND IFNULL(target_flow_uuid, '') = ?
  AND lower(target_flow_name) = lower(?) AND lower(target_flow_context) = lower(?)`;

function keyArgs(r: MappingRule): string[] {
  return [
    r.sourceListName,
    r.sourceFlowUuid ?? '',
    r.sourceFlowName,
    r.sourceFlowContext,
    r.targetListName,
    r.targetFlowUuid ?? '',
    r.targetFlowName,
    r.targetFlowContext,
  ];
}

function valueArgs(r: MappingRule, now: string): (string | number | null)[] {
  return [
    r.sourceListName,
    r.sourceFlowName,
    r.sourceFlowUuid ?? null,
    r.sourceFlowContext,
    r.sourceUnit ?? null,
    r.matchCondition,
    r.conversionFactor,
    r.targetFlowName,
    r.targetFlowUuid ?? null,
    r.targetFlowContext,
    r.targetUnit ?? null,
    r.mapper ?? null,
    r.verifier ?? null,
    r.lastUpdated ?? null,
    r.targetListName,
    r.status,
    r.origin,
    r.confidence ?? null,
    r.rationale ?? null,
    r.model ?? null,
    r.updatedAt ?? now,
  ];
}

/** Saves mapping rules in one transaction (see `RuleReplacePolicy`). */
export function saveRules(
  db: Database.Database,
  rules: readonly MappingRule[],
  policy: RuleReplacePolicy = 'keep-reviewed',
): SaveRulesResult {
  const find = stmt(db, `SELECT id, status, origin FROM flow_mappings WHERE ${KEY_WHERE}`);
  const insert = stmt(
    db,
    `INSERT INTO flow_mappings (source_list_name, source_flow_name, source_flow_uuid,
       source_flow_context, source_unit, match_condition, conversion_factor, target_flow_name,
       target_flow_uuid, target_flow_context, target_unit, mapper, verifier, last_updated,
       target_list_name, status, origin, confidence, rationale, model, updated_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const update = stmt(
    db,
    `UPDATE flow_mappings SET source_list_name = ?, source_flow_name = ?, source_flow_uuid = ?,
       source_flow_context = ?, source_unit = ?, match_condition = ?, conversion_factor = ?,
       target_flow_name = ?, target_flow_uuid = ?, target_flow_context = ?, target_unit = ?,
       mapper = ?, verifier = ?, last_updated = ?, target_list_name = ?, status = ?, origin = ?,
       confidence = ?, rationale = ?, model = ?, updated_at = ?
     WHERE id = ?`,
  );
  const now = new Date().toISOString();
  let inserted = 0;
  let updated = 0;
  let kept = 0;
  db.transaction(() => {
    for (const r of rules) {
      const existing = find.get(...keyArgs(r)) as
        { id: number; status: string; origin: string } | undefined;
      if (!existing) {
        insert.run(...valueArgs(r, now), r.createdAt ?? now);
        inserted++;
        continue;
      }
      const reviewed = existing.status !== 'proposed' || existing.origin === 'user';
      if (policy === 'never' || (policy === 'keep-reviewed' && reviewed)) {
        kept++;
        continue;
      }
      update.run(...valueArgs(r, now), existing.id);
      updated++;
    }
  })();
  return { inserted, updated, kept };
}

interface RuleRow {
  id: number;
  source_list_name: string;
  source_flow_name: string;
  source_flow_uuid: string | null;
  source_flow_context: string;
  source_unit: string | null;
  match_condition: string;
  conversion_factor: number;
  target_flow_name: string;
  target_flow_uuid: string | null;
  target_flow_context: string;
  target_unit: string | null;
  mapper: string | null;
  verifier: string | null;
  last_updated: string | null;
  target_list_name: string;
  status: string;
  origin: string;
  confidence: number | null;
  rationale: string | null;
  model: string | null;
  created_at: string;
  updated_at: string;
}

function toRule(r: RuleRow): MappingRule {
  return {
    id: r.id,
    sourceListName: r.source_list_name,
    sourceFlowName: r.source_flow_name,
    ...optional('sourceFlowUuid', r.source_flow_uuid),
    sourceFlowContext: r.source_flow_context,
    ...optional('sourceUnit', r.source_unit),
    matchCondition: r.match_condition as MatchCondition,
    conversionFactor: r.conversion_factor,
    targetFlowName: r.target_flow_name,
    ...optional('targetFlowUuid', r.target_flow_uuid),
    targetFlowContext: r.target_flow_context,
    ...optional('targetUnit', r.target_unit),
    ...optional('mapper', r.mapper),
    ...optional('verifier', r.verifier),
    ...optional('lastUpdated', r.last_updated),
    targetListName: r.target_list_name,
    status: r.status as RuleStatus,
    origin: r.origin as RuleOrigin,
    ...(r.confidence !== null && { confidence: r.confidence }),
    ...optional('rationale', r.rationale),
    ...optional('model', r.model),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export interface RuleFilter {
  readonly sourceListName?: string;
  readonly targetListName?: string;
  readonly statuses?: readonly RuleStatus[];
  /** Origins starting with this text, e.g. `fedefl:` or `auto:`. */
  readonly originPrefix?: string;
}

/** Rules matching the filter, in id order. */
export function loadRules(db: Database.Database, filter: RuleFilter = {}): MappingRule[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (filter.sourceListName !== undefined) {
    where.push('source_list_name = ?');
    args.push(filter.sourceListName);
  }
  if (filter.targetListName !== undefined) {
    where.push('target_list_name = ?');
    args.push(filter.targetListName);
  }
  if (filter.statuses !== undefined) {
    if (filter.statuses.length === 0) return [];
    where.push(`status IN (${filter.statuses.map(() => '?').join(', ')})`);
    args.push(...filter.statuses);
  }
  if (filter.originPrefix !== undefined) {
    where.push('substr(origin, 1, ?) = ?');
    args.push(filter.originPrefix.length, filter.originPrefix);
  }
  const sql = `SELECT * FROM flow_mappings${where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''}
    ORDER BY id`;
  return (db.prepare(sql).all(...args) as RuleRow[]).map(toRule);
}

/** Sets a rule's review status; accepting or rejecting records who did it. */
export function setRuleStatus(
  db: Database.Database,
  id: number,
  status: RuleStatus,
  verifier?: string,
): void {
  const info = stmt(
    db,
    `UPDATE flow_mappings SET status = ?, verifier = COALESCE(?, verifier), updated_at = ?
     WHERE id = ?`,
  ).run(status, verifier ?? null, new Date().toISOString(), id);
  if (info.changes === 0) throw new Error(`No mapping rule with id ${id}`);
}

export function deleteRules(db: Database.Database, filter: RuleFilter): number {
  const ids = loadRules(db, filter).map((r) => r.id!);
  const del = stmt(db, 'DELETE FROM flow_mappings WHERE id = ?');
  db.transaction(() => ids.forEach((id) => del.run(id)))();
  return ids.length;
}

/** Rule counts by status and origin, for reports. */
export function countRules(
  db: Database.Database,
): { status: RuleStatus; origin: string; n: number }[] {
  return stmt(
    db,
    `SELECT status, origin, COUNT(*) AS n FROM flow_mappings GROUP BY status, origin
     ORDER BY status, origin`,
  ).all() as { status: RuleStatus; origin: string; n: number }[];
}

/** The id of the stored rule for the same (source flow, target flow) pair as `rule`, if any. */
export function findRuleId(db: Database.Database, rule: MappingRule): number | undefined {
  const row = stmt(db, `SELECT id FROM flow_mappings WHERE ${KEY_WHERE} ORDER BY id LIMIT 1`).get(
    ...keyArgs(rule),
  ) as { id: number } | undefined;
  return row?.id;
}
