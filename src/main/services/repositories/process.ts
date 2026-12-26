import type Database from 'better-sqlite3';
import {
  SECTION_COMPARTMENT,
  copyNames,
  type DocumentRef,
  type ElementaryExchange,
  type ElementarySection,
  type Process,
  type ProcessKind,
  type ProductOutput,
  type TechnosphereExchange,
  type TechnosphereSection,
  type WasteFraction,
  type WasteOutput,
} from '../../../core/model';
import { productKey } from '../../../core/engine/link';
import { insertParameters, loadProcessParameters } from './parameters';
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

/** Saves a process with all its rows and indexes it for search; returns the new id. */
export function saveProcess(db: Database.Database, libraryId: number, p: Process): number {
  return writeProcess(db, libraryId, p, undefined);
}

/** Writes a process in one transaction; with `explicitId` the row gets that id (it must be free). */
function writeProcess(
  db: Database.Database,
  libraryId: number,
  p: Process,
  explicitId: number | undefined,
): number {
  return db.transaction(() => {
    const id = Number(
      stmt(
        db,
        `INSERT INTO processes (id, library_id, kind, category_type, identifier, name,
           infrastructure, metadata_json, documents_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        explicitId ?? null,
        libraryId,
        p.kind,
        p.categoryType,
        p.identifier ?? null,
        p.name,
        bool(p.infrastructure),
        JSON.stringify(p.metadata),
        JSON.stringify({
          externalDocuments: p.externalDocuments,
          literatureReferences: p.literatureReferences,
        }),
      ).lastInsertRowid,
    );

    const prod = stmt(
      db,
      `INSERT INTO process_products (process_id, idx, name, amount_value, amount_expr, unit,
         allocation_value, allocation_expr, waste_type, category, comment)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    p.products.forEach((x, i) =>
      prod.run(
        id,
        i,
        x.name,
        ...amountCols(x.amount),
        x.unit,
        ...amountCols(x.allocation),
        x.wasteType,
        x.category,
        x.comment ?? null,
      ),
    );

    const w = p.wasteOutput;
    if (w) {
      stmt(
        db,
        `INSERT INTO process_waste_output (process_id, kind, name, amount_value, amount_expr, unit,
           waste_type, category, comment) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        w.kind,
        w.name,
        ...amountCols(w.amount),
        w.unit,
        w.wasteType,
        w.category,
        w.comment ?? null,
      );
    }

    const ex = stmt(
      db,
      `INSERT INTO exchanges (process_id, idx, kind, section, name, compartment, sub_compartment,
         amount_value, amount_expr, unit, dist, sd2, min, max, comment, flow_uuid, flow_context,
         provider)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let idx = 0;
    for (const t of p.technosphere) {
      ex.run(
        id,
        idx++,
        'technosphere',
        t.section,
        t.name,
        null,
        null,
        ...amountCols(t.amount),
        t.unit,
        ...uncCols(t.uncertainty),
        t.comment ?? null,
        null,
        null,
        t.provider ?? null,
      );
    }
    for (const e of p.elementary) {
      ex.run(
        id,
        idx++,
        'elementary',
        e.section,
        e.substance,
        SECTION_COMPARTMENT[e.section],
        e.subCompartment,
        ...amountCols(e.amount),
        e.unit,
        ...uncCols(e.uncertainty),
        e.comment ?? null,
        e.flow?.uuid ?? null,
        e.flow?.context ?? null,
        null,
      );
    }

    const wf = stmt(
      db,
      `INSERT INTO waste_fractions (process_id, idx, section, destination, waste_type,
         percentage_value, percentage_expr, comment) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    p.wasteFractions.forEach((f, i) =>
      wf.run(
        id,
        i,
        f.section,
        f.destination,
        f.wasteType ?? null,
        ...amountCols(f.percentage),
        f.comment ?? null,
      ),
    );

    insertParameters(db, { libraryId, processId: id }, p.parameters);

    stmt(db, 'INSERT INTO process_fts (rowid, name, products) VALUES (?, ?, ?)').run(
      id,
      p.name,
      // Waste treatment and waste scenario outputs are linked by name too (migration 5).
      [...p.products.map((x) => x.name), ...(p.wasteOutput ? [p.wasteOutput.name] : [])].join(' '),
    );
    return id;
  })();
}

/** Re-inserts a process under a given id (undo of a delete); the id must be free. */
export function insertProcessWithId(
  db: Database.Database,
  id: number,
  libraryId: number,
  p: Process,
): void {
  writeProcess(db, libraryId, p, id);
}

/** Rewrites a process in one transaction, keeping its id and library. */
export function replaceProcess(db: Database.Database, id: number, p: Process): void {
  db.transaction(() => {
    const libraryId = getProcessLibraryId(db, id);
    if (libraryId === undefined) throw new Error(`No process with id ${id}`);
    // Children and the FTS row go with the delete (cascade and trigger).
    stmt(db, 'DELETE FROM processes WHERE id = ?').run(id);
    writeProcess(db, libraryId, p, id);
  })();
}

export function deleteProcess(db: Database.Database, id: number): void {
  stmt(db, 'DELETE FROM processes WHERE id = ?').run(id);
}

/** Library id of a process, if it exists. */
export function getProcessLibraryId(db: Database.Database, id: number): number | undefined {
  return (
    stmt(db, 'SELECT library_id FROM processes WHERE id = ?').get(id) as
      { library_id: number } | undefined
  )?.library_id;
}

/**
 * Copies a process into another library and returns the new id. The copy drops `identifier`. Names
 * that the target already has become "… (copy)" (`copyNames`): the process name, and the names of
 * its products and waste output, which links go by. What the process takes from itself, the
 * copy takes from the copy.
 */
export function copyProcess(db: Database.Database, id: number, toLibraryId: number): number {
  return db.transaction(() => {
    const { identifier, ...rest } = loadProcess(db, id);
    void identifier;
    const named = stmt(db, 'SELECT 1 FROM processes WHERE library_id = ? AND name = ? LIMIT 1');
    const [name] = copyNames([rest.name], (n) => named.get(toLibraryId, n) !== undefined);
    const products = copyNames(
      [...rest.products.map((p) => p.name), ...(rest.wasteOutput ? [rest.wasteOutput.name] : [])],
      nameCheck(db, toLibraryId),
    );
    const renamed = new Map(
      [...rest.products, ...(rest.wasteOutput ? [rest.wasteOutput] : [])].map(
        (p, i) => [productKey(p.name), products[i]!] as const,
      ),
    );
    return saveProcess(db, toLibraryId, {
      ...rest,
      technosphere: rest.technosphere.map((t) => {
        const own = renamed.get(productKey(t.name));
        if (own === undefined || (t.provider ?? identifier) !== identifier) return t;
        const { provider, ...line } = t;
        void provider;
        return { ...line, name: own };
      }),
      name: name!,
      products: rest.products.map((p, i) => ({ ...p, name: products[i]! })),
      ...(rest.wasteOutput && {
        wasteOutput: { ...rest.wasteOutput, name: products[rest.products.length]! },
      }),
    });
  })();
}

interface ProcessRow {
  kind: string;
  category_type: string;
  identifier: string | null;
  name: string;
  infrastructure: number;
  metadata_json: string;
  documents_json: string;
}

type ProductRow = {
  name: string;
  amount_value: number | null;
  amount_expr: string | null;
  unit: string;
  allocation_value: number | null;
  allocation_expr: string | null;
  waste_type: string;
  category: string;
  comment: string | null;
};

type ExchangeRow = UncRow & {
  kind: string;
  section: string;
  name: string;
  sub_compartment: string | null;
  amount_value: number | null;
  amount_expr: string | null;
  unit: string;
  comment: string | null;
  flow_uuid: string | null;
  flow_context: string | null;
  provider: string | null;
};

/** Loads a process exactly as it was saved (array order kept, absent fields omitted). */
export function loadProcess(db: Database.Database, id: number): Process {
  const r = stmt(
    db,
    `SELECT kind, category_type, identifier, name, infrastructure, metadata_json, documents_json
     FROM processes WHERE id = ?`,
  ).get(id) as ProcessRow | undefined;
  if (!r) throw new Error(`No process with id ${id}`);
  const docs = JSON.parse(r.documents_json) as {
    externalDocuments: DocumentRef[];
    literatureReferences: DocumentRef[];
  };

  const products = (
    stmt(
      db,
      `SELECT name, amount_value, amount_expr, unit, allocation_value, allocation_expr,
         waste_type, category, comment FROM process_products WHERE process_id = ? ORDER BY idx`,
    ).all(id) as ProductRow[]
  ).map((x): ProductOutput => ({
    name: x.name,
    amount: readAmount(x.amount_value, x.amount_expr),
    unit: x.unit,
    allocation: readAmount(x.allocation_value, x.allocation_expr),
    wasteType: x.waste_type,
    category: x.category,
    ...optional('comment', x.comment),
  }));

  const wo = stmt(
    db,
    `SELECT kind, name, amount_value, amount_expr, unit, waste_type, category, comment
     FROM process_waste_output WHERE process_id = ?`,
  ).get(id) as (ProductRow & { kind: string }) | undefined;
  const wasteOutput: WasteOutput | undefined = wo && {
    kind: wo.kind as WasteOutput['kind'],
    name: wo.name,
    amount: readAmount(wo.amount_value, wo.amount_expr),
    unit: wo.unit,
    wasteType: wo.waste_type,
    category: wo.category,
    ...optional('comment', wo.comment),
  };

  const technosphere: TechnosphereExchange[] = [];
  const elementary: ElementaryExchange[] = [];
  const rows = stmt(
    db,
    `SELECT kind, section, name, sub_compartment, amount_value, amount_expr, unit,
       dist, sd2, min, max, comment, flow_uuid, flow_context, provider
     FROM exchanges WHERE process_id = ? ORDER BY idx`,
  ).all(id) as ExchangeRow[];
  for (const x of rows) {
    const unc = readUnc(x);
    const common = {
      amount: readAmount(x.amount_value, x.amount_expr),
      unit: x.unit,
      ...(unc && { uncertainty: unc }),
      ...optional('comment', x.comment),
    };
    if (x.kind === 'technosphere') {
      technosphere.push({
        section: x.section as TechnosphereSection,
        name: x.name,
        ...common,
        ...optional('provider', x.provider),
      });
    } else {
      const flow = {
        ...optional('uuid', x.flow_uuid),
        ...optional('context', x.flow_context),
      };
      elementary.push({
        section: x.section as ElementarySection,
        substance: x.name,
        subCompartment: x.sub_compartment ?? '',
        ...common,
        ...(Object.keys(flow).length > 0 && { flow }),
      });
    }
  }

  const wasteFractions = (
    stmt(
      db,
      `SELECT section, destination, waste_type, percentage_value, percentage_expr, comment
       FROM waste_fractions WHERE process_id = ? ORDER BY idx`,
    ).all(id) as {
      section: string;
      destination: string;
      waste_type: string | null;
      percentage_value: number | null;
      percentage_expr: string | null;
      comment: string | null;
    }[]
  ).map((f): WasteFraction => ({
    section: f.section as WasteFraction['section'],
    destination: f.destination,
    ...optional('wasteType', f.waste_type),
    percentage: readAmount(f.percentage_value, f.percentage_expr),
    ...optional('comment', f.comment),
  }));

  return {
    kind: r.kind as ProcessKind,
    categoryType: r.category_type,
    ...optional('identifier', r.identifier),
    name: r.name,
    infrastructure: r.infrastructure === 1,
    metadata: JSON.parse(r.metadata_json) as Record<string, string>,
    externalDocuments: docs.externalDocuments,
    literatureReferences: docs.literatureReferences,
    products,
    ...(wasteOutput && { wasteOutput }),
    technosphere,
    elementary,
    wasteFractions,
    parameters: loadProcessParameters(db, id),
  };
}

export interface ProcessListItem {
  id: number;
  name: string;
  products: string[];
}

/** Processes of a library in id order, each with its product names. */
export function listProcesses(db: Database.Database, libraryId: number): ProcessListItem[] {
  const procs = stmt(db, 'SELECT id, name FROM processes WHERE library_id = ? ORDER BY id').all(
    libraryId,
  ) as { id: number; name: string }[];
  const byId = new Map<number, ProcessListItem>();
  const out = procs.map((p) => {
    const item: ProcessListItem = { id: p.id, name: p.name, products: [] };
    byId.set(p.id, item);
    return item;
  });
  const prods = stmt(
    db,
    `SELECT pp.process_id, pp.name FROM process_products pp
     JOIN processes p ON p.id = pp.process_id WHERE p.library_id = ?
     ORDER BY pp.process_id, pp.idx`,
  ).all(libraryId) as { process_id: number; name: string }[];
  for (const x of prods) byId.get(x.process_id)?.products.push(x.name);
  return out;
}

/** Id of the first process in the library that outputs `productName`, if any. */
export function findProcessByProduct(
  db: Database.Database,
  libraryId: number,
  productName: string,
): number | undefined {
  const row = stmt(
    db,
    `SELECT p.id FROM process_products pp JOIN processes p ON p.id = pp.process_id
     WHERE p.library_id = ? AND pp.name = ? ORDER BY p.id LIMIT 1`,
  ).get(libraryId, productName) as { id: number } | undefined;
  return row?.id;
}

/**
 * Deletes the processes a re-import of `p` should replace: same identifier in the library,
 * or, without an identifier, same name and no identifier. Returns how many were deleted.
 */
export function deleteMatchingProcesses(
  db: Database.Database,
  libraryId: number,
  p: Process,
): number {
  return replaceKeysOf({ type: 'process', process: p }).reduce(
    (n, key) => n + deleteReplaceMatches(db, libraryId, key),
    0,
  );
}
