import type Database from 'better-sqlite3';
import { productKey } from '../../../core/engine/link';
import type { ProcessKind, StageType } from '../../../core/model';
import type {
  CategoryCount,
  LibraryInfo,
  MethodFactors,
  MethodInfo,
  Page,
  ProcessQuery,
  ProcessSummary,
  ProductFilter,
  ProductRef,
  ProductRefKind,
  StageQuery,
  StageSummary,
  UnitInfo,
} from '../../../shared/dto';
import { toFtsQuery } from './search';
import { optional, stmt } from './util';

export const DEFAULT_PAGE_SIZE = 200;
export const MAX_PAGE_SIZE = 1000;

/** Libraries with counts; project libraries first, then by name. */
export function listLibraries(db: Database.Database): LibraryInfo[] {
  const rows = stmt(
    db,
    `SELECT l.id, l.name, l.kind, l.comment, l.default_method, l.default_nw_set,
       l.default_method_library,
       (SELECT COUNT(*) FROM processes x WHERE x.library_id = l.id) AS processes,
       (SELECT COUNT(*) FROM product_stages x WHERE x.library_id = l.id) AS stages,
       (SELECT COUNT(*) FROM calculation_setups x WHERE x.library_id = l.id) AS setups,
       (SELECT COUNT(*) FROM methods x WHERE x.library_id = l.id) AS methods
     FROM libraries l ORDER BY (l.kind = 'project') DESC, l.name COLLATE NOCASE, l.id`,
  ).all() as {
    id: number;
    name: string;
    kind: LibraryInfo['kind'];
    comment: string | null;
    default_method: string | null;
    default_nw_set: string | null;
    default_method_library: string | null;
    processes: number;
    stages: number;
    setups: number;
    methods: number;
  }[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    ...optional('comment', r.comment),
    editable: r.kind === 'project',
    counts: { processes: r.processes, stages: r.stages, setups: r.setups, methods: r.methods },
    ...(r.default_method !== null && {
      defaultMethod: {
        method: r.default_method,
        ...optional('nwSet', r.default_nw_set),
        ...optional('library', r.default_method_library),
      },
    }),
  }));
}

/** Category of a process: its first product's, else the waste output's. */
const PROCESS_FROM = `FROM processes p
  JOIN libraries l ON l.id = p.library_id
  LEFT JOIN process_products pp ON pp.process_id = p.id AND pp.idx = 0
  LEFT JOIN process_waste_output wo ON wo.process_id = p.id`;
const CATEGORY_EXPR = `COALESCE(pp.category, wo.category, '')`;

const normPath = (s: string): string => s.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

/** One page of process summaries, sorted by name. */
export function listProcessSummaries(db: Database.Database, q: ProcessQuery): Page<ProcessSummary> {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (q.libraryId !== undefined) {
    where.push('p.library_id = ?');
    args.push(q.libraryId);
  }
  if (q.kind !== undefined) {
    where.push('p.kind = ?');
    args.push(q.kind);
  }
  if (q.categoryType !== undefined) {
    where.push('p.category_type = ?');
    args.push(q.categoryType);
  }
  if (q.exactCategory === true) {
    where.push(`rtrim(lower(replace(${CATEGORY_EXPR}, '/', '\\')), '\\') = ?`);
    args.push(normPath(q.category ?? ''));
  } else if (q.category !== undefined && normPath(q.category) !== '') {
    const prefix = normPath(q.category);
    const norm = `lower(replace(${CATEGORY_EXPR}, '/', '\\'))`;
    where.push(
      `(substr(${norm}, 1, ?) = ? AND (length(${norm}) = ? OR substr(${norm}, ? + 1, 1) = '\\'))`,
    );
    args.push(prefix.length, prefix, prefix.length, prefix.length);
  }
  const fts = q.text !== undefined ? toFtsQuery(q.text) : '';
  if (fts !== '') {
    where.push('p.id IN (SELECT rowid FROM process_fts WHERE process_fts MATCH ?)');
    args.push(fts);
  }
  const w = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Math.max(1, Math.floor(q.limit ?? DEFAULT_PAGE_SIZE)), MAX_PAGE_SIZE);
  const offset = Math.max(0, Math.floor(q.offset ?? 0));

  const total = (
    db.prepare(`SELECT COUNT(*) AS n ${PROCESS_FROM} ${w}`).get(...args) as { n: number }
  ).n;
  const rows = db
    .prepare(
      `SELECT p.id, p.library_id, l.name AS library, p.name, p.kind, p.category_type,
         ${CATEGORY_EXPR} AS category ${PROCESS_FROM} ${w}
       ORDER BY p.name COLLATE NOCASE, p.id LIMIT ? OFFSET ?`,
    )
    .all(...args, limit, offset) as {
    id: number;
    library_id: number;
    library: string;
    name: string;
    kind: ProcessKind;
    category_type: string;
    category: string;
  }[];
  return { items: summariesWithProducts(db, rows), total, offset };
}

