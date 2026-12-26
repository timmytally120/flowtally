import type { Migration } from './index';

/**
 * A project's libraries, in link-preference order. A project without rows uses the default (every
 * aggregated library). Lists hold ids, so renaming a library changes nothing and deleting one
 * removes it from every list.
 */
export const m0008ProjectLibraries: Migration = {
  id: 8,
  name: 'project_libraries',
  sql: `
CREATE TABLE project_libraries (
  project_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  PRIMARY KEY (project_id, library_id),
  CHECK (project_id <> library_id)
);
CREATE INDEX project_libraries_library ON project_libraries(library_id);
`,
};
