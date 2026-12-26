/**
 * The open-database catalog: which public datasets flowtally knows about, where they come
 * from, under which licence, and how far a download has got. Pure types and a validator,
 * shared by main, preload and the renderer.
 */

/** How a dataset can be obtained. `manual` means no stable direct file URL (landing page only). */
export type CatalogAccess = 'direct' | 'login' | 'convert-in-openLCA' | 'manual';

export type CatalogFormat = 'olca-jsonld' | 'ilcd' | 'ecospold2' | 'fedefl-csv' | 'other';

export interface CatalogFile {
  readonly name: string;
  readonly url?: string;
  /** Size in bytes, as published. */
  readonly size?: number;
  readonly sha256?: string;
}

export interface CatalogLicence {
  readonly name: string;
  readonly url: string;
  /** One or two sentences in plain language. */
  readonly summary: string;
  readonly requiresAcceptance: boolean;
  readonly notes?: string;
}

export interface CatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly publisher: string;
  readonly version: string;
  readonly format: CatalogFormat;
  readonly access: CatalogAccess;
  readonly landingUrl: string;
  readonly files: readonly CatalogFile[];
  readonly licence: CatalogLicence;
  readonly notes?: string;
}

export interface Catalog {
  /** ISO date the URLs and licences were last rechecked. */
  readonly checkedOn: string;
  readonly entries: readonly CatalogEntry[];
}

export type DownloadStatus =
  'pending' | 'downloading' | 'paused' | 'complete' | 'failed' | 'cancelled';

/** The state of one file of one catalog entry. */
export interface DownloadFileState {
  readonly file: string;
  readonly status: DownloadStatus;
  readonly bytes: number;
  readonly totalBytes?: number;
  readonly path?: string;
  readonly sha256?: string;
  readonly error?: string;
}

/** A catalog entry together with its download state (`status` is `none` before any attempt). */
export interface CatalogItem {
  readonly entry: CatalogEntry;
  readonly status: DownloadStatus | 'none';
  readonly files: readonly DownloadFileState[];
  readonly licenceAcceptedAt?: string;
}

/** Pushed from main to the renderer on `downloads:progress`. */
export interface DownloadProgress {
  readonly id: string;
  readonly file: string;
  readonly bytes: number;
  readonly total?: number;
  readonly status: DownloadStatus;
  readonly error?: string;
}

const ACCESS: readonly CatalogAccess[] = ['direct', 'login', 'convert-in-openLCA', 'manual'];
const FORMATS: readonly CatalogFormat[] = [
  'olca-jsonld',
  'ilcd',
  'ecospold2',
  'fedefl-csv',
  'other',
];

function fail(path: string, msg: string): never {
  throw new Error(`Invalid catalog at ${path}: ${msg}`);
}

function obj(v: unknown, path: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail(path, 'expected an object');
  return v as Record<string, unknown>;
}

function str(o: Record<string, unknown>, key: string, path: string): string {
  const v = o[key];
  if (typeof v !== 'string' || v === '') fail(`${path}.${key}`, 'expected a non-empty string');
  return v;
}

function optStr(o: Record<string, unknown>, key: string, path: string): string | undefined {
  return o[key] === undefined ? undefined : str(o, key, path);
}

function httpsUrl(o: Record<string, unknown>, key: string, path: string): string {
  const v = str(o, key, path);
  if (!/^https:\/\/[^\s/]+/.test(v)) fail(`${path}.${key}`, `expected an https URL, got "${v}"`);
  return v;
}

function oneOf<T extends string>(
  o: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  path: string,
): T {
  const v = str(o, key, path);
  if (!(allowed as readonly string[]).includes(v)) {
    fail(`${path}.${key}`, `"${v}" is not one of ${allowed.join(', ')}`);
  }
  return v as T;
}