interface SummaryRow {
  id: number;
  library_id: number;
  library: string;
  name: string;
  kind: ProcessKind;
  category_type: string;
  category: string;
}

function summariesWithProducts(db: Database.Database, rows: SummaryRow[]): ProcessSummary[] {
  const byId = new Map<number, string[]>();
  if (rows.length > 0) {
    const ids = rows.map((r) => r.id).join(',');
    const prods = db
      .prepare(
        `SELECT process_id, name FROM process_products WHERE process_id IN (${ids})
         ORDER BY process_id, idx`,
      )
      .all() as { process_id: number; name: string }[];
    for (const x of prods) {
      const l = byId.get(x.process_id);
      if (l) l.push(x.name);
      else byId.set(x.process_id, [x.name]);
    }
  }
  return rows.map((r) => ({
    id: r.id,
    libraryId: r.library_id,
    library: r.library,
    name: r.name,
    kind: r.kind,
    categoryType: r.category_type,
    category: r.category,
    products: byId.get(r.id) ?? [],
  }));
}

/** Category type / category path / process count for a library's tree. */
export function processCategories(db: Database.Database, libraryId: number): CategoryCount[] {
  const rows = db
    .prepare(
      `SELECT p.category_type, ${CATEGORY_EXPR} AS cat, COUNT(*) AS n ${PROCESS_FROM}
       WHERE p.library_id = ? GROUP BY p.category_type, cat ORDER BY p.category_type, cat`,
    )
    .all(libraryId) as { category_type: string; cat: string; n: number }[];
  return rows.map((r) => ({ categoryType: r.category_type, category: r.cat, count: r.n }));
}

/** SQL LIKE pattern pieces for each word of `text` (lower-cased, wildcards escaped). */
function likeWords(text: string): string[] {
  return (text.match(/[\p{L}\p{N}]+/gu) ?? []).map(
    (w) => `%${w.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`,
  );
}

const STAGE_FROM = `FROM product_stages s JOIN libraries l ON l.id = s.library_id
  LEFT JOIN stage_products sp ON sp.stage_id = s.id AND sp.idx = 0`;

function stageWhere(q: StageQuery): { w: string; args: (string | number)[] } {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (q.libraryId !== undefined) {
    where.push('s.library_id = ?');
    args.push(q.libraryId);
  }
  if (q.stageType !== undefined) {
    where.push('s.stage_type = ?');
    args.push(q.stageType);
  }
  for (const pat of q.text !== undefined ? likeWords(q.text) : []) {
    where.push("lower(sp.name) LIKE ? ESCAPE '\\'");
    args.push(pat);
  }
  return { w: where.length > 0 ? `WHERE ${where.join(' AND ')}` : '', args };
}

/** How many product stages `listStageSummaries` would return without a limit. */
export function countStageSummaries(db: Database.Database, q: StageQuery): number {
  const { w, args } = stageWhere(q);
  return (db.prepare(`SELECT COUNT(*) AS n ${STAGE_FROM} ${w}`).get(...args) as { n: number }).n;
}

/** Product stages (first product's name), sorted by name. */
export function listStageSummaries(db: Database.Database, q: StageQuery): StageSummary[] {
  const { w, args } = stageWhere(q);
  const limit = q.limit === undefined ? -1 : Math.max(1, Math.floor(q.limit));
  const rows = db
    .prepare(
      `SELECT s.id, s.library_id, l.name AS library, COALESCE(sp.name, '') AS name, s.stage_type,
         COALESCE(sp.category, '') AS category, s.unverified
       ${STAGE_FROM} ${w} ORDER BY name COLLATE NOCASE, s.id LIMIT ?`,
    )
    .all(...args, limit) as {
    id: number;
    library_id: number;
    library: string;
    name: string;
    stage_type: StageSummary['stageType'];
    category: string;
    unverified: number;
  }[];
  return rows.map((r) => ({
    id: r.id,
    libraryId: r.library_id,
    library: r.library,
    name: r.name,
    stageType: r.stage_type,
    category: r.category,
    unverified: r.unverified === 1,
  }));
}

const WASTE_KIND = { treatment: 'wasteTreatment', scenario: 'wasteScenario' } as const;

