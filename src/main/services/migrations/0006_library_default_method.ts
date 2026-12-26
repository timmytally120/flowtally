import type { Migration } from './index';

/**
 * A project library's default method and NW set (by name, as setups name them). New
 * calculation setups in that project start with them.
 */
export const m0006LibraryDefaultMethod: Migration = {
  id: 6,
  name: 'library_default_method',
  sql: `
ALTER TABLE libraries ADD COLUMN default_method TEXT;
ALTER TABLE libraries ADD COLUMN default_nw_set TEXT;
`,
};