/** A file URL: https, or (test catalogs only) plain http on the loopback interface. */
function fileUrl(o: Record<string, unknown>, path: string, opts: ParseCatalogOptions): string {
  const v = str(o, 'url', path);
  if (opts.allowLoopbackHttp && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(v)) return v;
  return httpsUrl(o, 'url', path);
}

function parseFile(raw: unknown, path: string, opts: ParseCatalogOptions): CatalogFile {
  const o = obj(raw, path);
  const name = str(o, 'name', path);
  if (/[\\/]/.test(name) || name === '.' || name === '..') {
    fail(`${path}.name`, 'file names must not contain path separators');
  }
  const size = o.size;
  if (size !== undefined && (typeof size !== 'number' || !Number.isInteger(size) || size < 0)) {
    fail(`${path}.size`, 'expected a non-negative integer');
  }
  const sha256 = optStr(o, 'sha256', path);
  if (sha256 !== undefined && !/^[0-9a-f]{64}$/.test(sha256)) {
    fail(`${path}.sha256`, 'expected 64 lower-case hex digits');
  }
  return {
    name,
    ...(o.url !== undefined && { url: fileUrl(o, path, opts) }),
    ...(size !== undefined && { size }),
    ...(sha256 !== undefined && { sha256 }),
  };
}

function parseLicence(raw: unknown, path: string): CatalogLicence {
  const o = obj(raw, path);
  if (typeof o.requiresAcceptance !== 'boolean')
    fail(`${path}.requiresAcceptance`, 'expected a boolean');
  const notes = optStr(o, 'notes', path);
  return {
    name: str(o, 'name', path),
    url: httpsUrl(o, 'url', path),
    summary: str(o, 'summary', path),
    requiresAcceptance: o.requiresAcceptance,
    ...(notes !== undefined && { notes }),
  };
}

function parseEntry(raw: unknown, path: string, opts: ParseCatalogOptions): CatalogEntry {
  const o = obj(raw, path);
  if (!Array.isArray(o.files)) fail(`${path}.files`, 'expected an array');
  const files = o.files.map((f, i) => parseFile(f, `${path}.files[${i}]`, opts));
  const names = new Set(files.map((f) => f.name));
  if (names.size !== files.length) fail(`${path}.files`, 'duplicate file names');
  const access = oneOf(o, 'access', ACCESS, path);
  if (access === 'direct' && (files.length === 0 || files.some((f) => !f.url))) {
    fail(path, 'a "direct" entry needs at least one file and a URL on every file');
  }
  const notes = optStr(o, 'notes', path);
  return {
    id: str(o, 'id', path),
    name: str(o, 'name', path),
    publisher: str(o, 'publisher', path),
    version: str(o, 'version', path),
    format: oneOf(o, 'format', FORMATS, path),
    access,
    landingUrl: httpsUrl(o, 'landingUrl', path),
    files,
    licence: parseLicence(o.licence, `${path}.licence`),
    ...(notes !== undefined && { notes }),
  };
}

export interface ParseCatalogOptions {
  /** Accept `http://127.0.0.1` / `http://localhost` file URLs (test catalogs in unpackaged runs). */
  readonly allowLoopbackHttp?: boolean;
}

/** Validates parsed JSON as a `Catalog`; throws an Error that names the offending field. */
export function parseCatalog(json: unknown, opts: ParseCatalogOptions = {}): Catalog {
  const o = obj(json, '$');
  const checkedOn = str(o, 'checkedOn', '$');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkedOn)) fail('$.checkedOn', 'expected YYYY-MM-DD');
  if (!Array.isArray(o.entries)) fail('$.entries', 'expected an array');
  const entries = o.entries.map((e, i) => parseEntry(e, `$.entries[${i}]`, opts));
  const ids = new Set<string>();
  for (const e of entries) {
    if (!/^[a-z0-9][a-z0-9.-]*$/.test(e.id)) fail('$.entries', `bad id "${e.id}"`);
    if (ids.has(e.id)) fail('$.entries', `duplicate id "${e.id}"`);
    ids.add(e.id);
  }
  return { checkedOn, entries };
}
