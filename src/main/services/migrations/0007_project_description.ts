import type { Migration } from './index';

/**
 * A project's goal and scope. One row per project library; the fields are a JSON object keyed by
 * the spec's field ids (`core/model/goal-scope.ts`), so a new field needs no migration. A project
 * without a description has no row.
 */
export const m0007ProjectDescription: Migration = {
  id: 7,
  name: 'project_description',
  sql: `
CREATE TABLE project_descriptions (
  library_id INTEGER PRIMARY KEY REFERENCES libraries(id) ON DELETE CASCADE,
  fields TEXT NOT NULL
);
`,
};
