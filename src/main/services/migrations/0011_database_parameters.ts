import type Database from 'better-sqlite3';
import {
  createDatabaseScope,
  parseExpression,
  referencedNames,
} from '../../../core/engine/expressions';
import {
  describeParameter,
  parameterKey,
  sameParameterDefinition,
  type Parameter,
} from '../../../core/model';
import { toParameter, type ParameterRow } from '../repositories/parameters';
import type { Migration } from './index';

/** A database parameter as versions up to 10 stored it: in the library it was imported with. */
type Row = ParameterRow & { id: number; library_id: number };
interface Entry {
  readonly row: Row;
  readonly parameter: Parameter;
}

const IN_LIBRARY = 'process_id IS NULL AND stage_id IS NULL';

/** The names an expression uses, as keys; none when it can't be read. */
function dependencies(p: Parameter): string[] {
  if (p.kind === 'input') return [];
  try {
    return [...referencedNames(parseExpression(p.expression))].map(parameterKey);
  } catch {
    return [];
  }
}

/**
 * Moves the libraries' database parameters to the database's one list. The first definition of a
 * name counts (libraries by age, then file order). A library that calculated with another value
 * keeps it: as project parameters, for the names it defined differently and for the ones it
 * calculated from those.
 */
function mergeDatabaseParameters(db: Database.Database): void {
  const rows = db
    .prepare(
      `SELECT * FROM parameters WHERE scope = 'database' AND ${IN_LIBRARY}
       ORDER BY library_id, idx, id`,
    )
    .all() as Row[];
  const winners = new Map<string, Entry>();
  const libraries = new Map<number, Map<string, Entry>>();
  for (const row of rows) {
    const entry: Entry = { row, parameter: toParameter(row) };
    const key = parameterKey(row.name);
    if (!winners.has(key)) winners.set(key, entry);
    const own = libraries.get(row.library_id) ?? new Map<string, Entry>();
    libraries.set(row.library_id, own);
    // Of two in one library, calculations used the first.
    if (!own.has(key)) own.set(key, entry);
  }

  const insert = db.prepare(
    `INSERT INTO database_parameters
       (idx, kind, name, value, expression, dist, sd2, min, max, hidden, comment)
     VALUES (@idx, @kind, @name, @value, @expression, @dist, @sd2, @min, @max, @hidden, @comment)`,
  );
  [...winners.values()].forEach(({ row }, idx) => insert.run({ ...row, idx }));

  const keep = db.prepare(
    `UPDATE parameters SET scope = 'project', kind = @kind, value = @value,
       expression = @expression, comment = @comment WHERE id = @id`,
  );
  const projectNames = db.prepare(
    `SELECT name FROM parameters WHERE library_id = ? AND scope = 'project' AND ${IN_LIBRARY}`,
  );
  for (const [libraryId, own] of libraries) {
    /** Whether the library's value of `key` may differ from the database's. */
    const known = new Map<string, boolean>();
    const differs = (key: string): boolean => {
      const entry = own.get(key);
      if (!entry) return false;
      const seen = known.get(key);
      if (seen !== undefined) return seen;
      known.set(key, false); // a cycle fails either way
      const result =
        !sameParameterDefinition(entry.parameter, winners.get(key)!.parameter) ||
        dependencies(entry.parameter).some(differs);
      known.set(key, result);
      return result;
    };
    const kept = [...own.keys()].filter(differs);
    if (kept.length === 0) continue;

    const project = new Set(
      (projectNames.all(libraryId) as { name: string }[]).map((r) => parameterKey(r.name)),
    );
    const scope = createDatabaseScope([...own.values()].map((e) => e.parameter));
    for (const key of kept) {
      // The library's own project parameter hid the database one from its processes already.
      if (project.has(key)) continue;
      const { row, parameter } = own.get(key)!;
      let { kind, value, expression } = row;
      let note = `Own value, kept when database parameters became one list for the whole database, which has ${describeParameter(winners.get(key)!.parameter)}.`;
      // As a project parameter, the formula would see the project's parameters: keep its result.
      if (dependencies(parameter).some((d) => project.has(d))) {
        try {
          const result = scope.lookup(key);
          if (result !== undefined) {
            note += ` Was calculated: ${expression}.`;
            [kind, value, expression] = ['input', result, null];
          }
        } catch {
          // It failed before too: keep the formula.
        }
      }
      keep.run({
        id: row.id,
        kind,
        value,
        expression,
        comment: row.comment ? `${row.comment} (${note})` : note,
      });
    }
  }
  db.prepare(`DELETE FROM parameters WHERE scope = 'database' AND ${IN_LIBRARY}`).run();
}

/**
 * Database parameters belong to the whole database, one per name (B24). They leave the libraries
 * they were imported with for a table of their own.
 */
export const m0011DatabaseParameters: Migration = {
  id: 11,
  name: 'database_parameters',
  sql: `
CREATE TABLE database_parameters (
  id INTEGER PRIMARY KEY,
  idx INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('input','calculated')),
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  value REAL,
  expression TEXT,
  dist TEXT CHECK (dist IS NULL OR dist IN ('undefined','lognormal','normal','triangle','uniform')),
  sd2 REAL, min REAL, max REAL,
  hidden INTEGER NOT NULL DEFAULT 0,
  comment TEXT
);
`,
  run: mergeDatabaseParameters,
};
