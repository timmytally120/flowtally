import type Database from 'better-sqlite3';
import { resolveMethod } from './method';
import { renameInParameterSets } from './setup';
import { stmt } from './util';

export const MAX_LIBRARY_NAME = 200;

/** A library name as stored: trimmed, 1-200 characters. Throws otherwise. */
function checkLibraryName(name: string): string {
  const next = name.trim();
  if (next === '') throw new Error('A library name cannot be empty');
  if (next.length > MAX_LIBRARY_NAME) {
    throw new Error(`A library name can have at most ${MAX_LIBRARY_NAME} characters`);
  }
  return next;
}

/** Throws when another library (any kind; `exceptId` aside) has this name, ignoring case. */
function assertNameFree(db: Database.Database, name: string, exceptId = 0): void {
  const clash = stmt(
    db,
    'SELECT name FROM libraries WHERE id <> ? AND name = ? COLLATE NOCASE',
  ).get(exceptId, name) as { name: string } | undefined;
  if (clash) throw new Error(`A library named "${clash.name}" already exists`);
}

/**
 * Creates an empty project library. The name follows the rename rules (trimmed, 1-200
 * characters, unique ignoring case among all libraries). Returns the new id.
 */
export function createProjectLibrary(
  db: Database.Database,
  name: string,
  comment?: string,
): number {
  const next = checkLibraryName(name);
  const note = comment?.trim() ? comment.trim() : null;
  return db.transaction(() => {
    assertNameFree(db, next);
    const r = stmt(db, "INSERT INTO libraries (name, kind, comment) VALUES (?, 'project', ?)").run(
      next,
      note,
    );
    return Number(r.lastInsertRowid);
  })();
}

/**
 * Renames a library in one transaction. The name is trimmed, 1-200 characters and unique
 * (case-insensitively) among the other libraries. Setup products, parameter sets and method
 * references (setups, default methods) that name the old library follow.
 * Returns the stored name.
 */
export function renameLibrary(db: Database.Database, id: number, name: string): string {
  const next = checkLibraryName(name);
  return db.transaction(() => {
    const cur = stmt(db, 'SELECT name FROM libraries WHERE id = ?').get(id) as
      { name: string } | undefined;
    if (!cur) throw new Error(`Library ${id} does not exist`);
    assertNameFree(db, next, id);
    if (cur.name !== next) {
      stmt(db, 'UPDATE libraries SET name = ? WHERE id = ?').run(next, id);
      stmt(db, 'UPDATE setup_products SET project = ? WHERE project = ?').run(next, cur.name);
      renameInParameterSets(db, cur.name, next);
      // Method references name the library too.
      stmt(db, 'UPDATE calculation_setups SET method_library = ? WHERE method_library = ?').run(
        next,
        cur.name,
      );
      stmt(
        db,
        'UPDATE libraries SET default_method_library = ? WHERE default_method_library = ?',
      ).run(next, cur.name);
    }
    return next;
  })();
}

/**
 * Sets (or, with `ref` undefined, clears) a project library's default method and NW set.
 * The method is named as setups name it: with its library it must be that library's method;
 * without one the name must be unique, and is pinned to that method's library. The NW
 * set must belong to the method.
 */
export function setLibraryDefaultMethod(
  db: Database.Database,
  id: number,
  ref: { method: string; nwSet?: string; library?: string } | undefined,
): void {
  db.transaction(() => {
    const lib = stmt(db, 'SELECT kind FROM libraries WHERE id = ?').get(id) as
      { kind: string } | undefined;
    if (!lib) throw new Error(`Library ${id} does not exist`);
    if (lib.kind !== 'project') {
      throw new Error('Only a project library can have a default method');
    }
    if (ref === undefined) {
      stmt(
        db,
        `UPDATE libraries SET default_method = NULL, default_nw_set = NULL,
           default_method_library = NULL WHERE id = ?`,
      ).run(id);
      return;
    }
    const found = resolveMethod(db, ref.method, ref.library);
    if ('error' in found) {
      throw new Error(
        found.error === 'ambiguous-method'
          ? `Several libraries have a method named "${ref.method}". Choose one of them.`
          : ref.library === undefined
            ? `There is no method named "${ref.method}"`
            : found.message,
      );
    }
    if (
      ref.nwSet !== undefined &&
      !stmt(db, 'SELECT 1 FROM nw_sets WHERE method_id = ? AND name = ?').get(found.id, ref.nwSet)
    ) {
      throw new Error(`The method "${ref.method}" has no NW set named "${ref.nwSet}"`);
    }
    stmt(
      db,
      `UPDATE libraries SET default_method = ?, default_nw_set = ?, default_method_library = ?
       WHERE id = ?`,
    ).run(ref.method, ref.nwSet ?? null, found.library, id);
  })();
}
