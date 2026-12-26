export type Severity = 'error' | 'warning' | 'info';

export type DiagnosticCode =
  /** A row that doesn't fit the section it is in. */
  | 'unexpected-row'
  | 'bad-number'
  | 'missing-unit'
  /** A unit missing from the Units table (reported when a table is available). */
  | 'unknown-unit'
  | 'truncated'
  | 'bad-header'
  /** Open formats: a reference to a data set that is missing from the package. */
  | 'unresolved-ref'
  /** Open formats: a feature flowtally does not model (causal allocation, impact parameters, …). */
  | 'unsupported-feature'
  /** A unit whose name is already known with a different factor or quantity. */
  | 'unit-conflict'
  /** Records of one file share a name they are stored by; the later ones get a number. */
  | 'duplicate-name'
  /** An amount formula the expression parser can't read; the numeric amount is used. */
  | 'formula-unparsed'
  /** A package schema version the importer doesn't know; it reads on a best-effort basis. */
  | 'schema-version'
  /** A package entry that can't be read (bad JSON or XML). */
  | 'missing-entry'
  /** An elementary-flow context the crosswalk doesn't recognise (`mapping/contexts.ts`). */
  | 'unknown-context'
  /** A value the format allows but the model can't hold (e.g. an unknown distribution). */
  | 'bad-value'
  /** A database parameter the database defines differently; the import kept the stored one. */
  | 'database-parameter-kept';

export interface Diagnostic {
  readonly severity: Severity;
  readonly code: DiagnosticCode;
  readonly message: string;
  /** 1-based row (Excel) or line (text/CSV). */
  readonly row?: number;
  /** The block the problem belongs to, e.g. a process or method name. */
  readonly item?: string;
}

/** Every format the importer registry knows (`io/registry.ts`). */
export const IMPORT_FORMATS = [
  'olca-jsonld',
  'ilcd',
  'ecospold2',
  'ecospold1',
  'process-template',
  'cf-template',
] as const;
export type ImportFormat = (typeof IMPORT_FORMATS)[number];

/** The physical source an import read: a workbook, a zip package or a single XML file. */
export type SourceKind = 'excel' | 'zip' | 'xml';

/** Record counts by type, e.g. `{ process: 4, unit: 106 }`. */
export type RecordCounts = Partial<Record<string, number>>;

export interface ImportSummary {
  readonly format: ImportFormat;
  readonly frontEnd: SourceKind;
  /** What the file holds, e.g. `processes` or `methods`. */
  readonly kind: string;
  /** The package name, the default library name. */
  readonly project?: string;
  /** Open formats: package facts such as `schemaVersion` or `ilcdVersion`. */
  readonly details?: Readonly<Record<string, string>>;
  readonly counts: RecordCounts;
  /**
   * Set by the import service when storing: records of each kind (`process`, `productStage`,
   * `calculationSetup`, `method`, `parameters`) that replaced ones already in the library.
   */
  readonly replaced?: RecordCounts;
  /** Excel only: the sheet reached row 1,048,576. */
  readonly truncated: boolean;
  /** The block dropped because the file ended inside it. */
  readonly incompleteItem?: string;
  readonly lastRow: number;
  /** Totals per code, including diagnostics beyond the kept list. */
  readonly diagnosticCounts: Partial<Record<DiagnosticCode, number>>;
  /** At most `MAX_DIAGNOSTICS_PER_CODE` entries per code, in file order. */
  readonly diagnostics: readonly Diagnostic[];
}

export const MAX_DIAGNOSTICS_PER_CODE = 200;

/** Collects diagnostics, keeping counts for all and details for the first N per code. */
export interface DiagnosticSink {
  report(d: Diagnostic): void;
  readonly counts: Partial<Record<DiagnosticCode, number>>;
  readonly kept: readonly Diagnostic[];
}

export function createDiagnosticSink(maxPerCode = MAX_DIAGNOSTICS_PER_CODE): DiagnosticSink {
  const counts: Partial<Record<DiagnosticCode, number>> = {};
  const kept: Diagnostic[] = [];
  return {
    counts,
    kept,
    report(d) {
      const n = (counts[d.code] ?? 0) + 1;
      counts[d.code] = n;
      if (n <= maxPerCode) kept.push(d);
    },
  };
}
