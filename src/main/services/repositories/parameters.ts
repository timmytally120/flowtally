import type Database from 'better-sqlite3';
import type { Parameter, ParameterScope } from '../../../core/model';
import { deleteReplaceMatches, replaceKeysOf } from './replace-match';
import { bool, optional, readUnc, stmt, uncCols, type UncRow } from './util';

interface Owner {
  readonly libraryId: number;
  readonly processId?: number;
  readonly stageId?: number;
}

/**
 * Inserts parameters for a process, a stage or (with neither) the library, keeping order. Database
 * parameters belong to no library (`database-parameters.ts`).
 */
export function insertParameters(
  db: Database.Database,
  owner: Owner,
  params: readonly Parameter[],
  startIdx = 0,
): void {
  if (owner.processId === undefined && owner.stageId === undefined) {
    const db = params.find((p) => p.scope === 'database');
    if (db) throw new Error(`Database parameter "${db.name}" can't be stored in a library`);
  }
  const s = stmt(
    db,
    `INSERT INTO parameters (library_id, process_id, stage_id, idx, scope, kind, name, value,
       expression, dist, sd2, min, max, hidden, comment)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  params.forEach((p, i) => {
    const input = p.kind === 'input';
    s.run(
      owner.libraryId,
      owner.processId ?? null,
      owner.stageId ?? null,
      startIdx + i,
      p.scope,
      p.kind,
      p.name,
      input ? p.value : null,
      input ? null : p.expression,
      ...uncCols(input ? p.uncertainty : undefined),
      input ? bool(p.hidden) : 0,
      p.comment ?? null,
    );
  });
}

export type ParameterRow = UncRow & {
  scope: string;
  kind: string;
  name: string;
  value: number | null;
  expression: string | null;
  hidden: number;
  comment: string | null;
};

const COLS = 'scope, kind, name, value, expression, dist, sd2, min, max, hidden, comment';

export function toParameter(r: ParameterRow): Parameter {
  const scope = r.scope as ParameterScope;
  if (r.kind === 'input') {
    const unc = readUnc(r);
    return {
      kind: 'input',
      scope,
      name: r.name,
      value: r.value ?? 0,
      ...(unc && { uncertainty: unc }),
      hidden: r.hidden === 1,
      ...optional('comment', r.comment),
    };
  }
  return {
    kind: 'calculated',
    scope,
    name: r.name,
    expression: r.expression ?? '',
    ...optional('comment', r.comment),
  };
}

export function loadProcessParameters(db: Database.Database, processId: number): Parameter[] {
  const rows = stmt(db, `SELECT ${COLS} FROM parameters WHERE process_id = ? ORDER BY idx`).all(
    processId,
  ) as ParameterRow[];
  return rows.map(toParameter);
}

export function loadStageParameters(db: Database.Database, stageId: number): Parameter[] {
  const rows = stmt(db, `SELECT ${COLS} FROM parameters WHERE stage_id = ? ORDER BY idx`).all(
    stageId,
  ) as ParameterRow[];
  return rows.map(toParameter);
}

/** Project parameters of a library (`Project` blocks); one with the same name is replaced. */
export function saveParameters(
  db: Database.Database,
  libraryId: number,
  params: readonly Parameter[],
): void {
  db.transaction(() => {
    for (const key of replaceKeysOf({ type: 'parameters', parameters: params })) {
      deleteReplaceMatches(db, libraryId, key);
    }
    const base = (
      stmt(
        db,
        `SELECT COALESCE(MAX(idx), -1) + 1 AS n FROM parameters
         WHERE library_id = ? AND process_id IS NULL AND stage_id IS NULL`,
      ).get(libraryId) as { n: number }
    ).n;
    insertParameters(db, { libraryId }, params, base);
  })();
}

export function loadParameters(db: Database.Database, libraryId: number): Parameter[] {
  const rows = stmt(
    db,
    `SELECT ${COLS} FROM parameters WHERE library_id = ? AND process_id IS NULL
       AND stage_id IS NULL ORDER BY idx`,
  ).all(libraryId) as ParameterRow[];
  return rows.map(toParameter);
}

/** Replaces all project parameters of a library with `params` (order kept). */
export function replaceLibraryParameters(
  db: Database.Database,
  libraryId: number,
  params: readonly Parameter[],
): void {
  db.transaction(() => {
    stmt(
      db,
      'DELETE FROM parameters WHERE library_id = ? AND process_id IS NULL AND stage_id IS NULL',
    ).run(libraryId);
    insertParameters(db, { libraryId }, params);
  })();
}
