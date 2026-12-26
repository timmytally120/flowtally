import type Database from 'better-sqlite3';
import type { ImportRecord } from '../../../core/io/records';
import { stmt } from './util';

/**
 * The records an import replaces in its destination library in one place: the deletes, the wizard's
 * dry-run count and the commit's count all use these conditions, so the preview can't disagree with
 * what is replaced.
 *
 * - processes: by identifier; a process without one by name, among processes without one;
 * - product stages: by their first product's name;
 * - calculation setups and methods: by name;
 * - project parameters: by name. Database parameters belong to no library: an import asks for each
 *   whether to replace it (`database-parameters.ts`).
 */
export type ReplaceKind = 'process' | 'productStage' | 'calculationSetup' | 'method' | 'parameters';

export const REPLACE_KINDS: readonly ReplaceKind[] = [
  'process',
  'productStage',
  'calculationSetup',
  'method',
  'parameters',
];

export interface ReplaceKey {
  readonly kind: ReplaceKind;
  /** Processes with an identifier match by it; everything else by name. */
  readonly by: 'identifier' | 'name';
  /** The condition's values after the library id. */
  readonly args: readonly string[];
  /** What to call a match when the stored row's own name isn't read. */
  readonly label: string;
}

interface Rule {
  readonly table: string;
  /** Conditions on the table's rows; the first `?` is the library id. */
  readonly where: string;
  /** A row's name for display, or undefined to use the key's label. */
  readonly name?: string;
}

const RULES: Record<`${ReplaceKind}:${ReplaceKey['by']}`, Rule | undefined> = {
  'process:identifier': {
    table: 'processes',
    where: 'library_id = ? AND identifier = ?',
    name: 'name',
  },
  'process:name': {
    table: 'processes',
    where: 'library_id = ? AND identifier IS NULL AND name = ?',
  },
  'productStage:identifier': undefined,
  'productStage:name': {
    table: 'product_stages',
    where:
      'library_id = ? AND id IN (SELECT stage_id FROM stage_products WHERE idx = 0 AND name = ?)',
  },
  'calculationSetup:identifier': undefined,
  'calculationSetup:name': { table: 'calculation_setups', where: 'library_id = ? AND name = ?' },
  'method:identifier': undefined,
  'method:name': { table: 'methods', where: 'library_id = ? AND name = ?' },
  'parameters:identifier': undefined,
  'parameters:name': {
    table: 'parameters',
    where: 'library_id = ? AND process_id IS NULL AND stage_id IS NULL AND scope = ? AND name = ?',
  },
};

function ruleOf(key: ReplaceKey): Rule {
  const rule = RULES[`${key.kind}:${key.by}`];
  if (!rule) throw new Error(`No replacement rule for ${key.kind} by ${key.by}`);
  return rule;
}

/** The keys a record replaces by; none for records that are only added or merged. */
export function replaceKeysOf(r: ImportRecord): ReplaceKey[] {
  switch (r.type) {
    case 'process':
      return [
        r.process.identifier !== undefined
          ? {
              kind: 'process',
              by: 'identifier',
              args: [r.process.identifier],
              label: r.process.name,
            }
          : { kind: 'process', by: 'name', args: [r.process.name], label: r.process.name },
      ];
    case 'productStage': {
      const name = r.stage.products[0]?.name;
      return name === undefined
        ? []
        : [{ kind: 'productStage', by: 'name', args: [name], label: name }];
    }
    case 'calculationSetup':
      return [{ kind: 'calculationSetup', by: 'name', args: [r.setup.name], label: r.setup.name }];
    case 'method':
      return [{ kind: 'method', by: 'name', args: [r.method.name], label: r.method.name }];
    case 'parameters':
      return r.parameters
        .filter((p) => p.scope !== 'database')
        .map((p) => ({
          kind: 'parameters',
          by: 'name',
          args: [p.scope, p.name],
          label: p.name,
        }));
    default:
      return [];
  }
}

export interface ReplaceMatch {
  readonly id: number;
  readonly name: string;
}

/** The stored rows `key` replaces in the library. */
export function findReplaceMatches(
  db: Database.Database,
  libraryId: number,
  key: ReplaceKey,
): ReplaceMatch[] {
  const rule = ruleOf(key);
  const cols = rule.name ? `id, ${rule.name} AS name` : 'id';
  const rows = stmt(db, `SELECT ${cols} FROM ${rule.table} WHERE ${rule.where} ORDER BY id`).all(
    libraryId,
    ...key.args,
  ) as { id: number; name?: string }[];
  return rows.map((r) => ({ id: r.id, name: r.name ?? key.label }));
}

/**
 * One string per condition. A stored record never matches another key's condition, so once a key
 * has been applied in an import, whatever matches it later was stored by that same import.
 */
export function replaceKeyId(key: ReplaceKey): string {
  return JSON.stringify([key.kind, key.by, ...key.args]);
}

/** Deletes the rows `key` replaces in the library; returns how many. */
export function deleteReplaceMatches(
  db: Database.Database,
  libraryId: number,
  key: ReplaceKey,
): number {
  const rule = ruleOf(key);
  return stmt(db, `DELETE FROM ${rule.table} WHERE ${rule.where}`).run(libraryId, ...key.args)
    .changes;
}
