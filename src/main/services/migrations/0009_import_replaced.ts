import type { Migration } from './index';

/**
 * How many records of each kind an import replaced in its library (JSON, e.g.
 * `{"process":2}`). NULL for imports recorded before this migration.
 */
export const m0009ImportReplaced: Migration = {
  id: 9,
  name: 'import_replaced',
  sql: `ALTER TABLE imports ADD COLUMN replaced_json TEXT;`,
};
