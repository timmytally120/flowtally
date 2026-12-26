import type { Migration } from './index';

/**
 * A project's interpretation, stored like its goal and scope: one row per project with any text, a
 * JSON object keyed by the ids in `core/model/interpretation.ts`.
 */
export const m0012ProjectInterpretation: Migration = {
  id: 12,
  name: 'project_interpretation',
  sql: `
CREATE TABLE project_interpretations (
  library_id INTEGER PRIMARY KEY REFERENCES libraries(id) ON DELETE CASCADE,
  fields TEXT NOT NULL
);
`,
};
