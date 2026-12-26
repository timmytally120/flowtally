import type Database from 'better-sqlite3';
import {
  createUnitTable,
  WASTE_TYPE_ALL,
  WASTE_TYPE_NOT_DEFINED,
  type Library,
  type Quantity,
  type Substance,
  type Unit,
  type UnitTable,
  type WasteType,
  type Compartment,
} from '../../../core/model';
import { bool, optional, stmt } from './util';

/** Inserts or updates a library by name; returns its id. */
export function upsertLibrary(db: Database.Database, lib: Library): number {
  const row = stmt(
    db,
    `INSERT INTO libraries (name, kind, comment) VALUES (?, ?, ?)
     ON CONFLICT (name) DO UPDATE SET kind = excluded.kind, comment = excluded.comment
     RETURNING id`,
  ).get(lib.name, lib.kind, lib.comment ?? null) as { id: number };
  return row.id;
}

export function getLibraryId(db: Database.Database, name: string): number | undefined {
  const row = stmt(db, 'SELECT id FROM libraries WHERE name = ?').get(name) as
    { id: number } | undefined;
  return row?.id;
}

/** Deletes a library and, by cascade, everything in it. */
export function deleteLibrary(db: Database.Database, id: number): void {
  stmt(db, 'DELETE FROM libraries WHERE id = ?').run(id);
}

/** Upserts units by name; returns how many were written. */
export function saveUnits(db: Database.Database, units: Iterable<Unit>): number {
  return db.transaction(() => {
    const s = stmt(
      db,
      `INSERT INTO units (name, factor, reference_unit, quantity, metric, calculate, edit)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET factor = excluded.factor,
         reference_unit = excluded.reference_unit, quantity = excluded.quantity,
         metric = excluded.metric, calculate = excluded.calculate, edit = excluded.edit`,
    );
    let n = 0;
    for (const u of units) {
      s.run(
        u.name,
        u.factor,
        u.referenceUnit,
        u.quantity,
        bool(u.metric),
        bool(u.calculate),
        bool(u.edit),
      );
      n++;
    }
    return n;
  })();
}

export function saveQuantities(db: Database.Database, quantities: Iterable<Quantity>): number {
  return db.transaction(() => {
    const s = stmt(
      db,
      `INSERT INTO quantities (name, has_dimension) VALUES (?, ?)
       ON CONFLICT (name) DO UPDATE SET has_dimension = excluded.has_dimension`,
    );
    let n = 0;
    for (const q of quantities) {
      s.run(q.name, bool(q.hasDimension));
      n++;
    }
    return n;
  })();
}

/** Upserts substances on (name, compartment); the FTS index follows via triggers. */
export function saveSubstances(db: Database.Database, substances: Iterable<Substance>): number {
  return db.transaction(() => {
    const s = stmt(
      db,
      `INSERT INTO substances (name, compartment, unit, cas, comment) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (name, compartment) DO UPDATE SET unit = excluded.unit,
         cas = excluded.cas, comment = excluded.comment`,
    );
    let n = 0;
    for (const x of substances) {
      s.run(x.name, x.compartment, x.unit, x.cas ?? null, x.comment ?? null);
      n++;
    }
    return n;
  })();
}

/** Upserts waste types by name, replacing their treatment lists. */
export function saveWasteTypes(db: Database.Database, types: Iterable<WasteType>): number {
  return db.transaction(() => {
    const up = stmt(
      db,
      `INSERT INTO waste_types (name) VALUES (?) ON CONFLICT (name) DO UPDATE SET name = excluded.name
       RETURNING id`,
    );
    const del = stmt(db, 'DELETE FROM waste_type_treatments WHERE waste_type_id = ?');
    const ins = stmt(
      db,
      `INSERT INTO waste_type_treatments (waste_type_id, idx, product, library, category)
       VALUES (?, ?, ?, ?, ?)`,
    );
    let n = 0;
    for (const t of types) {
      const { id } = up.get(t.name) as { id: number };
      del.run(id);
      t.treatments.forEach((r, i) => ins.run(id, i, r.product, r.library, r.category));
      n++;
    }
    return n;
  })();
}

/**
 * Waste type names to suggest: the stored list, then the types that products and waste
 * outputs carry, each once whatever its case, sorted. Without the special values.
 */
export function listWasteTypes(db: Database.Database): string[] {
  const names = stmt(
    db,
    `SELECT name FROM waste_types
     UNION ALL SELECT DISTINCT waste_type FROM process_products
     UNION ALL SELECT DISTINCT waste_type FROM process_waste_output`,
  )
    .pluck()
    .all() as string[];
  const special = [WASTE_TYPE_NOT_DEFINED, WASTE_TYPE_ALL].map((x) => x.toLowerCase());
  const out = new Map<string, string>();
  for (const n of names.map((x) => x.trim())) {
    const key = n.toLowerCase();
    if (n !== '' && !special.includes(key) && !out.has(key)) out.set(key, n);
  }
  return [...out.values()].sort((a, b) => a.localeCompare(b));
}

export function loadUnitTable(db: Database.Database): UnitTable {
  const rows = stmt(
    db,
    'SELECT name, factor, reference_unit, quantity, metric, calculate, edit FROM units ORDER BY rowid',
  ).all() as {
    name: string;
    factor: number;
    reference_unit: string;
    quantity: string;
    metric: number;
    calculate: number;
    edit: number;
  }[];
  return createUnitTable(
    rows.map((r): Unit => ({
      name: r.name,
      factor: r.factor,
      referenceUnit: r.reference_unit,
      quantity: r.quantity,
      metric: r.metric === 1,
      calculate: r.calculate === 1,
      edit: r.edit === 1,
    })),
  );
}

export function loadQuantities(db: Database.Database): Quantity[] {
  const rows = stmt(db, 'SELECT name, has_dimension FROM quantities ORDER BY rowid').all() as {
    name: string;
    has_dimension: number;
  }[];
  return rows.map((r) => ({ name: r.name, hasDimension: r.has_dimension === 1 }));
}

export function countSubstances(db: Database.Database): number {
  return (stmt(db, 'SELECT COUNT(*) AS n FROM substances').get() as { n: number }).n;
}

export function loadSubstance(
  db: Database.Database,
  name: string,
  compartment: Compartment,
): Substance | undefined {
  const r = stmt(
    db,
    'SELECT name, compartment, unit, cas, comment FROM substances WHERE name = ? AND compartment = ?',
  ).get(name, compartment) as
    | {
        name: string;
        compartment: string;
        unit: string;
        cas: string | null;
        comment: string | null;
      }
    | undefined;
  if (!r) return undefined;
  return {
    name: r.name,
    compartment: r.compartment as Compartment,
    unit: r.unit,
    ...optional('cas', r.cas),
    ...optional('comment', r.comment),
  };
}
