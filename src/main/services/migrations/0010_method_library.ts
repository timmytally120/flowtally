import type { Migration } from './index';

/**
 * A setup's method, and a project's default method, also name the method's library, so two
 * libraries' methods of one name are two choices. NULL means "by name alone" (references from files
 * that name none, and those stored before this migration). Every stored reference whose name is
 * unique today is pinned to that method's library, so a same-named method imported later can't make
 * it ambiguous; references that are already ambiguous stay NULL, and calculating them stops with a
 * message until the setup chooses one.
 */
export const m0010MethodLibrary: Migration = {
  id: 10,
  name: 'method_library',
  sql: `
ALTER TABLE calculation_setups ADD COLUMN method_library TEXT;
ALTER TABLE libraries ADD COLUMN default_method_library TEXT;

UPDATE calculation_setups SET method_library = (
  SELECT l.name FROM methods m JOIN libraries l ON l.id = m.library_id
  WHERE m.name = calculation_setups.method)
WHERE method IS NOT NULL
  AND (SELECT COUNT(*) FROM methods m WHERE m.name = calculation_setups.method) = 1;

UPDATE libraries SET default_method_library = (
  SELECT l.name FROM methods m JOIN libraries l ON l.id = m.library_id
  WHERE m.name = libraries.default_method)
WHERE default_method IS NOT NULL
  AND (SELECT COUNT(*) FROM methods m WHERE m.name = libraries.default_method) = 1;
`,
};
