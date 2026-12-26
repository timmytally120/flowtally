import type Database from 'better-sqlite3';
import { ProductIndex, productKey } from '../../../core/engine/link';
import { toReference } from '../../../core/model';
import type {
  Dependents,
  DependentSetup,
  DependentUser,
  DependentsPerLibrary,
} from '../../../shared/dto';
import { PROVIDED, sharedNames } from './product-names';
import { libraryRowById, linkOrderOfAll, type LibraryRow } from './project-libraries';
import { loadUnitTable } from './reference';
import { stmt } from './util';

/**
 * What uses a process, a product stage or a library. Names link as in a
 * calculation: the engine's own `ProductIndex` picks the provider, over the same lists of
 * libraries. A calculation loads the libraries of its products and the ones those link to, so
 * each library's list is one place where a name can link, and so are the lists that a saved setup
 * with products of several projects brings together.
 */

type OwnerKind = DependentUser['kind'];

/** One name that links can find: a product, waste output or product stage. */
interface Provider {
  readonly kind: OwnerKind;
  readonly owner: number;
  readonly product: string;
  readonly library: string;
  readonly processId?: string;
}

/** One name a process or product stage uses. */
interface Use {
  readonly kind: OwnerKind;
  readonly owner: number;
  readonly library: number;
  readonly name: string;
  readonly provider: string | null;
}

/** What is about to be deleted; without `item`, the whole library. */
interface Target {
  readonly library: LibraryRow;
  readonly item?: { readonly kind: OwnerKind; readonly id: number };
}

/** The most users named; the counts per library cover all of them. */
export const MAX_DEPENDENT_USERS = 200;

/** Whether a unit is in the database: the engine leaves out products in any other. */
function unitCheck(db: Database.Database): (unit: string) => boolean {
  const units = loadUnitTable(db);
  const answers = new Map<string, boolean>();
  return (unit) => {
    let answer = answers.get(unit);
    if (answer === undefined) {
      try {
        toReference(1, unit, units);
        answer = true;
      } catch {
        answer = false;
      }
      answers.set(unit, answer);
    }
    return answer;
  };
}

function providersIn(
  db: Database.Database,
  library: LibraryRow,
  known: (unit: string) => boolean,
): Provider[] {
  const rows = stmt(db, PROVIDED).all({ id: library.id }) as {
    kind: OwnerKind;
    owner: number;
    product: string;
    unit: string;
    processId: string | null;
  }[];
  return rows
    .filter((r) => known(r.unit))
    .map(({ kind, owner, product, processId }) => ({
      kind,
      owner,
      product,
      library: library.name,
      ...(processId !== null && { processId }),
    }));
}

/**
 * Every different exchange name, one index step each: a library of system processes has millions
 * of exchanges, and hardly any is an input.
 */
const EXCHANGE_NAMES = `
  WITH RECURSIVE n(name) AS (
    SELECT MIN(name) FROM exchanges
    UNION ALL SELECT (SELECT MIN(name) FROM exchanges WHERE name > n.name) FROM n
      WHERE n.name IS NOT NULL)
  SELECT name FROM n WHERE name IS NOT NULL`;

const INPUTS_NAMED = `
  SELECT 'process' AS kind, p.id AS owner, p.library_id AS library, e.name, e.provider
    FROM exchanges e JOIN processes p ON p.id = e.process_id
    WHERE e.name = ? AND e.kind = 'technosphere'`;

/** A product stage without a product is never calculated, so its lines aren't uses. */
const OTHER_USES = `
  SELECT 'process' AS kind, p.id AS owner, p.library_id AS library, f.destination AS name,
      NULL AS provider
    FROM waste_fractions f JOIN processes p ON p.id = f.process_id
    WHERE p.category_type = 'Waste scenario'
  UNION ALL SELECT 'stage', s.id, s.library_id, l.name, NULL
    FROM stage_lines l JOIN product_stages s ON s.id = l.stage_id
    WHERE EXISTS (SELECT 1 FROM stage_products sp WHERE sp.stage_id = s.id AND sp.idx = 0)`;

