import type Database from 'better-sqlite3';
import { PROJECT_PAGES, type ProjectPageKind, type ProjectPageTexts } from '../../../core/model';
import { stmt } from './util';

/** One row per project with any text; `fields` is a JSON object keyed by field id. */
const TABLE: Readonly<Record<ProjectPageKind, string>> = {
  'goal-scope': 'project_descriptions',
  interpretation: 'project_interpretations',
};

/** The texts of a project's page; `{}` when none are stored. */
export function loadProjectTexts<K extends ProjectPageKind>(
  db: Database.Database,
  page: K,
  libraryId: number,
): ProjectPageTexts<K> {
  const r = stmt(db, `SELECT fields FROM ${TABLE[page]} WHERE library_id = ?`).get(libraryId) as
    { fields: string } | undefined;
  if (!r) return {};
  try {
    return PROJECT_PAGES[page].read(JSON.parse(r.fields));
  } catch {
    return {};
  }
}

/** Replaces a page's texts; none at all removes the row. They are not checked again. */
export function replaceProjectTexts<K extends ProjectPageKind>(
  db: Database.Database,
  page: K,
  libraryId: number,
  texts: ProjectPageTexts<K>,
): void {
  const compact = PROJECT_PAGES[page].compact(texts);
  if (Object.keys(compact).length === 0) {
    stmt(db, `DELETE FROM ${TABLE[page]} WHERE library_id = ?`).run(libraryId);
    return;
  }
  stmt(
    db,
    `INSERT INTO ${TABLE[page]} (library_id, fields) VALUES (?, ?)
     ON CONFLICT (library_id) DO UPDATE SET fields = excluded.fields`,
  ).run(libraryId, JSON.stringify(compact));
}
