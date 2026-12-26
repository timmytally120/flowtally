import { basename, extname } from 'node:path';
import type Database from 'better-sqlite3';
import type { ImportContext, Importer } from '../../core/io/importer';
import type { ImportRecord } from '../../core/io/records';
import { detectImporter, importerFor } from '../../core/io/registry';
import {
  alignUnit,
  describeParameter,
  MAX_DIAGNOSTICS_PER_CODE,
  sameUnitDefinition,
  type ElementaryFlow,
  type ImportFormat,
  type ImportSummary,
  type Library,
  type Parameter,
  type Substance,
} from '../../core/model';
import { ReplacementTally } from './import-replacements';
import {
  deleteMatchingProcesses,
  deleteMatchingStages,
  importDatabaseParameters,
  loadUnitTable,
  saveCalculationSetup,
  saveFlows,
  saveImport,
  saveMethod,
  saveParameters,
  saveProcess,
  saveProductStage,
  saveQuantities,
  saveSubstances,
  saveUnits,
  saveWasteTypes,
  upsertLibrary,
} from './repositories';

export interface PersistOptions {
  /**
   * Library for processes, stages, setups, parameters and methods. Default: one named after the
   * file.
   */
  readonly library?: Library;
  /**
   * Names of database parameters that take the file's definition when the database has another one,
   * or `'all'`. The others keep theirs, and the summary says so. Default: none.
   */
  readonly replaceDatabaseParameters?: readonly string[] | 'all';
  /** Skip detection and use this importer (`npm run import -- --format`). */
  readonly format?: ImportFormat;
  /** Cancels an import between records; nothing is stored. */
  readonly signal?: AbortSignal;
  readonly onProgress?: (done: number, total?: number) => void;
}

export interface PersistOutcome {
  readonly summary: ImportSummary;
  readonly importId: number;
  /** The library the import stored into, when it stored anything library-bound. */
  readonly library?: string;
}

const SUBSTANCE_BATCH = 5000;

/**
 * Record types stored by replacing a match in the library (`repositories/replace-match.ts`).
 * Parameters do too, but only a project's: `saveProjectParameters` counts those.
 */
const REPLACING = new Set<ImportRecord['type']>([
  'process',
  'productStage',
  'calculationSetup',
  'method',
]);

/** The summary with what the import replaced, when it replaced anything. */
function withReplaced(summary: ImportSummary, tally: ReplacementTally): ImportSummary {
  const replaced = tally.replaced;
  return Object.keys(replaced).length > 0 ? { ...summary, replaced } : summary;
}

/**
 * Stores a file's database parameters (all of them, collected while reading) and adds the outcome
 * to the summary: replaced ones count as replaced, and each one that was not stored gets a warning
 * and leaves the count of stored parameters.
 */
function storeDatabaseParameters(
  db: Database.Database,
  summary: ImportSummary,
  params: readonly Parameter[],
  replace: PersistOptions['replaceDatabaseParameters'],
): ImportSummary {
  const { replaced, kept } = importDatabaseParameters(db, params, replace);
  const { parameters: read = 0, ...otherCounts } = summary.counts;
  const stored = Math.max(0, read - kept.length);
  return {
    ...summary,
    counts: { ...otherCounts, ...(stored > 0 && { parameters: stored }) },
    ...(replaced > 0 && {
      replaced: {
        ...summary.replaced,
        parameters: (summary.replaced?.parameters ?? 0) + replaced,
      },
    }),
    ...(kept.length > 0 && {
      diagnosticCounts: { ...summary.diagnosticCounts, 'database-parameter-kept': kept.length },
      diagnostics: [
        ...summary.diagnostics,
        ...kept.slice(0, MAX_DIAGNOSTICS_PER_CODE).map(({ current, imported }) => ({
          severity: 'warning' as const,
          code: 'database-parameter-kept' as const,
          message: `Database parameter "${current.name}" stays ${describeParameter(current)}; the file's ${describeParameter(imported)} was skipped`,
          item: current.name,
        })),
      ],
    }),
  };
}
const FLOW_BATCH = 5000;

/** Databases with an import in progress: an import holds one transaction across awaits. */
const busy = new WeakSet<Database.Database>();

/**
 * Imports one file of any registered format into the database inside one transaction, then
 * records the import and its diagnostics. The format is detected unless `opts.format` names it.
 *
 * JSON-LD and ILCD packages bring their own unit groups; EcoSpold files and the templates need
 * units in the database first. Only one import may run per database at a time (the transaction
 * spans awaits on the shared connection).
 */
export async function importIntoDatabase(
  db: Database.Database,
  path: string,
  opts: PersistOptions = {},
): Promise<PersistOutcome> {
  if (busy.has(db)) throw new Error('Another import is in progress');
  busy.add(db);
  try {
    const importer = opts.format
      ? importerFor(opts.format)
      : (await detectImporter(path))?.importer;
    if (!importer) throw new Error(`Unrecognised file format: ${path}`);
    return await importFile(db, importer, path, opts);
  } finally {
    busy.delete(db);
  }
}

/** Formats besides the templates whose files name units without defining them. */
const UNITLESS_FORMATS: ReadonlySet<string> = new Set(['ecospold1', 'ecospold2']);