/** Every use, in any library, of a name in `keys`. */
function* usesOfNames(db: Database.Database, keys: ReadonlySet<string>): Generator<Use> {
  const names = stmt(db, EXCHANGE_NAMES).pluck().all() as string[];
  for (const name of names) {
    if (keys.has(productKey(name))) yield* stmt(db, INPUTS_NAMED).all(name) as Use[];
  }
  for (const u of stmt(db, OTHER_USES).all() as Use[]) if (keys.has(productKey(u.name))) yield u;
}

/** The libraries that a calculation of products of the libraries `of` links over. */
interface LinkList {
  readonly of: string;
  readonly names: ReadonlySet<string>;
  /** Whether the name, used in library `from`, links to what is being deleted. */
  links(name: string, from: string, provider?: string): boolean;
  /** The library that would provide the name afterwards. */
  instead(name: string, from: string): string | undefined;
}

interface SetupLine {
  readonly id: number;
  readonly name: string;
  readonly library: string;
  readonly product: string;
  readonly project: string;
}

/** Every setup's product lines, by setup. */
function setupLines(db: Database.Database): Map<number, SetupLine[]> {
  const rows = stmt(
    db,
    `SELECT s.id, s.name, l.name AS library, sp.product, sp.project FROM setup_products sp
       JOIN calculation_setups s ON s.id = sp.setup_id JOIN libraries l ON l.id = s.library_id
       ORDER BY l.id, s.name, s.id, sp.idx`,
  ).all() as SetupLine[];
  const out = new Map<number, SetupLine[]>();
  for (const r of rows) {
    const lines = out.get(r.id);
    if (lines) lines.push(r);
    else out.set(r.id, [r]);
  }
  return out;
}

const listKey = (names: Iterable<string>): string => JSON.stringify([...new Set(names)]);

function linkListsWith(
  db: Database.Database,
  target: Target,
  libraries: readonly LibraryRow[],
  setups: ReadonlyMap<number, readonly SetupLine[]>,
): { keys: Set<string>; lists: LinkList[] } {
  const known = unitCheck(db);
  const all = new Map<number, readonly Provider[]>();
  const providers = (library: LibraryRow): readonly Provider[] => {
    let list = all.get(library.id);
    if (!list) all.set(library.id, (list = providersIn(db, library, known)));
    return list;
  };
  const { item } = target;
  const isTarget = (p: Provider): boolean =>
    p.library === target.library.name &&
    (item === undefined || (p.kind === item.kind && p.owner === item.id));
  const keys = new Set(
    providers(target.library)
      .filter(isTarget)
      .map((p) => productKey(p.product)),
  );
  keys.delete('');
  if (keys.size === 0) return { keys, lists: [] };

  const byName = new Map(libraries.map((l) => [l.name, l]));
  const calculated = new Map(libraries.map((l) => [listKey([l.name]), [l]]));
  for (const lines of setups.values()) {
    const own = new Set(lines.map((l) => l.project));
    if (own.size < 2) continue;
    const rows = [...own].map((n) => byName.get(n)).filter((l) => l !== undefined);
    calculated.set(listKey(own), rows);
  }
  const lists = [...calculated].flatMap(([of, own]): LinkList[] => {
    // A deleted library's own products aren't calculated any more, so their lists don't count.
    if (item === undefined && own.some((l) => l.id === target.library.id)) return [];
    const order = linkOrderOfAll(db, own);
    if (!order.some((l) => l.id === target.library.id)) return [];
    const candidates = order.flatMap((l) =>
      providers(l).filter((p) => keys.has(productKey(p.product))),
    );
    const names = order.map((l) => l.name);
    const index = new ProductIndex(candidates, names);
    const others = candidates.filter((p) => !isTarget(p));
    const afterwards = new ProductIndex(others, names);
    const answers = new Map<string, boolean>();
    const links = (name: string, from: string, provider?: string): boolean => {
      const r = index.resolve(name, from, provider);
      if (r.ok) return isTarget(candidates[r.activity]!);
      // Two of the same name in the library: no link to either, but the library is what it names.
      return item === undefined && r.candidates.some((c) => isTarget(candidates[c]!));
    };
    return [
      {
        of,
        names: new Set(names),
        links: (name, from, provider) => {
          const id = JSON.stringify([productKey(name), from, provider]);
          let answer = answers.get(id);
          if (answer === undefined) answers.set(id, (answer = links(name, from, provider)));
          return answer;
        },
        instead: (name, from) => {
          const r = afterwards.resolve(name, from);
          return r.ok ? others[r.activity]!.library : undefined;
        },
      },
    ];
  });
  return { keys, lists };
}

