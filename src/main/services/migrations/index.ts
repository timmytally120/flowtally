import type Database from 'better-sqlite3';
import { m0001Init } from './0001_init';
import { m0002CoreModel } from './0002_core_model';
import { m0003OpenFormats } from './0003_open_formats';
import { m0004Ai } from './0004_ai';
import { m0005WasteSearch } from './0005_waste_search';
import { m0006LibraryDefaultMethod } from './0006_library_default_method';
import { m0007ProjectDescription } from './0007_project_description';
import { m0008ProjectLibraries } from './0008_project_libraries';
import { m0009ImportReplaced } from './0009_import_replaced';
import { m0010MethodLibrary } from './0010_method_library';
import { m0011DatabaseParameters } from './0011_database_parameters';
import { m0012ProjectInterpretation } from './0012_project_interpretation';
import { m0013SetupParameterSets } from './0013_setup_parameter_sets';

/**
 * Schema migrations, applied in ascending `id` order. Each one runs in its own
 * transaction and is recorded in `schema_migrations`. Never edit or renumber a
 * migration that has shipped; add a new one instead.
 */
export interface Migration {
  readonly id: number;
  readonly name: string;
  readonly sql: string;
  /** Data changes SQL can't express; runs after `sql`, in the same transaction. */
  readonly run?: (db: Database.Database) => void;
}

export const MIGRATIONS: readonly Migration[] = [
  m0001Init,
  m0002CoreModel,
  m0003OpenFormats,
  m0004Ai,
  m0005WasteSearch,
  m0006LibraryDefaultMethod,
  m0007ProjectDescription,
  m0008ProjectLibraries,
  m0009ImportReplaced,
  m0010MethodLibrary,
  m0011DatabaseParameters,
  m0012ProjectInterpretation,
  m0013SetupParameterSets,
];
