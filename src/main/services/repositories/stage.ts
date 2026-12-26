import type Database from 'better-sqlite3';
import {
  copyNames,
  type ProductStage,
  type StageLine,
  type StageProduct,
  type StageSection,
  type StageType,
} from '../../../core/model';
import { insertParameters, loadStageParameters } from './parameters';
import { nameCheck } from './product-names';
import { deleteReplaceMatches, replaceKeysOf } from './replace-match';
import {
  amountCols,
  bool,
  optional,
  readAmount,
  readUnc,
  stmt,
  uncCols,
  type UncRow,
} from './util';

/** Saves a product stage with its products, lines and parameters; returns the new id. */
export function saveProductStage(
  db: Database.Database,
  libraryId: number,
  s: ProductStage,
): number {
  return writeStage(db, libraryId, s, undefined);
}

function writeStage(
  db: Database.Database,
  libraryId: number,
  s: ProductStage,
  explicitId: number | undefined,
): number {
  return db.transaction(() => {
    const id = Number(
      stmt(
        db,
        `INSERT INTO product_stages (id, library_id, stage_type, status, unverified)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(explicitId ?? null, libraryId, s.stageType, s.status ?? null, bool(s.unverified))
        .lastInsertRowid,
    );
    const prod = stmt(
      db,
      `INSERT INTO stage_products (stage_id, idx, name, amount_value, amount_expr, unit, category,
         comment) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    s.products.forEach((p, i) =>
      prod.run(id, i, p.name, ...amountCols(p.amount), p.unit, p.category, p.comment ?? null),
    );
    const line = stmt(
      db,
      `INSERT INTO stage_lines (stage_id, idx, section, name, amount_value, amount_expr, unit,
         dist, sd2, min, max, comment) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    s.lines.forEach((l, i) =>
      line.run(
        id,
        i,
        l.section,
        l.name,
        ...amountCols(l.amount),
        l.unit,
        ...uncCols(l.uncertainty),
        l.comment ?? null,
      ),
    );
    insertParameters(db, { libraryId, stageId: id }, s.parameters);
    return id;
  })();
}

/** Re-inserts a stage under a given id (undo of a delete); the id must be free. */
export function insertStageWithId(
  db: Database.Database,
  id: number,
  libraryId: number,
  s: ProductStage,
): void {
  writeStage(db, libraryId, s, id);
}

/** Rewrites a stage in one transaction, keeping its id and library. */
export function replaceStage(db: Database.Database, id: number, s: ProductStage): void {
  db.transaction(() => {
    const libraryId = getStageLibraryId(db, id);
    if (libraryId === undefined) throw new Error(`No product stage with id ${id}`);
    stmt(db, 'DELETE FROM product_stages WHERE id = ?').run(id);
    writeStage(db, libraryId, s, id);
  })();
}

/**
 * Copies a product stage into a library and returns the new id. Its product keeps its name,
 * or becomes "… (copy)" when the library already has that name (`copyNames`).
 */
export function copyStage(db: Database.Database, id: number, toLibraryId: number): number {
  return db.transaction(() => {
    const s = loadProductStage(db, id);
    const [name] = copyNames(
      s.products.slice(0, 1).map((p) => p.name),
      nameCheck(db, toLibraryId),
    );
    return saveProductStage(db, toLibraryId, {
      ...s,
      products: s.products.map((p, i) => (i === 0 ? { ...p, name: name! } : p)),
    });
  })();
}

export function deleteStage(db: Database.Database, id: number): void {
  stmt(db, 'DELETE FROM product_stages WHERE id = ?').run(id);
}

export function getStageLibraryId(db: Database.Database, id: number): number | undefined {
  return (
    stmt(db, 'SELECT library_id FROM product_stages WHERE id = ?').get(id) as
      { library_id: number } | undefined
  )?.library_id;
}

export function loadProductStage(db: Database.Database, id: number): ProductStage {
  const r = stmt(db, 'SELECT stage_type, status, unverified FROM product_stages WHERE id = ?').get(
    id,
  ) as { stage_type: string; status: string | null; unverified: number } | undefined;
  if (!r) throw new Error(`No product stage with id ${id}`);

  const products = (
    stmt(
      db,
      `SELECT name, amount_value, amount_expr, unit, category, comment FROM stage_products
       WHERE stage_id = ? ORDER BY idx`,
    ).all(id) as {
      name: string;
      amount_value: number | null;
      amount_expr: string | null;
      unit: string;
      category: string;
      comment: string | null;
    }[]
  ).map((p): StageProduct => ({
    name: p.name,
    amount: readAmount(p.amount_value, p.amount_expr),
    unit: p.unit,
    category: p.category,
    ...optional('comment', p.comment),
  }));

  const lines = (
    stmt(
      db,
      `SELECT section, name, amount_value, amount_expr, unit, dist, sd2, min, max, comment
       FROM stage_lines WHERE stage_id = ? ORDER BY idx`,
    ).all(id) as (UncRow & {
      section: string;
      name: string;
      amount_value: number | null;
      amount_expr: string | null;
      unit: string;
      comment: string | null;
    })[]
  ).map((l): StageLine => {
    const unc = readUnc(l);
    return {
      section: l.section as StageSection,
      name: l.name,
      amount: readAmount(l.amount_value, l.amount_expr),
      unit: l.unit,
      ...(unc && { uncertainty: unc }),
      ...optional('comment', l.comment),
    };
  });

  return {
    stageType: r.stage_type as StageType,
    ...optional('status', r.status),
    products,
    lines,
    parameters: loadStageParameters(db, id),
    unverified: r.unverified === 1,
  };
}

/** Deletes the product stages of the library whose first product has `s`'s first product name. */
export function deleteMatchingStages(
  db: Database.Database,
  libraryId: number,
  s: ProductStage,
): number {
  return replaceKeysOf({ type: 'productStage', stage: s }).reduce(
    (n, key) => n + deleteReplaceMatches(db, libraryId, key),
    0,
  );
}