/**
 * Process products and waste treatment / waste scenario outputs (via the FTS index) and product
 * stages (first product) whose name has all the words of `text`; project libraries first.
 * `filter` limits the kinds (and stage types) returned.
 */
export function searchProducts(
  db: Database.Database,
  text: string,
  limit = 50,
  filter: ProductFilter = {},
): ProductRef[] {
  const words = (text.match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => w.toLowerCase());
  if (words.length === 0) return [];
  const want = (k: ProductRefKind): boolean => !filter.kinds || filter.kinds.includes(k);
  const wasteKinds = (['treatment', 'scenario'] as const).filter((k) => want(WASTE_KIND[k]));
  const out: ProductRef[] = [];
  const matches = (name: string): boolean => {
    const lower = name.toLowerCase();
    return words.every((w) => lower.includes(w));
  };

  if (want('product') || wasteKinds.length > 0) {
    const fts = `products : (${toFtsQuery(text)})`;
    // Without products wanted, only processes with a wanted waste output can match: filter in SQL
    // so they aren't crowded out of the limit by product processes.
    const onlyWaste = want('product')
      ? ''
      : `AND p.id IN (SELECT process_id FROM process_waste_output
           WHERE kind IN (${wasteKinds.map((k) => `'${k}'`).join(',')}))`;
    const hits = db
      .prepare(
        `SELECT p.id, p.library_id, l.name AS library, l.kind
         FROM process_fts JOIN processes p ON p.id = process_fts.rowid
         JOIN libraries l ON l.id = p.library_id
         WHERE process_fts MATCH ? ${onlyWaste}
         ORDER BY (l.kind = 'project') DESC, bm25(process_fts, 10.0, 5.0), p.id LIMIT ?`,
      )
      .all(fts, limit * 2) as {
      id: number;
      library_id: number;
      library: string;
      kind: ProductRef['libraryKind'];
    }[];
    const prods = stmt(
      db,
      'SELECT name, unit FROM process_products WHERE process_id = ? ORDER BY idx',
    );
    const waste = stmt(
      db,
      'SELECT name, unit, kind FROM process_waste_output WHERE process_id = ?',
    );
    for (const h of hits) {
      const at = { id: h.id, libraryId: h.library_id, library: h.library, libraryKind: h.kind };
      if (want('product')) {
        for (const x of prods.all(h.id) as { name: string; unit: string }[]) {
          if (!matches(x.name)) continue;
          out.push({ product: x.name, unit: x.unit, source: 'process', kind: 'product', ...at });
        }
      }
      const w = waste.get(h.id) as
        { name: string; unit: string; kind: 'treatment' | 'scenario' } | undefined;
      if (w && want(WASTE_KIND[w.kind]) && matches(w.name)) {
        out.push({
          product: w.name,
          unit: w.unit,
          source: 'process',
          kind: WASTE_KIND[w.kind],
          ...at,
        });
      }
    }
  }

  if (want('stage') && filter.stageTypes?.length !== 0) {
    const where = likeWords(text).map(() => "lower(sp.name) LIKE ? ESCAPE '\\'");
    const types = filter.stageTypes ?? [];
    if (types.length > 0) where.push(`s.stage_type IN (${types.map(() => '?').join(',')})`);
    const stages = db
      .prepare(
        `SELECT sp.stage_id AS id, sp.name, sp.unit, s.stage_type, s.library_id,
           l.name AS library, l.kind
         FROM stage_products sp JOIN product_stages s ON s.id = sp.stage_id
         JOIN libraries l ON l.id = s.library_id
         WHERE sp.idx = 0 AND ${where.join(' AND ')} ORDER BY sp.name COLLATE NOCASE LIMIT ?`,
      )
      .all(...likeWords(text), ...types, limit) as {
      id: number;
      name: string;
      unit: string;
      stage_type: StageType;
      library_id: number;
      library: string;
      kind: ProductRef['libraryKind'];
    }[];
    for (const s of stages) {
      out.push({
        product: s.name,
        unit: s.unit,
        source: 'stage',
        kind: 'stage',
        stageType: s.stage_type,
        id: s.id,
        libraryId: s.library_id,
        library: s.library,
        libraryKind: s.kind,
      });
    }
  }
  const rank = (r: ProductRef): number => (r.libraryKind === 'project' ? 0 : 1);
  return out
    .map((r, i) => ({ r, i }))
    .sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.r);
}

const keyFunctionOn = new WeakSet<Database.Database>();

/**
 * The names (as given) that no process product, waste treatment or waste scenario output, or
 * product stage provides anywhere in the database. Names compare as the engine links them
 * (`productKey`: trimmed, JavaScript lower-case, so non-ASCII letters fold the same way). Blank
 * names are not reported. `providers` is the names' `providersByName`, for a caller that has it:
 * that lookup reads every product name.
 */