/** Where an import of `path` goes by default, and what stops it (the wizard's preview). */
export interface DestinationPlan {
  readonly library: Library;
  readonly blockers: string[];
}

/**
 * The default destination of a file, as `importIntoDatabase` would choose it without a library:
 * packages go to a library named after the file (or `catalogName`), templates to a project.
 * Templates and EcoSpold need units first.
 */
export function planDestination(
  db: Database.Database,
  path: string,
  importer: Importer,
  catalogName?: string,
): DestinationPlan {
  const isTemplate = importer.format === 'process-template' || importer.format === 'cf-template';
  // Templates and EcoSpold bring no unit definitions: on a database without units nothing they
  // hold could be calculated. JSON-LD and ILCD bring their own unit groups.
  const bringsNoUnits = isTemplate || UNITLESS_FORMATS.has(importer.format);
  return {
    library: {
      name: catalogName ?? basename(path, extname(path)),
      kind: isTemplate ? 'project' : 'library',
    },
    blockers:
      bringsNoUnits && loadUnitTable(db).size === 0
        ? [
            'Import an openLCA JSON-LD or ILCD package with unit groups first: this file names units without defining them.',
          ]
        : [],
  };
}

/**
 * An open-format package (JSON-LD, ILCD, EcoSpold) or a Flowtally template. Units the database
 * already knows keep their definition (the importer reports conflicts against `ctx.units`);
 * flows are stored by UUID; processes replace those with the same identifier in the library;
 * methods replace by name.
 */
async function importFile(
  db: Database.Database,
  importer: Importer,
  path: string,
  opts: PersistOptions,
): Promise<PersistOutcome> {
  const isTemplate = importer.format === 'process-template' || importer.format === 'cf-template';
  const library: Library = opts.library ?? {
    name: basename(path, extname(path)),
    kind: isTemplate ? 'project' : 'library',
  };
  let libraryId: number | undefined;
  const lib = () => (libraryId ??= upsertLibrary(db, library));
  const known = loadUnitTable(db);
  let units = known;
  let unitsChanged = false;
  let flows: ElementaryFlow[] = [];
  let substances: Substance[] = [];
  const flush = () => {
    if (flows.length > 0) saveFlows(db, flows);
    if (substances.length > 0) saveSubstances(db, substances);
    flows = [];
    substances = [];
  };

  const tally = new ReplacementTally(db);
  const databaseParams: Parameter[] = [];
  const saveProjectParameters = (parameters: readonly Parameter[]) => {
    if (parameters.length === 0) return;
    tally.before(lib(), { type: 'parameters', parameters });
    saveParameters(db, lib(), parameters);
  };
  const onRecord = (r: ImportRecord) => {
    if (REPLACING.has(r.type)) tally.before(lib(), r);
    switch (r.type) {
      case 'unit': {
        const existing = units.get(r.unit.name);
        if (!existing) {
          // Store it against the table's reference unit when that is the same unit by another name.
          saveUnits(db, [alignUnit(r.unit, units)]);
          unitsChanged = true;
        } else if (!sameUnitDefinition(existing, r.unit, units)) {
          // Already reported by the importer; the stored definition wins.
        }
        break;
      }
      case 'quantity':
        saveQuantities(db, [r.quantity]);
        break;
      case 'flow':
        flows.push(r.flow);
        if (flows.length >= FLOW_BATCH) flush();
        break;
      case 'substance':
        substances.push(r.substance);
        if (substances.length >= SUBSTANCE_BATCH) flush();
        break;
      case 'wasteType':
        saveWasteTypes(db, [r.wasteType]);
        break;
      case 'process':
        flush();
        deleteMatchingProcesses(db, lib(), r.process);
        saveProcess(db, lib(), r.process);
        break;
      case 'productStage':
        deleteMatchingStages(db, lib(), r.stage);
        saveProductStage(db, lib(), r.stage);
        break;
      case 'method':
        flush();
        if (unitsChanged) {
          units = loadUnitTable(db);
          unitsChanged = false;
        }
        saveMethod(db, lib(), r.method, units);
        break;
      case 'calculationSetup':
        saveCalculationSetup(db, lib(), r.setup);
        break;
      case 'parameters':
        databaseParams.push(...r.parameters.filter((p) => p.scope === 'database'));
        saveProjectParameters(r.parameters.filter((p) => p.scope !== 'database'));
        break;
    }
  };

  const ctx: ImportContext = {
    onRecord,
    units: known,
    ...(opts.signal && { signal: opts.signal }),
    ...(opts.onProgress && { onProgress: opts.onProgress }),
  };
  db.exec('BEGIN');
  try {
    const read = withReplaced(await importer.import(path, ctx), tally);
    flush();
    const summary = storeDatabaseParameters(
      db,
      read,
      databaseParams,
      opts.replaceDatabaseParameters,
    );
    const importId = saveImport(db, path, summary, libraryId);
    db.exec('COMMIT');
    return { summary, importId, ...(libraryId !== undefined && { library: library.name }) };
  } catch (err) {
    if (db.inTransaction) db.exec('ROLLBACK');
    throw err;
  }
}