/** The setups with a product line that links to the item, and what they would use without it. */
function setupsOfItem(
  setups: ReadonlyMap<number, readonly SetupLine[]>,
  keys: ReadonlySet<string>,
  lists: readonly LinkList[],
): DependentSetup[] {
  const byKey = new Map(lists.map((l) => [l.of, l]));
  const out: DependentSetup[] = [];
  for (const lines of setups.values()) {
    const list = byKey.get(listKey(lines.map((l) => l.project)));
    const named = lines.filter(
      (l) => keys.has(productKey(l.product)) && list?.links(l.product, l.project),
    );
    if (named.length === 0) continue;
    const { id, name, library } = named[0]!;
    const others = named.map((l) => list!.instead(l.product, l.project));
    const instead = others.includes(undefined) ? undefined : others[0];
    out.push({ id, name, library, ...(instead !== undefined && { instead }) });
  }
  return out;
}

/**
 * The other libraries' setups that name the library's products or a method of it, and the libraries
 * whose default method is one of its own. A method named without a library is this library's if no
 * other has one of that name.
 */
function setupsOfLibrary(
  db: Database.Database,
  library: LibraryRow,
): Pick<Dependents, 'setups' | 'defaultMethodOf'> {
  const methodIsIts = (lib: string, method: string): string =>
    `(${lib} = @name OR (${lib} IS NULL AND ${method} IN (SELECT name FROM methods
       GROUP BY name HAVING COUNT(*) = 1 AND MIN(library_id) = @id)))`;
  const at = { id: library.id, name: library.name };
  const setups = stmt(
    db,
    `SELECT s.id, s.name, l.name AS library FROM calculation_setups s
       JOIN libraries l ON l.id = s.library_id WHERE l.id <> @id
       AND (${methodIsIts('s.method_library', 's.method')}
         OR EXISTS (SELECT 1 FROM setup_products sp WHERE sp.setup_id = s.id AND sp.project = @name))
       ORDER BY l.id, s.name, s.id`,
  ).all(at) as DependentSetup[];
  const defaultMethodOf = stmt(
    db,
    `SELECT l.name FROM libraries l WHERE l.id <> @id
       AND ${methodIsIts('l.default_method_library', 'l.default_method')} ORDER BY l.id`,
  )
    .pluck()
    .all(at) as string[];
  return { setups, defaultMethodOf };
}

/** Uses by the libraries in `except` (names) are left out. */
function dependents(
  db: Database.Database,
  target: Target,
  except: ReadonlySet<string> = new Set(),
): Dependents {
  const libraries = stmt(
    db,
    'SELECT id, name, kind FROM libraries ORDER BY id',
  ).all() as LibraryRow[];
  const setups = setupLines(db);
  const { keys, lists } = linkListsWith(db, target, libraries, setups);
  const { item } = target;

  const found = new Map<number, Record<OwnerKind, Set<number>>>();
  if (lists.length > 0) {
    const byId = new Map(
      libraries.map((l) => [l.id, { l, lists: lists.filter((x) => x.names.has(l.name)) }]),
    );
    for (const u of usesOfNames(db, keys)) {
      const from = byId.get(u.library);
      if (!from || from.lists.length === 0 || except.has(from.l.name)) continue;
      // Uses inside what is deleted go with it.
      if (item ? u.kind === item.kind && u.owner === item.id : u.library === target.library.id) {
        continue;
      }
      const users = found.get(u.library) ?? { process: new Set(), stage: new Set() };
      if (users[u.kind].has(u.owner)) continue;
      const provider = u.provider ?? undefined;
      if (!from.lists.some((x) => x.links(u.name, from.l.name, provider))) continue;
      users[u.kind].add(u.owner);
      found.set(u.library, users);
    }
  }

  const nameOf = {
    process: stmt(db, 'SELECT name FROM processes WHERE id = ?').pluck(),
    stage: stmt(db, 'SELECT name FROM stage_products WHERE stage_id = ? AND idx = 0').pluck(),
  };
  const perLibrary: DependentsPerLibrary[] = [];
  const users: DependentUser[] = [];
  for (const l of libraries) {
    const at = found.get(l.id);
    if (!at) continue;
    perLibrary.push({ library: l.name, processes: at.process.size, stages: at.stage.size });
    for (const kind of ['process', 'stage'] as const) {
      for (const id of [...at[kind]].sort((a, b) => a - b)) {
        if (users.length === MAX_DEPENDENT_USERS) break;
        const name = (nameOf[kind].get(id) as string | undefined)?.trim() || 'Unnamed';
        users.push({ kind, id, name, library: l.name });
      }
    }
  }
  return {
    libraries: perLibrary,
    users,
    mutual: [],
    ...(item
      ? { setups: setupsOfItem(setups, keys, lists), defaultMethodOf: [] }
      : setupsOfLibrary(db, target.library)),
  };
}

