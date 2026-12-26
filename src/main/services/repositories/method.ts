import type Database from 'better-sqlite3';
import type {
  CharacterizationFactor,
  Compartment,
  DamageCategory,
  ImpactCategory,
  Method,
  NwSet,
  NwValue,
  UnitTable,
} from '../../../core/model';
import { deleteReplaceMatches, replaceKeysOf } from './replace-match';
import { bool, optional, stmt } from './util';

/**
 * Saves a method, replacing one of the same name in the library. With `units`, each CF also gets
 * its value per reference unit. Returns the number of CFs left without a reference value (unknown
 * unit, or no unit table).
 */
export function saveMethod(
  db: Database.Database,
  libraryId: number,
  m: Method,
  units?: UnitTable,
): number {
  return db.transaction(() => {
    for (const key of replaceKeysOf({ type: 'method', method: m })) {
      deleteReplaceMatches(db, libraryId, key);
    }
    return writeMethod(db, libraryId, m, units, undefined).missing;
  })();
}

/**
 * Inserts a method with a given id (it must be free), for Undo and Redo of a copy or delete.
 * Its factors get new row ids, in stored order.
 */
export function insertMethodWithId(
  db: Database.Database,
  id: number,
  libraryId: number,
  m: Method,
  units?: UnitTable,
): void {
  db.transaction(() => void writeMethod(db, libraryId, m, units, id))();
}

/**
 * Copies a method (categories, factors, damage and NW sets) into a library under `name`.
 * Refuses a name the library already has, so nothing is replaced. Returns the copy's id.
 */
export function copyMethod(
  db: Database.Database,
  id: number,
  toLibraryId: number,
  name: string,
  units?: UnitTable,
): number {
  return db.transaction(() => {
    const m = loadMethod(db, id);
    if (getMethodId(db, toLibraryId, name) !== undefined) {
      throw new Error(`The library already has a method named "${name}"`);
    }
    return writeMethod(db, toLibraryId, { ...m, name }, units, undefined).id;
  })();
}

/** Deletes a method with its categories, factors, damage and NW sets. */
export function deleteMethod(db: Database.Database, id: number): void {
  stmt(db, 'DELETE FROM methods WHERE id = ?').run(id);
}

/** The library of a method, if it exists. */
export function getMethodLibraryId(db: Database.Database, id: number): number | undefined {
  const row = stmt(db, 'SELECT library_id FROM methods WHERE id = ?').get(id) as
    { library_id: number } | undefined;
  return row?.library_id;
}

