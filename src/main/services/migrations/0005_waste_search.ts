import type { Migration } from './index';

/**
 * Waste treatment and waste scenario outputs become searchable products. From now on
 * `writeProcess` adds the waste output's name to `process_fts.products`; this migration does the
 * same for the processes already stored.
 */
export const m0005WasteSearch: Migration = {
  id: 5,
  name: 'waste_search',
  sql: `
UPDATE process_fts
SET products = trim(products || ' ' ||
  (SELECT wo.name FROM process_waste_output wo WHERE wo.process_id = process_fts.rowid))
WHERE rowid IN (SELECT process_id FROM process_waste_output);
`,
};
