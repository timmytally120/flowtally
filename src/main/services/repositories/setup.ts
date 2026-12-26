import type Database from 'better-sqlite3';
import {
  parameterRefKey,
  type CalculationSetup,
  type ParameterSets,
  type SetupProduct,
} from '../../../core/model';
import { uniqueMethodLibrary } from './method';
import { deleteReplaceMatches, findReplaceMatches, replaceKeysOf } from './replace-match';
import { bool, optional, stmt } from './util';

/**
 * Saves an imported calculation setup, replacing one of the same name in the library; returns its
 * id. The replaced one's parameter sets stay when the new one has none: no file format we read
 * carries them, so an import would lose them for good.
 */
export function saveCalculationSetup(
  db: Database.Database,
  libraryId: number,
  s: CalculationSetup,
): number {
  return db.transaction(() => {
    let setup = s;
    for (const key of replaceKeysOf({ type: 'calculationSetup', setup: s })) {
      for (const { id } of findReplaceMatches(db, libraryId, key)) {
        const { parameterSets } = loadCalculationSetup(db, id);
        if (parameterSets && !setup.parameterSets) setup = { ...setup, parameterSets };
      }
      deleteReplaceMatches(db, libraryId, key);
    }
    return writeSetup(db, libraryId, setup, undefined);
  })();
}

function checkSetupName(
  db: Database.Database,
  libraryId: number,
  name: string,
  exceptId = -1,
): void {
  const taken = stmt(
    db,
    'SELECT 1 FROM calculation_setups WHERE library_id = ? AND name = ? AND id <> ?',
  ).get(libraryId, name, exceptId);
  if (taken) throw new Error(`A setup named ${name} already exists in this library`);
}

/** Creates a setup; an existing setup of the same name in the library is an error. */
export function createSetup(db: Database.Database, libraryId: number, s: CalculationSetup): number {
  return db.transaction(() => {
    checkSetupName(db, libraryId, s.name);
    return writeSetup(db, libraryId, s, undefined);
  })();
}

/** Re-inserts a setup under a given id (undo of a delete); the id must be free. */
export function insertSetupWithId(
  db: Database.Database,
  id: number,
  libraryId: number,
  s: CalculationSetup,
): void {
  db.transaction(() => {
    checkSetupName(db, libraryId, s.name);
    writeSetup(db, libraryId, s, id);
  })();
}

/** Rewrites a setup, keeping its id and library; renaming onto an existing name is an error. */
export function replaceSetup(db: Database.Database, id: number, s: CalculationSetup): void {
  db.transaction(() => {
    const libraryId = getSetupLibraryId(db, id);
    if (libraryId === undefined) throw new Error(`No calculation setup with id ${id}`);
    checkSetupName(db, libraryId, s.name, id);
    stmt(db, 'DELETE FROM calculation_setups WHERE id = ?').run(id);
    writeSetup(db, libraryId, s, id);
  })();
}

export function deleteSetup(db: Database.Database, id: number): void {
  stmt(db, 'DELETE FROM calculation_setups WHERE id = ?').run(id);
}

export function getSetupLibraryId(db: Database.Database, id: number): number | undefined {
  return (
    stmt(db, 'SELECT library_id FROM calculation_setups WHERE id = ?').get(id) as
      { library_id: number } | undefined
  )?.library_id;
}

export interface SetupListItem {
  id: number;
  libraryId: number;
  library: string;
  name: string;
  calculation: CalculationSetup['calculation'];
  method?: string;
  nwSet?: string;
  productCount: number;
}

/** Setups of one library (or all), ordered by library then name. */
export function listSetups(db: Database.Database, libraryId?: number): SetupListItem[] {
  const rows = stmt(
    db,
    `SELECT s.id, s.library_id, l.name AS library, s.name, s.calculation, s.method, s.nw_set,
       (SELECT COUNT(*) FROM setup_products sp WHERE sp.setup_id = s.id) AS n
     FROM calculation_setups s JOIN libraries l ON l.id = s.library_id
     WHERE (? IS NULL OR s.library_id = ?) ORDER BY l.name, s.name COLLATE NOCASE, s.id`,
  ).all(libraryId ?? null, libraryId ?? null) as {
    id: number;
    library_id: number;
    library: string;
    name: string;
    calculation: string;
    method: string | null;
    nw_set: string | null;
    n: number;
  }[];
  return rows.map((r) => ({
    id: r.id,
    libraryId: r.library_id,
    library: r.library,
    name: r.name,
    calculation: r.calculation as CalculationSetup['calculation'],
    ...optional('method', r.method),
    ...optional('nwSet', r.nw_set),
    productCount: r.n,
  }));
}

const hasParameterSets = (s: ParameterSets | undefined): boolean =>
  s !== undefined && s.parameters.length + s.sets.length > 0;