/** Writes one method's rows (no transaction of its own); `explicitId` must be free. */
function writeMethod(
  db: Database.Database,
  libraryId: number,
  m: Method,
  units: UnitTable | undefined,
  explicitId: number | undefined,
): { id: number; missing: number } {
  const methodId = Number(
    stmt(
      db,
      `INSERT INTO methods (id, library_id, name, comment, category, use_damage, use_normalization,
           use_weighting, use_addition, weighting_unit, version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      explicitId ?? null,
      libraryId,
      m.name,
      m.comment ?? null,
      m.category ?? null,
      bool(m.useDamage),
      bool(m.useNormalization),
      bool(m.useWeighting),
      bool(m.useAddition),
      m.weightingUnit ?? null,
      m.version ?? null,
    ).lastInsertRowid,
  );

  const insIc = stmt(
    db,
    'INSERT INTO impact_categories (method_id, idx, name, unit) VALUES (?, ?, ?, ?)',
  );
  const insCf = stmt(db, INSERT_CF);
  let missing = 0;
  m.impactCategories.forEach((ic, i) => {
    const icId = Number(insIc.run(methodId, i, ic.name, ic.unit).lastInsertRowid);
    for (const f of ic.factors) {
      if (!writeFactor(insCf, icId, undefined, f, units).known) missing++;
    }
  });

  const insDc = stmt(
    db,
    'INSERT INTO damage_categories (method_id, idx, name, unit) VALUES (?, ?, ?, ?)',
  );
  const insDf = stmt(
    db,
    `INSERT INTO damage_factors (damage_category_id, idx, impact_category, factor, unit_ratio)
       VALUES (?, ?, ?, ?, ?)`,
  );
  m.damageCategories.forEach((dc, i) => {
    const dcId = Number(insDc.run(methodId, i, dc.name, dc.unit).lastInsertRowid);
    dc.factors.forEach((f, j) =>
      insDf.run(dcId, j, f.impactCategory, f.factor, f.unitRatio ?? null),
    );
  });

  const insSet = stmt(db, 'INSERT INTO nw_sets (method_id, idx, name, level) VALUES (?, ?, ?, ?)');
  const insNw = stmt(
    db,
    'INSERT INTO nw_values (nw_set_id, step, idx, category, value) VALUES (?, ?, ?, ?, ?)',
  );
  m.nwSets.forEach((s, i) => {
    const sId = Number(insSet.run(methodId, i, s.name, s.level).lastInsertRowid);
    s.normalization.forEach((v, j) => insNw.run(sId, 'normalization', j, v.category, v.value));
    s.weighting.forEach((v, j) => insNw.run(sId, 'weighting', j, v.category, v.value));
  });
  return { id: methodId, missing };
}

const INSERT_CF = `INSERT INTO cfs (id, impact_category_id, compartment, sub_compartment, substance, cas,
   value, unit, value_ref, unit_ref, flow_uuid, flow_context, location)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** Inserts one CF row with its value per reference unit; `known` is false for an unknown unit. */
function writeFactor(
  ins: Database.Statement,
  icId: number,
  id: number | undefined,
  f: CharacterizationFactor,
  units: UnitTable | undefined,
): { id: number; known: boolean } {
  const u = units?.get(f.unit);
  const known = u !== undefined && u.factor !== 0;
  const r = ins.run(
    id ?? null,
    icId,
    f.compartment,
    f.subCompartment,
    f.substance,
    f.cas ?? null,
    f.value,
    f.unit,
    known ? f.value / u.factor : null,
    known ? u.referenceUnit : null,
    f.flow?.uuid ?? null,
    f.flow?.context ?? null,
    f.location ?? null,
  );
  return { id: Number(r.lastInsertRowid), known };
}

const CF_COLUMNS = `compartment, sub_compartment, substance, cas, value, unit, flow_uuid,
  flow_context, location`;

interface CfRow {
  compartment: string;
  sub_compartment: string;
  substance: string;
  cas: string | null;
  value: number;
  unit: string;
  flow_uuid: string | null;
  flow_context: string | null;
  location: string | null;
}

function factorOf(f: CfRow): CharacterizationFactor {
  const flow = { ...optional('uuid', f.flow_uuid), ...optional('context', f.flow_context) };
  return {
    compartment: f.compartment as Compartment,
    subCompartment: f.sub_compartment,
    substance: f.substance,
    ...optional('cas', f.cas),
    value: f.value,
    unit: f.unit,
    ...(Object.keys(flow).length > 0 && { flow }),
    ...optional('location', f.location),
  };
}

/** Loads a method exactly as saved. */
export function loadMethod(db: Database.Database, id: number): Method {
  const r = stmt(
    db,
    `SELECT name, comment, category, use_damage, use_normalization, use_weighting, use_addition,
       weighting_unit, version FROM methods WHERE id = ?`,
  ).get(id) as
    | {
        name: string;
        comment: string | null;
        category: string | null;
        use_damage: number;
        use_normalization: number;
        use_weighting: number;
        use_addition: number;
        weighting_unit: string | null;
        version: string | null;
      }
    | undefined;
  if (!r) throw new Error(`No method with id ${id}`);

  const cfStmt = stmt(db, `SELECT ${CF_COLUMNS} FROM cfs WHERE impact_category_id = ? ORDER BY id`);
  const impactCategories = (
    stmt(db, 'SELECT id, name, unit FROM impact_categories WHERE method_id = ? ORDER BY idx').all(
      id,
    ) as { id: number; name: string; unit: string }[]
  ).map((ic): ImpactCategory => ({
    name: ic.name,
    unit: ic.unit,
    factors: (cfStmt.all(ic.id) as CfRow[]).map(factorOf),
  }));

  const dfStmt = stmt(
    db,
    `SELECT impact_category, factor, unit_ratio FROM damage_factors
     WHERE damage_category_id = ? ORDER BY idx`,
  );
  const damageCategories = (
    stmt(db, 'SELECT id, name, unit FROM damage_categories WHERE method_id = ? ORDER BY idx').all(
      id,
    ) as { id: number; name: string; unit: string }[]
  ).map((dc): DamageCategory => ({
    name: dc.name,
    unit: dc.unit,
    factors: (
      dfStmt.all(dc.id) as { impact_category: string; factor: number; unit_ratio: string | null }[]
    ).map((f) => ({
      impactCategory: f.impact_category,
      factor: f.factor,
      ...optional('unitRatio', f.unit_ratio),
    })),
  }));

  const nwStmt = stmt(
    db,
    'SELECT step, category, value FROM nw_values WHERE nw_set_id = ? ORDER BY step, idx',
  );
  const nwSets = (
    stmt(db, 'SELECT id, name, level FROM nw_sets WHERE method_id = ? ORDER BY idx').all(id) as {
      id: number;
      name: string;
      level: string;
    }[]
  ).map((s): NwSet => {
    const normalization: NwValue[] = [];
    const weighting: NwValue[] = [];
    for (const v of nwStmt.all(s.id) as { step: string; category: string; value: number }[]) {
      (v.step === 'normalization' ? normalization : weighting).push({
        category: v.category,
        value: v.value,
      });
    }
    return { name: s.name, level: s.level as NwSet['level'], normalization, weighting };
  });

  return {
    name: r.name,
    ...optional('version', r.version),
    ...optional('comment', r.comment),
    ...optional('category', r.category),
    useDamage: r.use_damage === 1,
    useNormalization: r.use_normalization === 1,
    useWeighting: r.use_weighting === 1,
    useAddition: r.use_addition === 1,
    ...optional('weightingUnit', r.weighting_unit),
    impactCategories,
    damageCategories,
    nwSets,
  };
}

export interface MethodListItem {
  id: number;
  libraryId: number;
  library: string;
  name: string;
  category?: string;
}

/** All methods across libraries, ordered by library then name. */
export function listMethods(db: Database.Database): MethodListItem[] {
  const rows = stmt(
    db,
    `SELECT m.id, m.library_id, l.name AS library, m.name, m.category FROM methods m
     JOIN libraries l ON l.id = m.library_id ORDER BY l.name, m.name`,
  ).all() as {
    id: number;
    library_id: number;
    library: string;
    name: string;
    category: string | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    libraryId: r.library_id,
    library: r.library,
    name: r.name,
    ...optional('category', r.category),
  }));
}

/** Id of the method called `name` in a library, if it exists. */
export function getMethodId(
  db: Database.Database,
  libraryId: number,
  name: string,
): number | undefined {
  const row = stmt(db, 'SELECT id FROM methods WHERE library_id = ? AND name = ?').get(
    libraryId,
    name,
  ) as { id: number } | undefined;
  return row?.id;
}

/**
 * The library of the only method named `name`; undefined when no method or several have that name.
 * A method reference saved without a library is pinned to it, so a same-named method
 * imported later can't make the reference ambiguous.
 */
export function uniqueMethodLibrary(db: Database.Database, name: string): string | undefined {
  const rows = stmt(
    db,
    `SELECT l.name FROM methods m JOIN libraries l ON l.id = m.library_id WHERE m.name = ? LIMIT 2`,
  ).all(name) as { name: string }[];
  return rows.length === 1 ? rows[0]!.name : undefined;
}

/** Which stored method a reference means, or why none. */
export type MethodResolution =
  | { readonly id: number; readonly library: string }
  | { readonly error: 'missing-method' | 'ambiguous-method'; readonly message: string };

/**
 * The method a setup's reference means. With a library, that library's method of that name, and no
 * other. Without one (references from files, older setups), the name must match exactly one method:
 * a name in several libraries is ambiguous rather than resolved by age.
 */
export function resolveMethod(
  db: Database.Database,
  name: string,
  library?: string,
): MethodResolution {
  const rows = stmt(
    db,
    `SELECT m.id, l.name AS library FROM methods m JOIN libraries l ON l.id = m.library_id
     WHERE m.name = ? ORDER BY l.name, m.id`,
  ).all(name) as { id: number; library: string }[];
  if (library !== undefined) {
    const row = rows.find((r) => r.library === library);
    return (
      row ?? { error: 'missing-method', message: `Method "${name}" is not in library "${library}"` }
    );
  }
  if (rows.length === 1) return rows[0]!;
  if (rows.length === 0) {
    return { error: 'missing-method', message: `Method "${name}" is not in the database` };
  }
  const libraries = [...new Set(rows.map((r) => r.library))].join(', ');
  return {
    error: 'ambiguous-method',
    message: `Several libraries have a method named "${name}" (${libraries}). Open the setup and choose one.`,
  };
}

// ---- One characterisation factor of a project method --------------------------------

/** A stored CF row with where it belongs. */
export interface StoredFactor {
  readonly id: number;
  readonly methodId: number;
  readonly impactCategory: string;
  readonly factor: CharacterizationFactor;
}

/** The row that identifies a CF within its impact category (as stored, not normalised). */
export type FactorKey = Pick<
  CharacterizationFactor,
  'compartment' | 'subCompartment' | 'substance' | 'location'
>;

/** Id of a method's impact category by name, if it has one. */
export function impactCategoryId(
  db: Database.Database,
  methodId: number,
  name: string,
): number | undefined {
  const row = stmt(db, 'SELECT id FROM impact_categories WHERE method_id = ? AND name = ?').get(
    methodId,
    name,
  ) as { id: number } | undefined;
  return row?.id;
}

export function getFactor(db: Database.Database, id: number): StoredFactor | undefined {
  const row = stmt(
    db,
    `SELECT c.id AS cf_id, ic.method_id, ic.name AS impact_category, ${CF_COLUMNS.split(',')
      .map((c) => `c.${c.trim()}`)
      .join(', ')}
     FROM cfs c JOIN impact_categories ic ON ic.id = c.impact_category_id WHERE c.id = ?`,
  ).get(id) as (CfRow & { cf_id: number; method_id: number; impact_category: string }) | undefined;
  return (
    row && {
      id: row.cf_id,
      methodId: row.method_id,
      impactCategory: row.impact_category,
      factor: factorOf(row),
    }
  );
}

/** The first row of an impact category with exactly this key, if any. */
export function findFactorId(
  db: Database.Database,
  impactCategoryRowId: number,
  key: FactorKey,
): number | undefined {
  const row = stmt(
    db,
    `SELECT id FROM cfs WHERE impact_category_id = ? AND compartment = ? AND sub_compartment = ?
       AND substance = ? AND location IS ? ORDER BY id LIMIT 1`,
  ).get(
    impactCategoryRowId,
    key.compartment,
    key.subCompartment,
    key.substance,
    key.location ?? null,
  ) as { id: number } | undefined;
  return row?.id;
}

/**
 * Adds a CF to an impact category, with its value per reference unit. With `id`, the row gets
 * that id when it is free (Undo puts a deleted row back in its place). Returns the row id.
 */
export function insertFactor(
  db: Database.Database,
  impactCategoryRowId: number,
  f: CharacterizationFactor,
  units: UnitTable | undefined,
  id?: number,
): number {
  const free = id !== undefined && stmt(db, 'SELECT 1 FROM cfs WHERE id = ?').get(id) === undefined;
  return writeFactor(stmt(db, INSERT_CF), impactCategoryRowId, free ? id : undefined, f, units).id;
}

/** Replaces a CF row's values, keeping its id and place. */
export function updateFactor(
  db: Database.Database,
  id: number,
  f: CharacterizationFactor,
  units: UnitTable | undefined,
): void {
  const u = units?.get(f.unit);
  const known = u !== undefined && u.factor !== 0;
  stmt(
    db,
    `UPDATE cfs SET compartment = ?, sub_compartment = ?, substance = ?, cas = ?, value = ?,
       unit = ?, value_ref = ?, unit_ref = ?, flow_uuid = ?, flow_context = ?, location = ?
     WHERE id = ?`,
  ).run(
    f.compartment,
    f.subCompartment,
    f.substance,
    f.cas ?? null,
    f.value,
    f.unit,
    known ? f.value / u.factor : null,
    known ? u.referenceUnit : null,
    f.flow?.uuid ?? null,
    f.flow?.context ?? null,
    f.location ?? null,
    id,
  );
}

export function deleteFactor(db: Database.Database, id: number): void {
  stmt(db, 'DELETE FROM cfs WHERE id = ?').run(id);
}
