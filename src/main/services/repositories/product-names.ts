import type Database from 'better-sqlite3';
import { productKey } from '../../../core/engine/link';
import { takenMessage, type ProvidedName, type TakenName } from '../../../core/model';
import { stmt } from './util';

/**
 * A project uses each product name once (B30):
 * links go by name, and two providers of one name in a project stop every calculation that uses it.
 */

export type ItemKind = 'process' | 'stage';

/** The names a library's items provide, as the engine makes its columns (`matrix/build.ts`). */
export const PROVIDED = `
  SELECT 'process' AS kind, p.id AS owner, pp.name AS product, pp.unit, p.identifier AS processId
    FROM process_products pp JOIN processes p ON p.id = pp.process_id
    WHERE p.library_id = @id AND p.category_type <> 'Waste scenario'
  UNION ALL SELECT 'process', p.id, w.name, w.unit, p.identifier
    FROM process_waste_output w JOIN processes p ON p.id = w.process_id
    WHERE p.library_id = @id AND (w.kind = 'treatment' OR p.category_type = 'Waste scenario')
  UNION ALL SELECT 'stage', s.id, sp.name, sp.unit, NULL
    FROM stage_products sp JOIN product_stages s ON s.id = sp.stage_id
    WHERE sp.idx = 0 AND s.library_id = @id`;

interface Provided {
  readonly kind: ItemKind;
  readonly owner: number;
  readonly product: string;
}

/** The first other item that provides each name, and the names `self` itself has stored. */
function namesIn(
  db: Database.Database,
  libraryId: number,
  self?: { readonly kind: ItemKind; readonly id: number },
) {
  const others = new Map<string, Provided>();
  /** How often the item has each name. */
  const own = new Map<string, number>();
  for (const r of stmt(db, PROVIDED).iterate({ id: libraryId }) as Iterable<Provided>) {
    const key = productKey(r.product);
    if (self && r.kind === self.kind && r.owner === self.id) own.set(key, (own.get(key) ?? 0) + 1);
    else if (!others.has(key)) others.set(key, r);
  }
  return { others, own };
}

/**
 * Which of `names` the project already uses, or the item itself uses twice. A name passes as often
 * as the item `self` has it stored, so an imported duplicate can still be edited.
 */
export function takenNames(
  db: Database.Database,
  libraryId: number,
  names: readonly string[],
  self?: { readonly kind: ItemKind; readonly id: number },
): TakenName[] {
  const { others, own } = namesIn(db, libraryId, self);
  const seen = new Map<string, number>();
  const out: TakenName[] = [];
  names.forEach((name, index) => {
    const key = productKey(name);
    if (key === '') return;
    const before = seen.get(key) ?? 0;
    seen.set(key, before + 1);
    const stored = own.get(key) ?? 0;
    if (before < stored) return;
    if (stored > 0) return void out.push({ index, name });
    const other = others.get(key);
    if (other) {
      const { kind, owner: id } = other;
      out.push({ index, name, usedBy: { kind, id, name: itemName(db, kind, id) } });
    } else if (before > 0) out.push({ index, name });
  });
  return out;
}

function itemName(db: Database.Database, kind: ItemKind, id: number): string {
  const sql =
    kind === 'process'
      ? 'SELECT name FROM processes WHERE id = ?'
      : 'SELECT name FROM stage_products WHERE stage_id = ? AND idx = 0';
  return (stmt(db, sql).get(id) as { name: string } | undefined)?.name ?? '';
}

/** Throws, naming what uses it, when one of the names can't be stored in the project. */
export function refuseTakenNames(
  db: Database.Database,
  libraryId: number,
  names: readonly ProvidedName[],
  self?: { readonly kind: ItemKind; readonly id: number },
): void {
  const taken = takenNames(
    db,
    libraryId,
    names.map((n) => n.name),
    self,
  );
  if (taken[0]) throw new Error(takenMessage(taken[0]));
}

/** The item's names that something else in its library provides too: no link can choose between them. */
export function sharedNames(
  db: Database.Database,
  libraryId: number,
  self: { readonly kind: ItemKind; readonly id: number },
): TakenName[] {
  const { others, own } = namesIn(db, libraryId, self);
  return [...own.keys()].flatMap((key, index) => {
    const other = key === '' ? undefined : others.get(key);
    if (!other) return [];
    const { kind, owner: id } = other;
    return [{ index, name: other.product, usedBy: { kind, id, name: itemName(db, kind, id) } }];
  });
}

/** Whether a product name is in use in the library. */
export function nameCheck(db: Database.Database, libraryId: number): (name: string) => boolean {
  const { others } = namesIn(db, libraryId);
  return (name) => others.has(productKey(name));
}
