/**
 * What an import replaces in its destination library, counted with the same conditions
 * the import deletes by (`repositories/replace-match.ts`): before the import, from the keys the
 * wizard's dry run collected, and while storing, from each record just before it replaces.
 */
import type Database from 'better-sqlite3';
import type { ImportRecord } from '../../core/io/records';
import type { Parameter, RecordCounts } from '../../core/model';
import type { ImportReplacements, ReplacementGroup } from '../../shared/dto';
import {
  databaseParameterConflicts,
  findReplaceMatches,
  type DatabaseParameterConflict,
  REPLACE_KINDS,
  replaceKeyId,
  replaceKeysOf,
  type ReplaceKey,
} from './repositories';

/** Names listed per group. */
const MAX_NAMES = 5;

/** The distinct replacement keys of a file's records, in file order (the dry run). */
export class ReplacementKeys {
  private readonly keys = new Map<string, ReplaceKey>();
  private readonly databaseParameters: Parameter[] = [];

  add(r: ImportRecord): void {
    if (r.type === 'parameters') {
      this.databaseParameters.push(...r.parameters.filter((p) => p.scope === 'database'));
    }
    for (const key of replaceKeysOf(r)) this.addKey(key);
  }

  addKey(key: ReplaceKey): void {
    const id = replaceKeyId(key);
    if (!this.keys.has(id)) this.keys.set(id, key);
  }

  get size(): number {
    return this.keys.size;
  }

  /** The file's database parameters that the database defines differently now. */
  databaseConflicts(db: Database.Database): DatabaseParameterConflict[] {
    return databaseParameterConflicts(db, this.databaseParameters);
  }

  /** What these keys would replace in library `libraryId`. */
  countIn(
    db: Database.Database,
    library: string,
    libraryId: number | undefined,
  ): ImportReplacements {
    if (libraryId === undefined) return { library, exists: false, groups: [], total: 0 };
    const groups = new Map<string, ReplacementGroup>();
    for (const key of this.keys.values()) {
      const matches = findReplaceMatches(db, libraryId, key);
      if (matches.length === 0) continue;
      const gid = `${key.kind}:${key.by}`;
      let g = groups.get(gid);
      if (!g) {
        g = { kind: key.kind, by: key.by, count: 0, names: [] };
        groups.set(gid, g);
      }
      g.count += matches.length;
      for (const m of matches) {
        if (g.names.length < MAX_NAMES && !g.names.includes(m.name)) g.names.push(m.name);
      }
    }
    const order = (g: ReplacementGroup) =>
      REPLACE_KINDS.indexOf(g.kind as (typeof REPLACE_KINDS)[number]) * 2 +
      (g.by === 'identifier' ? 0 : 1);
    const list = [...groups.values()].sort((a, b) => order(a) - order(b));
    return {
      library,
      exists: true,
      groups: list,
      total: list.reduce((n, g) => n + g.count, 0),
    };
  }
}

/**
 * Counts, while an import stores, the stored records each incoming record replaces. Call
 * `before(record)` just before the record's matches are deleted. Only a key's first use counts:
 * later matches of the same key are records this import stored itself.
 */
export class ReplacementTally {
  private readonly seen = new Set<string>();
  private readonly counts: Partial<Record<string, number>> = {};

  constructor(private readonly db: Database.Database) {}

  before(libraryId: number, r: ImportRecord): void {
    for (const key of replaceKeysOf(r)) {
      const id = replaceKeyId(key);
      if (this.seen.has(id)) continue;
      this.seen.add(id);
      const n = findReplaceMatches(this.db, libraryId, key).length;
      if (n > 0) this.counts[key.kind] = (this.counts[key.kind] ?? 0) + n;
    }
  }

  /** Kinds with at least one replaced record. */
  get replaced(): RecordCounts {
    return { ...this.counts };
  }
}
