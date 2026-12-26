import type Database from 'better-sqlite3';
import type { Compartment, ElementaryFlow } from '../../../core/model';
import { toFtsQuery } from './search';
import { optional, stmt } from './util';

const SYNONYM_SEPARATOR = ' | ';

/**
 * Stores elementary-flow master data, one row per UUID. A UUID seen again (e.g. the same FEDEFL
 * flow in two packages) is updated in place; synonyms are kept ` | `-joined for full-text search.
 */
export function saveFlows(db: Database.Database, flows: readonly ElementaryFlow[]): void {
  const up = stmt(
    db,
    `INSERT INTO flows (uuid, list, name, compartment, sub_compartment, context, ref_unit, cas,
       formula, synonyms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (uuid) DO UPDATE SET list = excluded.list, name = excluded.name,
       compartment = excluded.compartment, sub_compartment = excluded.sub_compartment,
       context = excluded.context, ref_unit = excluded.ref_unit, cas = excluded.cas,
       formula = excluded.formula, synonyms = excluded.synonyms`,
  );
  db.transaction(() => {
    for (const f of flows) {
      up.run(
        f.uuid,
        f.list ?? null,
        f.name,
        f.compartment ?? null,
        f.subCompartment,
        f.context,
        f.unit,
        f.cas ?? null,
        f.formula ?? null,
        f.synonyms.join(SYNONYM_SEPARATOR),
      );
    }
  })();
}

interface FlowRow {
  uuid: string;
  list: string | null;
  name: string;
  compartment: string | null;
  sub_compartment: string;
  context: string;
  ref_unit: string;
  cas: string | null;
  formula: string | null;
  synonyms: string;
}

const FLOW_COLUMNS = `uuid, list, name, compartment, sub_compartment, context, ref_unit, cas,
  formula, synonyms`;

function toFlow(r: FlowRow): ElementaryFlow {
  return {
    uuid: r.uuid,
    ...optional('list', r.list),
    name: r.name,
    ...(r.compartment !== null && { compartment: r.compartment as Compartment }),
    subCompartment: r.sub_compartment,
    context: r.context,
    unit: r.ref_unit,
    ...optional('cas', r.cas),
    ...optional('formula', r.formula),
    synonyms: r.synonyms === '' ? [] : r.synonyms.split(SYNONYM_SEPARATOR),
  };
}

export function loadFlow(db: Database.Database, uuid: string): ElementaryFlow | undefined {
  const r = stmt(db, `SELECT ${FLOW_COLUMNS} FROM flows WHERE uuid = ?`).get(uuid) as
    FlowRow | undefined;
  return r && toFlow(r);
}

/** Every stored flow, optionally of one list only, in insertion order. */
export function listFlows(db: Database.Database, list?: string): ElementaryFlow[] {
  const rows = (
    list === undefined
      ? stmt(db, `SELECT ${FLOW_COLUMNS} FROM flows ORDER BY id`).all()
      : stmt(db, `SELECT ${FLOW_COLUMNS} FROM flows WHERE list = ? ORDER BY id`).all(list)
  ) as FlowRow[];
  return rows.map(toFlow);
}

export function countFlows(db: Database.Database): number {
  return (stmt(db, 'SELECT COUNT(*) AS n FROM flows').get() as { n: number }).n;
}

export interface FlowHit extends ElementaryFlow {
  /** bm25 score: lower is a better match. */
  readonly rank: number;
}

/** Full-text search over flow name, synonyms, CAS and context, best match first. */
export function searchFlows(db: Database.Database, query: string, limit = 50): FlowHit[] {
  const q = toFtsQuery(query);
  if (q === '') return [];
  const rows = stmt(
    db,
    `SELECT f.uuid, f.list, f.name, f.compartment, f.sub_compartment, f.context, f.ref_unit,
       f.cas, f.formula, f.synonyms, bm25(flow_fts, 10.0, 4.0, 5.0, 1.0) AS rank
     FROM flow_fts JOIN flows f ON f.id = flow_fts.rowid
     WHERE flow_fts MATCH ? ORDER BY rank, f.id LIMIT ?`,
  ).all(q, limit) as (FlowRow & { rank: number })[];
  return rows.map((r) => ({ ...toFlow(r), rank: r.rank }));
}
