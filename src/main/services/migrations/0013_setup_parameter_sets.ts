import type { Migration } from './index';

/**
 * A calculation setup's parameter sets, a JSON `ParameterSets`;
 * NULL without sets. The parameters are named, not linked: one that is gone stays listed, and the
 * setup says so.
 */
export const m0013SetupParameterSets: Migration = {
  id: 13,
  name: 'setup_parameter_sets',
  sql: 'ALTER TABLE calculation_setups ADD COLUMN parameter_sets_json TEXT;',
};