/** What uses a process or product stage, apart from itself. */
export function itemDependents(db: Database.Database, kind: OwnerKind, id: number): Dependents {
  const table = kind === 'process' ? 'processes' : 'product_stages';
  const library = stmt(
    db,
    `SELECT l.id, l.name, l.kind FROM ${table} x JOIN libraries l ON l.id = x.library_id
       WHERE x.id = ?`,
  ).get(id) as LibraryRow | undefined;
  if (!library)
    throw new Error(`No ${kind === 'process' ? 'process' : 'product stage'} with id ${id}`);
  const shared = sharedNames(db, library.id, { kind, id });
  return {
    ...dependents(db, { library, item: { kind, id } }),
    ...(shared.length > 0 && { shared }),
  };
}

/**
 * What the other libraries use of a library. Read-only libraries that use each other would keep
 * each other for good, because nothing in them can be changed, so such uses are `mutual`.
 */
export function libraryDependents(db: Database.Database, id: number): Dependents {
  const library = libraryRowById(db, id);
  if (!library) throw new Error(`Library ${id} does not exist`);
  const found = dependents(db, { library });
  if (library.kind === 'project') return found;

  const libraries = stmt(db, 'SELECT id, name, kind FROM libraries').all() as LibraryRow[];
  const readOnly = new Map(libraries.filter((l) => l.kind !== 'project').map((l) => [l.name, l]));
  /** The read-only libraries that use this one, themselves or through each other. */
  const usersOf = (first: LibraryRow): Set<string> => {
    const seen = new Set<string>();
    const queue = [first];
    for (let l = queue.pop(); l !== undefined && !seen.has(library.name); l = queue.pop()) {
      for (const user of dependents(db, { library: l }).libraries) {
        const row = readOnly.get(user.library);
        if (!row || seen.has(row.name)) continue;
        seen.add(row.name);
        queue.push(row);
      }
    }
    return seen;
  };
  const mutual = found.libraries.filter((l) => {
    const row = readOnly.get(l.library);
    return row !== undefined && usersOf(row).has(library.name);
  });
  if (mutual.length === 0) return found;
  const rest = dependents(db, { library }, new Set(mutual.map((l) => l.library)));
  return { ...rest, mutual };
}

/** Refuses a delete that processes or product stages elsewhere link to, naming the first ones. */
export function refuseIfUsed(name: string, { libraries, users }: Dependents): void {
  const total = libraries.reduce((n, l) => n + l.processes + l.stages, 0);
  if (total === 0) return;
  const shown = users.slice(0, 3).map((u) => `"${u.name}"`);
  const rest = total - shown.length;
  const list =
    rest > 0
      ? `${shown.join(', ')} and ${rest.toLocaleString('en-US')} more`
      : [shown.slice(0, -1).join(', '), shown.at(-1)].filter(Boolean).join(' and ');
  throw new Error(`"${name}" can't be deleted: used by ${list}`);
}
