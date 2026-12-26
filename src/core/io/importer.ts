import type { ImportFormat, ImportSummary, UnitTable } from '../model';
import type { ImportRecord } from './records';

/** What `detect` found. */
export interface Detection {
  readonly format: ImportFormat;
  /**
   * `certain`: a signature only this format has (e.g. `openlca.json`, the EcoSpold02 namespace).
   * `likely`: plausible but shared with other formats (e.g. any workbook).
   */
  readonly confidence: 'certain' | 'likely';
  /** Facts worth showing before import, e.g. `{ schemaVersion: '5' }`. */
  readonly details?: Readonly<Record<string, string>>;
}

export interface ImportContext {
  /** Receives each record as soon as it is complete (see `ImportRecord` for the order). */
  readonly onRecord: (r: ImportRecord) => void | Promise<void>;
  /** Diagnostics kept per code (default `MAX_DIAGNOSTICS_PER_CODE`); all are counted. */
  readonly maxDiagnosticsPerCode?: number;
  /** Units already known to the database, for `unit-conflict` checks. */
  readonly units?: UnitTable;
  /** Stops the import between records; the importer then throws an `AbortError`. */
  readonly signal?: AbortSignal;
  /** Entries (or rows) done so far, and the total when known. */
  readonly onProgress?: (done: number, total?: number) => void;
}

/**
 * One file format: detect → stream parse → map to the model → diagnostics. Importers are pure
 * (no database, no Electron): they read a file and emit records. `import-service.ts` stores them.
 */
export interface Importer {
  readonly format: ImportFormat;
  /** Shown to the user, e.g. `openLCA JSON-LD`. */
  readonly label: string;
  /** Lower-case file extensions the format usually has, with the dot. */
  readonly extensions: readonly string[];
  /** Cheap check (headers, zip directory); never throws for foreign files, returns undefined. */
  detect(path: string): Promise<Detection | undefined>;
  import(path: string, ctx: ImportContext): Promise<ImportSummary>;
}

/** Thrown when `ctx.signal` aborts an import. */
export function abortError(): Error {
  const e = new Error('Import cancelled');
  e.name = 'AbortError';
  return e;
}

/** Throws `abortError()` if the signal has fired. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortError();
}
