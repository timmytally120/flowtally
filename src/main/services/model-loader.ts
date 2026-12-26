import type Database from 'better-sqlite3';
import type { LcaModel, LibraryData } from '../../core/engine/model';
import {
  applyMapping,
  createMappingSession,
  createRuleIndex,
  type ApplyResult,
  type MappingSession,
} from '../../core/mapping';
import type { CalculationSetup, ElementaryFlow, Method } from '../../core/model';
import {
  getLibraryId,
  libraryRowByName,
  linkOrderOfAll,
  listFlows,
  loadRules,
  loadCalculationSetup,
  loadDatabaseParameters,
  loadMethod,
  loadParameters,
  loadProcess,
  loadProductStage,
  loadUnitTable,
  resolveMethod,
} from './repositories';
import { stmt } from './repositories/util';

export { resolveMethod, type MethodResolution } from './repositories';

/**
 * Loads the named libraries, in link-preference order, as an engine model (Electron-free), with
 * the database's parameters, which every library sees.
 * Throws when a library doesn't exist.
 */
export function loadModel(db: Database.Database, libraryNames: readonly string[]): LcaModel {
  const libraries: LibraryData[] = libraryNames.map((name) => {
    const id = getLibraryId(db, name);
    if (id === undefined) throw new Error(`No library named "${name}"`);
    const processIds = stmt(db, 'SELECT id FROM processes WHERE library_id = ? ORDER BY id').all(
      id,
    ) as {
      id: number;
    }[];
    const stageIds = stmt(db, 'SELECT id FROM product_stages WHERE library_id = ? ORDER BY id').all(
      id,
    ) as {
      id: number;
    }[];
    return {
      name,
      processes: processIds.map((r) => loadProcess(db, r.id)),
      stages: stageIds.map((r) => loadProductStage(db, r.id)),
      parameters: loadParameters(db, id),
    };
  });
  return {
    units: loadUnitTable(db),
    libraries,
    databaseParameters: loadDatabaseParameters(db),
  };
}

/** A calculation setup by name, with the library that holds it. A name used in several libraries is ambiguous. */
export function findSetup(
  db: Database.Database,
  name: string,
): { setup: CalculationSetup; library: string } | undefined {
  const rows = stmt(
    db,
    `SELECT s.id, l.name AS library FROM calculation_setups s JOIN libraries l ON l.id = s.library_id
     WHERE s.name = ? ORDER BY s.id`,
  ).all(name) as { id: number; library: string }[];
  if (rows.length > 1) {
    throw new Error(
      `Setup "${name}" exists in several libraries: ${rows.map((r) => r.library).join(', ')}`,
    );
  }
  const row = rows[0];
  return row && { setup: loadCalculationSetup(db, row.id), library: row.library };
}

/** Id of a method by exact name (`resolveMethod`), as `findMethod`. */
export function findMethodId(
  db: Database.Database,
  name: string,
  library?: string,
): number | undefined {
  const r = resolveMethod(db, name, library);
  if ('id' in r) return r.id;
  if (r.error === 'ambiguous-method') throw new Error(r.message);
  return undefined;
}

/**
 * A method by exact name, optionally only in one library (`resolveMethod`). Undefined when there
 * is none; throws when the name alone matches several libraries' methods.
 */
export function findMethod(
  db: Database.Database,
  name: string,
  library?: string,
): Method | undefined {
  const r = resolveMethod(db, name, library);
  if ('id' in r) return loadMethod(db, r.id);
  if (r.error === 'ambiguous-method') throw new Error(r.message);
  return undefined;
}

/**
 * The default link-preference libraries of a setup: its products' projects in line order, then each
 * one's libraries in the same order (a project's saved list, or every aggregated library in id
 * order when none is saved; a library that isn't a project always gets the aggregated ones).
 * Duplicates and names that don't exist are left out. Without saved lists this is the products'
 * projects, then every aggregated library.
 */
export function defaultLibraries(db: Database.Database, setup: CalculationSetup): string[] {
  const own = [...new Set(setup.products.map((p) => p.project))]
    .map((name) => libraryRowByName(db, name))
    .filter((l) => l !== undefined);
  return linkOrderOfAll(db, own).map((l) => l.name);
}

/**
 * Whether a calculation needs flow mapping: some chosen library has open-format elementary flows
 * (with a flow UUID), or the method's factors carry flow UUIDs. Data entered in the app
 * alone never does, so its calculations use the flows exactly as they are.
 */
export function needsMapping(
  db: Database.Database,
  libraryNames: readonly string[],
  methodId: number | undefined,
): boolean {
  // Per process of the library (exchanges are keyed by process), so a library without them is never
  // compared against the millions of open-format exchanges of others.
  const exchanges = stmt(
    db,
    `SELECT 1 FROM processes p JOIN libraries l ON l.id = p.library_id
     WHERE l.name = ? AND EXISTS (SELECT 1 FROM exchanges e
       WHERE e.process_id = p.id AND e.flow_uuid IS NOT NULL) LIMIT 1`,
  );
  if (libraryNames.some((name) => exchanges.get(name) !== undefined)) return true;
  if (methodId === undefined) return false;
  return (
    stmt(
      db,
      `SELECT 1 FROM cfs c JOIN impact_categories i ON i.id = c.impact_category_id
       WHERE i.method_id = ? AND c.flow_uuid IS NOT NULL LIMIT 1`,
    ).get(methodId) !== undefined
  );
}

/** Every stored elementary flow by UUID (open-format master data). */
export function loadFlowIndex(db: Database.Database): Map<string, ElementaryFlow> {
  return new Map(listFlows(db).map((f) => [f.uuid, f]));
}

export interface MappingLoadOptions {
  /** Apply proposed rules as well as accepted ones (coverage always reports both). */
  readonly includeProposed?: boolean;
}

/**
 * A mapping session for one method: every stored rule (proposed ones included, so coverage can
 * report them), the unit table and the flow master data.
 */
export function loadMappingSession(db: Database.Database, method: Method): MappingSession {
  return createMappingSession(method, {
    rules: createRuleIndex(loadRules(db), { includeProposed: true }),
    units: loadUnitTable(db),
    flows: loadFlowIndex(db),
  });
}

/**
 * `loadModel` with mapping at calculation: elementary exchanges are translated into the
 * method's flows by the stored rules before the engine sees them.
 */
export function loadMappedModel(
  db: Database.Database,
  libraryNames: readonly string[],
  method: Method,
  opts: MappingLoadOptions = {},
): ApplyResult {
  return applyMapping(loadModel(db, libraryNames), loadMappingSession(db, method), opts);
}
