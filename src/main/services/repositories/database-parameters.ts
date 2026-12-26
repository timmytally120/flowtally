import type Database from 'better-sqlite3';
import { parameterKey, sameParameterDefinition, type Parameter } from '../../../core/model';
import { toParameter, type ParameterRow } from './parameters';
import { bool, stmt, uncCols } from './util';

/**
 * Database parameters: visible in every project and library, one per name, stored outside them
 * (B24).
 */
const COLS = 'kind, name, value, expression, dist, sd2, min, max, hidden, comment';

export function loadDatabaseParameters(db: Database.Database): Parameter[] {
  const rows = stmt(
    db,
    `SELECT 'database' AS scope, ${COLS} FROM database_parameters ORDER BY idx, id`,
  ).all() as ParameterRow[];
  return rows.map(toParameter);
}

function insert(db: Database.Database, p: Parameter, idx: number): void {
  const input = p.kind === 'input';
  stmt(
    db,
    `INSERT INTO database_parameters (idx, ${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    idx,
    p.kind,
    p.name,
    input ? p.value : null,
    input ? null : p.expression,
    ...uncCols(input ? p.uncertainty : undefined),
    input ? bool(p.hidden) : 0,
    p.comment ?? null,
  );
}

/** Replaces all database parameters with `params` (order kept). */
export function replaceDatabaseParameters(
  db: Database.Database,
  params: readonly Parameter[],
): void {
  const seen = new Set<string>();
  for (const p of params) {
    const key = parameterKey(p.name);
    if (seen.has(key)) throw new Error(`Two database parameters are named "${p.name}"`);
    seen.add(key);
  }
  db.transaction(() => {
    stmt(db, 'DELETE FROM database_parameters').run();
    params.forEach((p, i) => insert(db, p, i));
  })();
}

/** A parameter of a file whose name the database already gives another definition. */
export interface DatabaseParameterConflict {
  readonly current: Parameter;
  readonly imported: Parameter;
}

/**
 * The first of each name among a file's database parameters, and the later ones that say something
 * else (the first counts, as in a calculation).
 */
function firstPerName(params: readonly Parameter[]): {
  first: Parameter[];
  repeated: DatabaseParameterConflict[];
} {
  const byName = new Map<string, Parameter>();
  const repeated: DatabaseParameterConflict[] = [];
  for (const p of params) {
    if (p.scope !== 'database') continue;
    const key = parameterKey(p.name);
    const seen = byName.get(key);
    if (!seen) byName.set(key, p);
    else if (!sameParameterDefinition(seen, p)) repeated.push({ current: seen, imported: p });
  }
  return { first: [...byName.values()], repeated };
}

/** What the user has to decide before importing `params`: names defined differently today. */
export function databaseParameterConflicts(
  db: Database.Database,
  params: readonly Parameter[],
): DatabaseParameterConflict[] {
  const { first } = firstPerName(params);
  if (first.length === 0) return [];
  const stored = new Map(loadDatabaseParameters(db).map((p) => [parameterKey(p.name), p]));
  return first.flatMap((imported) => {
    const current = stored.get(parameterKey(imported.name));
    return current && !sameParameterDefinition(current, imported) ? [{ current, imported }] : [];
  });
}

export interface DatabaseParameterImport {
  /** Existing parameters that took the file's definition. */
  readonly replaced: number;
  /** Parameters of the file that were not stored, with the definition that stays. */
  readonly kept: DatabaseParameterConflict[];
}

/**
 * Stores a file's database parameters. New names are added; a name the database defines differently
 * keeps its definition unless `replace` names it (or is `'all'`).
 */
export function importDatabaseParameters(
  db: Database.Database,
  params: readonly Parameter[],
  replace: readonly string[] | 'all' = [],
): DatabaseParameterImport {
  const { first, repeated } = firstPerName(params);
  if (first.length === 0) return { replaced: 0, kept: [] };
  const wanted = replace === 'all' ? undefined : new Set(replace.map(parameterKey));
  const stored = loadDatabaseParameters(db);
  const at = new Map(stored.map((p, i) => [parameterKey(p.name), i]));
  const kept: DatabaseParameterConflict[] = [];
  let replaced = 0;
  let changed = false;
  for (const p of first) {
    const key = parameterKey(p.name);
    const i = at.get(key);
    if (i === undefined) {
      at.set(key, stored.length);
      stored.push(p);
      changed = true;
      continue;
    }
    const current = stored[i]!;
    if (sameParameterDefinition(current, p)) continue;
    if (wanted && !wanted.has(key)) {
      kept.push({ current, imported: p });
      continue;
    }
    stored[i] = p;
    replaced++;
    changed = true;
  }
  if (changed) replaceDatabaseParameters(db, stored);
  return { replaced, kept: [...kept, ...repeated] };
}
