/** Loose JSON access for olca-schema entities (v1.1 to v2 differ in field names and enum spellings). */

export type Json = Record<string, unknown>;

export const isObj = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** A non-empty string field, trimmed; undefined otherwise. */
export function str(o: Json | undefined, key: string): string | undefined {
  const v = o?.[key];
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t === '' ? undefined : t;
}

/** A finite number field (numeric strings are accepted); undefined otherwise. */
export function num(o: Json | undefined, key: string): number | undefined {
  const v = o?.[key];
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

export function obj(o: Json | undefined, key: string): Json | undefined {
  const v = o?.[key];
  return isObj(v) ? v : undefined;
}

/** The object elements of an array field. */
export function objs(o: Json | undefined, key: string): Json[] {
  const v = o?.[key];
  return Array.isArray(v) ? v.filter(isObj) : [];
}

/**
 * A boolean flag that v2 spells `isX` and v1.1 spells `x` (e.g. `isInput` / `input`); the first
 * key present wins.
 */
export function flag(o: Json | undefined, ...keys: readonly string[]): boolean {
  for (const k of keys) {
    const v = o?.[k];
    if (typeof v === 'boolean') return v;
  }
  return false;
}

/**
 * Enum values as one comparable token: v2 writes `LOG_NORMAL_DISTRIBUTION`, `PHYSICAL_ALLOCATION`,
 * `GLOBAL_SCOPE`, `PRODUCT_FLOW`; v1.1 and the docs write `LOG_NORMAL`, `PHYSICAL_ALLOCATION` …
 * Upper-cased, letters only, with the type suffix removed: `LOGNORMAL`, `PHYSICAL`, `GLOBAL`,
 * `PRODUCT`.
 */
export function enumKey(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const k = v.toUpperCase().replace(/[^A-Z]/g, '');
  const stripped = k.replace(/(DISTRIBUTION|ALLOCATION|SCOPE|FLOW)$/, '');
  return stripped === '' ? k : stripped;
}

export function refId(ref: Json | undefined): string | undefined {
  return str(ref, '@id');
}

/** Category paths by category `@id`, built from a v1 `categories/` folder (see `categoryPathOf`). */
export type CategoryIndex = ReadonlyMap<string, string>;

/**
 * The `/`-joined category path of an entity or reference. v2 writes `category` as a string; v1.1
 * as an object (`name` plus `categoryPath` of its parents, or only an `@id` found in `categories`);
 * v1.1 references carry `categoryPath` (parents of the entity's category, itself included).
 */
export function categoryPathOf(o: Json | undefined, categories?: CategoryIndex): string {
  if (!o) return '';
  const c = o['category'];
  if (typeof c === 'string') return c.trim();
  if (isObj(c)) {
    const path = Array.isArray(c['categoryPath']) ? c['categoryPath'].map(String) : [];
    const name = str(c, 'name');
    if (name !== undefined) return [...path, name].join('/');
    const id = str(c, '@id');
    return (id !== undefined && categories?.get(id)) || path.join('/');
  }
  const p = o['categoryPath'];
  if (Array.isArray(p)) return p.map(String).join('/');
  return '';
}
