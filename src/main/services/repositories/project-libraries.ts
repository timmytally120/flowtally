import type Database from 'better-sqlite3';
import type { Library } from '../../../core/model';
import { stmt } from './util';

type LibraryKind = Library['kind'];

/**
 * A project's libraries: an ordered list of other libraries the project links to after itself. No
 * saved list (or an empty one) means the default: every aggregated library in id order.
 */

export interface LibraryRow {
  readonly id: number;
  readonly name: string;
  readonly kind: LibraryKind;
}

/** The saved list of a project, in order; empty when none is saved. */
export function loadProjectLibraries(db: Database.Database, projectId: number): LibraryRow[] {
  return stmt(
    db,
    `SELECT l.id, l.name, l.kind FROM project_libraries pl JOIN libraries l ON l.id = pl.library_id
     WHERE pl.project_id = ? ORDER BY pl.position`,
  ).all(projectId) as LibraryRow[];
}

/** Replaces a project's saved list; an empty list removes it (back to the default). Ids unchecked. */
export function replaceProjectLibraries(
  db: Database.Database,
  projectId: number,
  libraryIds: readonly number[],
): void {
  db.transaction(() => {
    stmt(db, 'DELETE FROM project_libraries WHERE project_id = ?').run(projectId);
    const insert = stmt(
      db,
      'INSERT INTO project_libraries (project_id, library_id, position) VALUES (?, ?, ?)',
    );
    libraryIds.forEach((id, i) => insert.run(projectId, id, i));
  })();
}

/** Every aggregated library, in id order: a project's default list. */
export function aggregatedLibraries(db: Database.Database): LibraryRow[] {
  return stmt(
    db,
    "SELECT id, name, kind FROM libraries WHERE kind = 'aggregated' ORDER BY id",
  ).all() as LibraryRow[];
}

/**
 * The libraries a project links to after itself: its saved list, or the default when none is
 * saved. A library that isn't a project has no list, so it always gets the default.
 */
export function linkedLibraries(
  db: Database.Database,
  library: { id: number; kind: LibraryKind },
): { libraries: LibraryRow[]; isDefault: boolean } {
  const saved = library.kind === 'project' ? loadProjectLibraries(db, library.id) : [];
  if (saved.length > 0) return { libraries: saved, isDefault: false };
  return {
    libraries: aggregatedLibraries(db).filter((l) => l.id !== library.id),
    isDefault: true,
  };
}

/** A library by name, or `undefined`. */
export function libraryRowByName(db: Database.Database, name: string): LibraryRow | undefined {
  return stmt(db, 'SELECT id, name, kind FROM libraries WHERE name = ?').get(name) as
    LibraryRow | undefined;
}

/** A library by id, or `undefined`. */
export function libraryRowById(db: Database.Database, id: number): LibraryRow | undefined {
  return stmt(db, 'SELECT id, name, kind FROM libraries WHERE id = ?').get(id) as
    LibraryRow | undefined;
}

/** A library's link order: itself, then the libraries it links to. */
export function linkOrderOf(db: Database.Database, library: LibraryRow): LibraryRow[] {
  return linkOrderOfAll(db, [library]);
}

/** The link order of several libraries calculated together: themselves, then each one's list. */
export function linkOrderOfAll(db: Database.Database, own: readonly LibraryRow[]): LibraryRow[] {
  const order = new Map<number, LibraryRow>();
  for (const l of [...own, ...own.flatMap((o) => linkedLibraries(db, o).libraries)]) {
    if (!order.has(l.id)) order.set(l.id, l);
  }
  return [...order.values()];
}

/** What the Libraries page shows (`project-libraries:get`). */
export function projectLibrariesDoc(
  db: Database.Database,
  libraryId: number,
): {
  libraryId: number;
  library: string;
  kind: LibraryKind;
  editable: boolean;
  linked: LibraryRow[];
  isDefault: boolean;
  available: LibraryRow[];
} {
  const l = libraryRowById(db, libraryId);
  if (!l) throw new Error(`No library with id ${libraryId}`);
  const { libraries, isDefault } = linkedLibraries(db, l);
  const available = (
    stmt(
      db,
      'SELECT id, name, kind FROM libraries ORDER BY name COLLATE NOCASE, id',
    ).all() as LibraryRow[]
  ).filter((x) => x.id !== libraryId);
  return {
    libraryId,
    library: l.name,
    kind: l.kind,
    editable: l.kind === 'project',
    linked: libraries,
    isDefault,
    available,
  };
}
