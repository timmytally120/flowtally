import type Database from 'better-sqlite3';
import type { DownloadStatus } from '../../../shared/catalog';
import { stmt } from './util';

/** One row of the `downloads` table: a file of a catalog entry. */
export interface DownloadRow {
  readonly catalogId: string;
  readonly file: string;
  readonly url: string;
  readonly path?: string;
  readonly bytes: number;
  readonly totalBytes?: number;
  readonly sha256?: string;
  readonly etag?: string;
  readonly status: DownloadStatus;
  readonly error?: string;
  readonly licenceUrl?: string;
  readonly licenceAcceptedAt?: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
}

interface RawRow {
  catalog_id: string;
  file: string;
  url: string;
  path: string | null;
  bytes: number;
  total_bytes: number | null;
  sha256: string | null;
  etag: string | null;
  status: DownloadStatus;
  error: string | null;
  licence_url: string | null;
  licence_accepted_at: string | null;
  started_at: string | null;
  completed_at: string | null;
}

const opt = <K extends string, V>(key: K, v: V | null) =>
  (v === null ? {} : { [key]: v }) as { [P in K]?: V };

function fromRaw(r: RawRow): DownloadRow {
  return {
    catalogId: r.catalog_id,
    file: r.file,
    url: r.url,
    bytes: r.bytes,
    status: r.status,
    ...opt('path', r.path),
    ...opt('totalBytes', r.total_bytes),
    ...opt('sha256', r.sha256),
    ...opt('etag', r.etag),
    ...opt('error', r.error),
    ...opt('licenceUrl', r.licence_url),
    ...opt('licenceAcceptedAt', r.licence_accepted_at),
    ...opt('startedAt', r.started_at),
    ...opt('completedAt', r.completed_at),
  };
}

export function getDownload(
  db: Database.Database,
  catalogId: string,
  file: string,
): DownloadRow | undefined {
  const r = stmt(db, 'SELECT * FROM downloads WHERE catalog_id = ? AND file = ?').get(
    catalogId,
    file,
  ) as RawRow | undefined;
  return r && fromRaw(r);
}

/** Rows of one catalog entry, or of all entries when `catalogId` is omitted. */
export function listDownloads(db: Database.Database, catalogId?: string): DownloadRow[] {
  const rows =
    catalogId === undefined
      ? (stmt(db, 'SELECT * FROM downloads ORDER BY catalog_id, file').all() as RawRow[])
      : (stmt(db, 'SELECT * FROM downloads WHERE catalog_id = ? ORDER BY file').all(
          catalogId,
        ) as RawRow[]);
  return rows.map(fromRaw);
}

/**
 * Inserts or updates one row. Fields in `patch` replace the stored ones; a field set to
 * `null` is cleared; omitted fields keep their stored value.
 */
export type DownloadPatch = { catalogId: string; file: string; url: string } & {
  [K in Exclude<keyof DownloadRow, 'catalogId' | 'file' | 'url'>]?: DownloadRow[K] | null;
};

export function upsertDownload(db: Database.Database, patch: DownloadPatch): DownloadRow {
  const old = getDownload(db, patch.catalogId, patch.file);
  const pick = <T>(key: keyof DownloadPatch, fallback: T | undefined): T | null => {
    const v = patch[key] as T | null | undefined;
    if (v === undefined) return fallback ?? null;
    return v;
  };
  stmt(
    db,
    `INSERT INTO downloads (catalog_id, file, url, path, bytes, total_bytes, sha256, etag, status,
       error, licence_url, licence_accepted_at, started_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (catalog_id, file) DO UPDATE SET
       url = excluded.url, path = excluded.path, bytes = excluded.bytes,
       total_bytes = excluded.total_bytes, sha256 = excluded.sha256, etag = excluded.etag,
       status = excluded.status, error = excluded.error, licence_url = excluded.licence_url,
       licence_accepted_at = excluded.licence_accepted_at, started_at = excluded.started_at,
       completed_at = excluded.completed_at`,
  ).run(
    patch.catalogId,
    patch.file,
    patch.url,
    pick('path', old?.path),
    pick<number>('bytes', old?.bytes) ?? 0,
    pick('totalBytes', old?.totalBytes),
    pick('sha256', old?.sha256),
    pick('etag', old?.etag),
    pick<DownloadStatus>('status', old?.status) ?? 'pending',
    pick('error', old?.error),
    pick('licenceUrl', old?.licenceUrl),
    pick('licenceAcceptedAt', old?.licenceAcceptedAt),
    pick('startedAt', old?.startedAt),
    pick('completedAt', old?.completedAt),
  );
  return getDownload(db, patch.catalogId, patch.file)!;
}
