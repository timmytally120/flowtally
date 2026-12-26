import type { Migration } from './index';

/** Marks a file as a database of this app (`inspectDatabase`): it must never change. */
export const FIRST_MIGRATION = 'flowtally-init';

/** Empty first migration: establishes the migrations table and schema version 1. */
export const m0001Init: Migration = {
  id: 1,
  name: FIRST_MIGRATION,
  sql: '',
};
