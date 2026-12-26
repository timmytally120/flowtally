import type Database from 'better-sqlite3';
import { optional, stmt } from './util';

/**
 * Turns free text into a safe FTS5 query: every letter/digit run becomes a quoted prefix
 * term, all ANDed. Operators, quotes and punctuation in the input are dropped, so nothing
 * the user types can break the syntax. Returns '' when no term remains.
 */
export function toFtsQuery(input: string): string {
  const terms = input.match(/[\p{L}\p{N}]+/gu) ?? [];
  return terms.map((t) => `"${t}"*`).join(' ');
}

export interface ProcessHit {
  id: number;
  libraryId: number;
  name: string;
  products: string[];
  /** bm25 score: lower is a better match. */
  rank: number;
}

/** Full-text search over process names and product names, best match first. */
export function searchProcesses(db: Database.Database, query: string, limit = 50): ProcessHit[] {
  const q = toFtsQuery(query);
  if (q === '') return [];
  const rows = stmt(
    db,
    `SELECT p.id, p.library_id, p.name, bm25(process_fts, 10.0, 5.0) AS rank
     FROM process_fts JOIN processes p ON p.id = process_fts.rowid
     WHERE process_fts MATCH ? ORDER BY rank, p.id LIMIT ?`,
  ).all(q, limit) as { id: number; library_id: number; name: string; rank: number }[];
  const prods = stmt(db, 'SELECT name FROM process_products WHERE process_id = ? ORDER BY idx');
  return rows.map((r) => ({
    id: r.id,
    libraryId: r.library_id,
    name: r.name,
    products: (prods.all(r.id) as { name: string }[]).map((x) => x.name),
    rank: r.rank,
  }));
}

export interface SubstanceHit {
  id: number;
  name: string;
  compartment: string;
  unit: string;
  cas?: string;
  rank: number;
}

/** Full-text search over substance name, compartment and CAS number. */
export function searchSubstances(db: Database.Database, query: string, limit = 50): SubstanceHit[] {
  const q = toFtsQuery(query);
  if (q === '') return [];
  const rows = stmt(
    db,
    `SELECT s.id, s.name, s.compartment, s.unit, s.cas, bm25(substance_fts, 10.0, 1.0, 5.0) AS rank
     FROM substance_fts JOIN substances s ON s.id = substance_fts.rowid
     WHERE substance_fts MATCH ? ORDER BY rank, s.id LIMIT ?`,
  ).all(q, limit) as {
    id: number;
    name: string;
    compartment: string;
    unit: string;
    cas: string | null;
    rank: number;
  }[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    compartment: r.compartment,
    unit: r.unit,
    ...optional('cas', r.cas),
    rank: r.rank,
  }));
}
