import type Database from 'better-sqlite3';
import type {
  GoalScopeDoc,
  InterpretationDoc,
  ParametersDoc,
  ProcessDoc,
  SetupDoc,
  StageDoc,
} from '../../../shared/dto';
import { loadDatabaseParameters } from './database-parameters';
import { loadParameters } from './parameters';
import { loadProcess } from './process';
import { loadProjectTexts } from './project-texts';
import { loadCalculationSetup } from './setup';
import { loadProductStage } from './stage';
import { stmt } from './util';

interface LibRow {
  library_id: number;
  library: string;
  kind: string;
}

function libraryOf(db: Database.Database, table: string, id: number, what: string): LibRow {
  const r = stmt(
    db,
    `SELECT t.library_id, l.name AS library, l.kind FROM ${table} t
     JOIN libraries l ON l.id = t.library_id WHERE t.id = ?`,
  ).get(id) as LibRow | undefined;
  if (!r) throw new Error(`No ${what} with id ${id}`);
  return r;
}

export function processDoc(db: Database.Database, id: number): ProcessDoc {
  const l = libraryOf(db, 'processes', id, 'process');
  return {
    id,
    libraryId: l.library_id,
    library: l.library,
    editable: l.kind === 'project',
    process: loadProcess(db, id),
  };
}

export function stageDoc(db: Database.Database, id: number): StageDoc {
  const l = libraryOf(db, 'product_stages', id, 'product stage');
  return {
    id,
    libraryId: l.library_id,
    library: l.library,
    editable: l.kind === 'project',
    stage: loadProductStage(db, id),
  };
}

export function setupDoc(db: Database.Database, id: number): SetupDoc {
  const l = libraryOf(db, 'calculation_setups', id, 'calculation setup');
  return {
    id,
    libraryId: l.library_id,
    library: l.library,
    editable: l.kind === 'project',
    setup: loadCalculationSetup(db, id),
  };
}

export function parametersDoc(db: Database.Database, libraryId: number): ParametersDoc {
  const l = stmt(db, 'SELECT name, kind FROM libraries WHERE id = ?').get(libraryId) as
    { name: string; kind: string } | undefined;
  if (!l) throw new Error(`No library with id ${libraryId}`);
  return {
    libraryId,
    library: l.name,
    editable: l.kind === 'project',
    parameters: loadParameters(db, libraryId),
    database: loadDatabaseParameters(db),
  };
}

export function interpretationDoc(db: Database.Database, libraryId: number): InterpretationDoc {
  const l = stmt(db, 'SELECT name, kind FROM libraries WHERE id = ?').get(libraryId) as
    { name: string; kind: string } | undefined;
  if (!l) throw new Error(`No library with id ${libraryId}`);
  return {
    libraryId,
    library: l.name,
    editable: l.kind === 'project',
    fields: loadProjectTexts(db, 'interpretation', libraryId),
  };
}

export function goalScopeDoc(db: Database.Database, libraryId: number): GoalScopeDoc {
  const l = stmt(
    db,
    `SELECT name, kind, default_method, default_nw_set, default_method_library
     FROM libraries WHERE id = ?`,
  ).get(libraryId) as
    | {
        name: string;
        kind: string;
        default_method: string | null;
        default_nw_set: string | null;
        default_method_library: string | null;
      }
    | undefined;
  if (!l) throw new Error(`No library with id ${libraryId}`);
  return {
    libraryId,
    library: l.name,
    editable: l.kind === 'project',
    fields: loadProjectTexts(db, 'goal-scope', libraryId),
    ...(l.default_method !== null && {
      defaultMethod: {
        method: l.default_method,
        ...(l.default_nw_set !== null && { nwSet: l.default_nw_set }),
        ...(l.default_method_library !== null && { library: l.default_method_library }),
      },
    }),
  };
}