/**
 * Lets the setups' parameter sets follow a library's new name. A parameter that already named it is
 * left over from a deleted library; it makes way when the renamed one is in the sets too.
 */
export function renameInParameterSets(db: Database.Database, from: string, to: string): void {
  const rows = stmt(
    db,
    'SELECT id, parameter_sets_json AS json FROM calculation_setups WHERE parameter_sets_json IS NOT NULL',
  ).all() as { id: number; json: string }[];
  for (const { id, json } of rows) {
    const s = JSON.parse(json) as ParameterSets;
    if (!s.parameters.some((p) => p.library === from)) continue;
    const renamed = s.parameters.map((p) => (p.library === from ? { ...p, library: to } : p));
    const moved = new Set(
      renamed.filter((_, i) => s.parameters[i]!.library === from).map(parameterRefKey),
    );
    const stays = renamed.map(
      (p, i) => s.parameters[i]!.library === from || !moved.has(parameterRefKey(p)),
    );
    const next: ParameterSets = {
      parameters: renamed.filter((_, i) => stays[i]),
      sets: s.sets.map((x) => ({ ...x, values: x.values.filter((_, i) => stays[i]) })),
    };
    stmt(db, 'UPDATE calculation_setups SET parameter_sets_json = ? WHERE id = ?').run(
      JSON.stringify(next),
      id,
    );
  }
}

function writeSetup(
  db: Database.Database,
  libraryId: number,
  s: CalculationSetup,
  explicitId: number | undefined,
): number {
  return db.transaction(() => {
    // A reference by name alone (from a file) is pinned to the only method of that name.
    const methodLibrary =
      s.method && (s.method.library ?? uniqueMethodLibrary(db, s.method.method));
    const id = Number(
      stmt(
        db,
        `INSERT INTO calculation_setups (id, library_id, name, comment, calculation, method,
           nw_set, method_library, per_sub_compartment, exclude_infrastructure,
           exclude_long_term, chart_options_json, parameter_sets_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        explicitId ?? null,
        libraryId,
        s.name,
        s.comment ?? null,
        s.calculation,
        s.method?.method ?? null,
        s.method?.nwSet ?? null,
        methodLibrary ?? null,
        bool(s.perSubCompartment),
        bool(s.excludeInfrastructure),
        bool(s.excludeLongTerm),
        JSON.stringify(s.chartOptions),
        hasParameterSets(s.parameterSets) ? JSON.stringify(s.parameterSets) : null,
      ).lastInsertRowid,
    );
    const ins = stmt(
      db,
      `INSERT INTO setup_products (setup_id, idx, amount, unit, product, project, comment)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    s.products.forEach((p, i) =>
      ins.run(id, i, p.amount, p.unit, p.product, p.project, p.comment ?? null),
    );
    return id;
  })();
}

export function loadCalculationSetup(db: Database.Database, id: number): CalculationSetup {
  const r = stmt(
    db,
    `SELECT name, comment, calculation, method, nw_set, method_library, per_sub_compartment,
       exclude_infrastructure, exclude_long_term, chart_options_json,
       parameter_sets_json
     FROM calculation_setups WHERE id = ?`,
  ).get(id) as
    | {
        name: string;
        comment: string | null;
        calculation: string;
        method: string | null;
        nw_set: string | null;
        method_library: string | null;
        per_sub_compartment: number;
        exclude_infrastructure: number;
        exclude_long_term: number;
        chart_options_json: string;
        parameter_sets_json: string | null;
      }
    | undefined;
  if (!r) throw new Error(`No calculation setup with id ${id}`);
  const products = (
    stmt(
      db,
      'SELECT amount, unit, product, project, comment FROM setup_products WHERE setup_id = ? ORDER BY idx',
    ).all(id) as {
      amount: number;
      unit: string;
      product: string;
      project: string;
      comment: string | null;
    }[]
  ).map((p): SetupProduct => ({
    amount: p.amount,
    unit: p.unit,
    product: p.product,
    project: p.project,
    ...optional('comment', p.comment),
  }));
  return {
    name: r.name,
    ...optional('comment', r.comment),
    calculation: r.calculation as CalculationSetup['calculation'],
    ...(r.method !== null && {
      method: {
        method: r.method,
        ...optional('nwSet', r.nw_set),
        ...optional('library', r.method_library),
      },
    }),
    products,
    perSubCompartment: r.per_sub_compartment === 1,
    excludeInfrastructure: r.exclude_infrastructure === 1,
    excludeLongTerm: r.exclude_long_term === 1,
    chartOptions: JSON.parse(r.chart_options_json) as Record<string, string>,
    ...(r.parameter_sets_json !== null && {
      parameterSets: JSON.parse(r.parameter_sets_json) as ParameterSets,
    }),
  };
}