export function resolveNames(
  db: Database.Database,
  names: readonly string[],
  providers: ReadonlyMap<string, readonly string[]> = providersByName(db, names),
): string[] {
  const byKey = new Map<string, string[]>();
  for (const n of names) {
    const k = productKey(n);
    if (k === '') continue;
    const l = byKey.get(k);
    if (l) l.push(n);
    else byKey.set(k, [n]);
  }
  return [...byKey.values()].filter((l) => providers.get(l[0]!)?.length === 0).flat();
}

/**
 * For each non-blank name (as given, in first-seen order): the names of the libraries whose
 * process products, waste treatment or waste scenario outputs, or product stages provide it, as
 * the engine links (`productKey`), in library id order. An empty list: nothing provides it.
 */
export function providersByName(
  db: Database.Database,
  names: readonly string[],
  /** Only process products: what a waste scenario's separated row can name. */
  { materials = false }: { materials?: boolean } = {},
): Map<string, string[]> {
  const byKey = new Map<string, string[]>();
  for (const n of names) {
    const k = productKey(n);
    if (k === '') continue;
    const l = byKey.get(k);
    if (l) {
      if (!l.includes(n)) l.push(n);
    } else byKey.set(k, [n]);
  }
  const out = new Map<string, string[]>();
  if (byKey.size === 0) return out;
  if (!keyFunctionOn.has(db)) {
    db.function('lca_product_key', { deterministic: true }, (s: unknown) =>
      typeof s === 'string' ? productKey(s) : null,
    );
    keyFunctionOn.add(db);
  }
  const keys = [...byKey.keys()];
  const libsByKey = new Map<string, Set<string>>();
  // Chunks stay well under SQLite's bound-parameter limit (three lists per statement).
  for (let i = 0; i < keys.length; i += 250) {
    const chunk = keys.slice(i, i + 250);
    const marks = chunk.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT k, l.name AS lib FROM (
           SELECT lca_product_key(pp.name) AS k, p.library_id AS lid FROM process_products pp
             JOIN processes p ON p.id = pp.process_id WHERE lca_product_key(pp.name) IN (${marks})
           ${
             materials
               ? ''
               : `UNION SELECT lca_product_key(w.name), p.library_id FROM process_waste_output w
             JOIN processes p ON p.id = w.process_id WHERE lca_product_key(w.name) IN (${marks})
           UNION SELECT lca_product_key(sp.name), s.library_id FROM stage_products sp
             JOIN product_stages s ON s.id = sp.stage_id
             WHERE sp.idx = 0 AND lca_product_key(sp.name) IN (${marks})`
           }
         ) JOIN libraries l ON l.id = lid ORDER BY l.id`,
      )
      .all(...(materials ? chunk : [...chunk, ...chunk, ...chunk])) as { k: string; lib: string }[];
    for (const r of rows) {
      const s = libsByKey.get(r.k);
      if (s) s.add(r.lib);
      else libsByKey.set(r.k, new Set([r.lib]));
    }
  }
  for (const k of keys) {
    const libs = [...(libsByKey.get(k) ?? [])];
    for (const n of byKey.get(k)!) out.set(n, libs);
  }
  return out;
}

export function listUnits(db: Database.Database): UnitInfo[] {
  const rows = stmt(
    db,
    'SELECT name, quantity, factor, reference_unit FROM units ORDER BY quantity, name',
  ).all() as { name: string; quantity: string; factor: number; reference_unit: string }[];
  return rows.map((r) => ({
    name: r.name,
    quantity: r.quantity,
    factor: r.factor,
    referenceUnit: r.reference_unit,
  }));
}

/** Method overview: structure and counts only (the characterization factors are not loaded). */
export function getMethodInfo(db: Database.Database, id: number): MethodInfo {
  const m = stmt(
    db,
    `SELECT m.id, m.library_id, l.name AS library, l.kind AS library_kind, m.name, m.category,
       m.comment, m.version, m.use_damage, m.use_normalization, m.use_weighting, m.use_addition, m.weighting_unit
     FROM methods m JOIN libraries l ON l.id = m.library_id WHERE m.id = ?`,
  ).get(id) as
    | {
        id: number;
        library_id: number;
        library: string;
        library_kind: string;
        name: string;
        category: string | null;
        comment: string | null;
        version: string | null;
        use_damage: number;
        use_normalization: number;
        use_weighting: number;
        use_addition: number;
        weighting_unit: string | null;
      }
    | undefined;
  if (!m) throw new Error(`No method with id ${id}`);
  const ics = stmt(
    db,
    `SELECT ic.name, ic.unit, (SELECT COUNT(*) FROM cfs c WHERE c.impact_category_id = ic.id) AS n
     FROM impact_categories ic WHERE ic.method_id = ? ORDER BY ic.idx`,
  ).all(id) as { name: string; unit: string; n: number }[];
  const dcs = stmt(
    db,
    'SELECT id, name, unit FROM damage_categories WHERE method_id = ? ORDER BY idx',
  ).all(id) as { id: number; name: string; unit: string }[];
  const dfs = stmt(
    db,
    'SELECT impact_category, factor FROM damage_factors WHERE damage_category_id = ? ORDER BY idx',
  );
  const sets = stmt(db, 'SELECT id, name, level FROM nw_sets WHERE method_id = ? ORDER BY idx').all(
    id,
  ) as { id: number; name: string; level: 'damage' | 'impact' }[];
  const nwValues = stmt(
    db,
    'SELECT step, category, value FROM nw_values WHERE nw_set_id = ? ORDER BY step, idx',
  );
  return {
    id: m.id,
    libraryId: m.library_id,
    library: m.library,
    name: m.name,
    editable: m.library_kind === 'project',
    ...optional('category', m.category),
    ...optional('comment', m.comment),
    ...optional('version', m.version),
    useDamage: m.use_damage === 1,
    useNormalization: m.use_normalization === 1,
    useWeighting: m.use_weighting === 1,
    useAddition: m.use_addition === 1,
    ...optional('weightingUnit', m.weighting_unit),
    impactCategories: ics.map((x) => ({ name: x.name, unit: x.unit, factorCount: x.n })),
    damageCategories: dcs.map((d) => ({
      name: d.name,
      unit: d.unit,
      factors: (dfs.all(d.id) as { impact_category: string; factor: number }[]).map((f) => ({
        impactCategory: f.impact_category,
        factor: f.factor,
      })),
    })),
    nwSets: sets.map((s) => ({
      name: s.name,
      level: s.level,
      values: mergeNwValues(
        nwValues.all(s.id) as {
          step: 'normalization' | 'weighting';
          category: string;
          value: number;
        }[],
      ),
    })),
  };
}

/** One row per category: normalisation categories in order, then weighting-only ones. */
function mergeNwValues(
  rows: readonly { step: 'normalization' | 'weighting'; category: string; value: number }[],
): MethodInfo['nwSets'][number]['values'] {
  const byCategory = new Map<string, MethodInfo['nwSets'][number]['values'][number]>();
  for (const step of ['normalization', 'weighting'] as const) {
    for (const r of rows) {
      if (r.step !== step) continue;
      let v = byCategory.get(r.category);
      if (!v) byCategory.set(r.category, (v = { category: r.category }));
      v[step] = r.value;
    }
  }
  return [...byCategory.values()];
}

/** Most factors one `method:factors` answer carries (ReCiPe's largest category has a few thousand). */
export const MAX_METHOD_FACTORS = 50_000;

/** The characterisation factors of one impact category of a method, in stored order. */
export function getMethodFactors(
  db: Database.Database,
  methodId: number,
  impactCategory: string,
): MethodFactors {
  const ic = stmt(
    db,
    'SELECT id, name, unit FROM impact_categories WHERE method_id = ? AND name = ?',
  ).get(methodId, impactCategory) as { id: number; name: string; unit: string } | undefined;
  if (!ic) throw new Error(`The method has no impact category "${impactCategory}"`);
  const { n } = stmt(db, 'SELECT COUNT(*) AS n FROM cfs WHERE impact_category_id = ?').get(
    ic.id,
  ) as { n: number };
  const rows = stmt(
    db,
    `SELECT id, substance, compartment, sub_compartment, cas, location, value, unit
     FROM cfs WHERE impact_category_id = ? ORDER BY id LIMIT ?`,
  ).all(ic.id, MAX_METHOD_FACTORS) as {
    id: number;
    substance: string;
    compartment: string;
    sub_compartment: string;
    cas: string | null;
    location: string | null;
    value: number;
    unit: string;
  }[];
  return {
    impactCategory: ic.name,
    unit: ic.unit,
    rows: rows.map((r) => ({
      id: r.id,
      substance: r.substance,
      compartment: r.compartment,
      subCompartment: r.sub_compartment,
      ...optional('cas', r.cas),
      ...optional('location', r.location),
      value: r.value,
      unit: r.unit,
    })),
    total: n,
    truncated: n > rows.length,
  };
}
