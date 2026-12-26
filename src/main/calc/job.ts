/**
 * One calculation and the queries on its result. Runs inside a worker thread (`calc-worker.ts`),
 * but is plain code so tests can drive it directly. Electron-free.
 */
import Database from 'better-sqlite3';
import {
  buildNetwork,
  calculateSetup,
  defaultIndicator,
  EngineError,
  expandTree,
  checksTable,
  untypedMaterialsTable,
  inventoryTable,
  processContributionTable,
  resolveIndicator,
  resultTables,
  substanceContributionTable,
  usedParameters,
  type SetupResult,
  type ProcessNetwork,
  type ResultTables,
} from '../../core/engine';
import type { ResultTable } from '../../core/model';
import type {
  CalcRequest,
  CalcStage,
  CalcSummary,
  DiagnosticDto,
  ExportRequest,
  ExportResult,
  IndicatorChoiceDto,
  InventoryIndicatorDto,
  CalcProgress,
  MappingMode,
  UsedParameterDto,
  ResultTableName,
} from '../../shared/dto';
import { MAX_NETWORK_NODES } from '../../shared/dto';
import {
  defaultLibraries,
  resolveMethod,
  loadMappedModel,
  loadModel,
  needsMapping,
} from '../services/model-loader';
import { loadMethod } from '../services/repositories';
import { writeResultsCsv, writeResultsXlsx, type NamedTable } from '../services/results-export';
import { diagnosticsDto, indicatorStepsOf, networkDto, treeDto } from './convert';
import { withLibraryHints } from './library-hints';
import type { QueryResult, ScanInit, WorkerInit, WorkerQuery } from './protocol';

export const STAGE_FRACTION: Readonly<Record<CalcStage, number>> = {
  queued: 0,
  loading: 0.05,
  mapping: 0.3,
  building: 0.4,
  solving: 0.6,
  impacts: 0.85,
  done: 1,
};

export const TABLE_TITLES: Readonly<Record<ResultTableName, string>> = {
  inventory: 'Inventory',
  characterization: 'Characterization',
  damage: 'Damage assessment',
  normalization: 'Normalization',
  weighting: 'Weighting',
  contribution: 'Process contribution',
  checks: 'Checks',
  wasteTypes: 'Materials without waste type',
};

/** Limits on what one query returns (a tree repeats shared suppliers on every path). */
export const MAX_TREE_NODES = 5000;
export const MAX_TREE_DEPTH = 30;
/** Networks kept per calculation, so going back to an indicator or between Tree and Network is quick. */
const MAX_NETWORKS = 4;

/** `value` within [min, max]; `fallback` when absent or not a finite number. */
function clamp(value: number | undefined, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

/** A failed calculation, with the engine's diagnostics when it gave any. */
export class CalcFailure extends Error {
  constructor(
    message: string,
    readonly diagnostics: DiagnosticDto[],
  ) {
    super(message);
  }
}

/** Everything a calculation reads from the database: libraries, method, mapping and model. */
function loadInput(db: Database.Database, request: CalcRequest, onStage: (s: CalcStage) => void) {
  const { setup } = request;
  const libraries = request.libraries ?? defaultLibraries(db, setup);
  // The setup's own library first; the request's is an override for callers without one.
  const resolved =
    setup.method &&
    resolveMethod(db, setup.method.method, setup.method.library ?? request.methodLibrary);
  if (resolved && 'error' in resolved) {
    const { error: code, message } = resolved;
    throw new CalcFailure(message, [{ severity: 'error', code, message }]);
  }
  const methodId = resolved?.id;
  const method = methodId !== undefined ? loadMethod(db, methodId) : undefined;
  const wanted: MappingMode = request.mapping ?? 'accepted';
  const mapping: MappingMode =
    wanted !== 'off' && method && needsMapping(db, libraries, methodId) ? wanted : 'off';
  const load = () => {
    if (mapping === 'off' || !method) return loadModel(db, libraries);
    onStage('mapping');
    return loadMappedModel(db, libraries, method, { includeProposed: mapping === 'proposed' })
      .model;
  };
  try {
    return { libraries, methodLibrary: resolved?.library, method, mapping, model: load() };
  } catch (e) {
    throw new CalcFailure((e as Error).message, []);
  }
}

/** Opens the database for reading; `CalcFailure` when it can't. */
function openDatabase(dbPath: string): Database.Database {
  try {
    return new Database(dbPath, { readonly: true, fileMustExist: true });
  } catch (e) {
    throw new CalcFailure(`Cannot open the database: ${(e as Error).message}`, []);
  }
}

/** The input parameters the setup's products use, with the libraries a calculation would load. */
export function scanParameters({ dbPath, request }: ScanInit): UsedParameterDto[] {
  const { setup } = request;
  const db = openDatabase(dbPath);
  try {
    const model = db.transaction(() =>
      loadModel(db, request.libraries ?? defaultLibraries(db, setup)),
    )();
    return usedParameters(model, setup);
  } finally {
    db.close();
  }
}

type OnStage = (stage: CalcStage, fraction: number, set?: CalcProgress['set']) => void;

export class CalcJob {
  /** By column and indicator, the one used last at the end. */
  private readonly networks = new Map<string, ProcessNetwork>();
  private tables?: ResultTables;
  private perCategoryTables?: ResultTables;

  private constructor(
    readonly result: SetupResult,
    readonly summary: CalcSummary,
  ) {}

  /** Loads the model from `dbPath` (read-only), calculates, and summarises. Throws `CalcFailure`. */
  static run(init: WorkerInit, onProgress: OnStage = () => {}): CalcJob {
    const t0 = performance.now();
    const { request } = init;
    const setup = request.setup;
    const onStage = (stage: CalcStage) => onProgress(stage, STAGE_FRACTION[stage]);
    onStage('loading');
    const db = openDatabase(init.dbPath);
    try {
      // One read transaction, so a save or an import that lands meanwhile counts fully or not at
      // all
      //. It ends before the solving, and in WAL mode it blocks nobody.
      const input = db.transaction(() => loadInput(db, request, onStage))();
      const { libraries, methodLibrary, method, mapping, model } = input;
      let result: SetupResult;
      try {
        result = calculateSetup(model, setup, method, {
          onProgress: (step, run, runs) => {
            if (runs === 1) return onStage(step);
            // Each set takes an equal part of what is left after loading.
            const start = STAGE_FRACTION.building;
            const within = (STAGE_FRACTION[step] - start) / (1 - start);
            onProgress(step, start + ((run + within) / runs) * (1 - start), {
              number: run + 1,
              of: runs,
            });
          },
        });
      } catch (e) {
        if (e instanceof EngineError) {
          const hinted = withLibraryHints(db, e.diagnostics, libraries);
          throw new CalcFailure(e.message, diagnosticsDto(hinted).diagnostics);
        }
        throw new CalcFailure((e as Error).message, []);
      }
      const m = result.method;
      const tables: ResultTableName[] = ['inventory'];
      if (m) {
        tables.push('characterization');
        if (m.damageCategories.length > 0) tables.push('damage');
        if (m.nwCategories.length > 0 && m.method.useNormalization) tables.push('normalization');
        if (m.nwCategories.length > 0 && m.method.useWeighting) tables.push('weighting');
        tables.push('contribution');
        tables.push('checks');
      }
      if (result.untypedMaterials.length > 0) tables.push('wasteTypes');
      const indicatorSteps = indicatorStepsOf(result);
      const hasScore = indicatorSteps.some((s) => s.step === 'Single score');
      const summary: CalcSummary = {
        calcId: init.calcId,
        setupName: setup.name,
        calculation: setup.calculation,
        products: setup.products.map(({ amount, unit, product, project }) => ({
          amount,
          unit,
          product,
          project,
        })),
        excludeInfrastructure: setup.excludeInfrastructure,
        excludeLongTerm: setup.excludeLongTerm,
        ...(setup.parameterSets?.sets.length && { parameterSets: setup.parameterSets }),
        ...(setup.method && { method: setup.method.method }),
        ...(methodLibrary !== undefined && { methodLibrary }),
        ...(setup.method?.nwSet !== undefined && { nwSet: setup.method.nwSet }),
        libraries,
        mapping,
        columns: result.columns.map((c) => c.name),
        tables,
        indicatorSteps,
        ...(hasScore && {
          singleScore: {
            unit: m?.weightingUnit ?? '',
            values: result.columns.map((c) => c.impacts?.singleScore ?? 0),
          },
        }),
        activities: result.system.activities.length,
        flows: result.system.flows.length,
        durationMs: Math.round(performance.now() - t0),
        ...diagnosticsDto(result.diagnostics),
      };
      return new CalcJob(result, summary);
    } finally {
      db.close();
    }
  }

  /** Answers one result query (the value is the matching `QueryResult` entry). */
  query(q: WorkerQuery): QueryResult[WorkerQuery['kind']] {
    switch (q.kind) {
      case 'table':
        return this.table(q.query.table, q.query);
      case 'network': {
        const network = this.network(this.column(q.query.column), q.query.indicator);
        return networkDto(network, {
          cutoff: clamp(q.query.cutoff, 0, 1, 0),
          maxNodes: Math.round(clamp(q.query.maxNodes, 1, MAX_NETWORK_NODES, 60)),
        });
      }
      case 'tree': {
        const network = this.network(this.column(q.query.column), q.query.indicator);
        const tree = expandTree(network, {
          cutoff: clamp(q.query.cutoff, 0, 1, 0),
          maxDepth: Math.round(clamp(q.query.maxDepth, 1, MAX_TREE_DEPTH, 10)),
          maxNodes: MAX_TREE_NODES,
        });
        return treeDto(network, tree, 0);
      }
      case 'export':
        return this.export(q.query);
      default:
        throw new Error('Unknown query');
    }
  }

  table(
    name: ResultTableName,
    opts: {
      indicator?: IndicatorChoiceDto;
      perSubCompartment?: boolean;
      perImpactCategory?: boolean;
      inventoryIndicator?: InventoryIndicatorDto;
    } = {},
  ): ResultTable {
    const r = this.result;
    if (name === 'inventory') {
      if (opts.inventoryIndicator) {
        if (!r.method) throw new Error('This calculation has no method, so no indicator views');
        return substanceContributionTable(r, opts.inventoryIndicator, opts.perSubCompartment);
      }
      return opts.perSubCompartment === undefined
        ? this.allTables(false).inventory
        : inventoryTable(r, opts.perSubCompartment);
    }
    if (name === 'checks') {
      if (!r.method) throw new Error('This calculation has no method, so no checks table');
      return checksTable(r);
    }
    if (name === 'wasteTypes') return untypedMaterialsTable(r);
    if (name === 'contribution') {
      return processContributionTable(r, opts.indicator);
    }
    const t = this.allTables(opts.perImpactCategory ?? false)[name];
    if (!t) throw new Error(`This calculation has no ${TABLE_TITLES[name].toLowerCase()} table`);
    return t;
  }

  private allTables(perImpactCategory: boolean): ResultTables {
    if (perImpactCategory) {
      this.perCategoryTables ??= resultTables(this.result, { perImpactCategory: true });
      return this.perCategoryTables;
    }
    this.tables ??= resultTables(this.result);
    return this.tables;
  }

  private column(column: number | undefined): number {
    const c = column ?? 0;
    if (!Number.isInteger(c) || c < 0 || c >= this.summary.columns.length) {
      throw new Error(`No result column ${String(column)}`);
    }
    return c;
  }

  /** The network of one column for one indicator; the latest `MAX_NETWORKS` are kept. */
  private network(column: number, indicator: IndicatorChoiceDto | undefined): ProcessNetwork {
    const m = this.result.method;
    if (!m) throw new Error('This calculation has no method, so no network or tree');
    const { step, category } = resolveIndicator(m, indicator ?? defaultIndicator(m));
    const key = JSON.stringify([column, step, category]);
    const at = this.result.origin[column]!;
    const n =
      this.networks.get(key) ??
      buildNetwork(this.result.runs[at.run]!.result, at.column, [
        { step, ...(category !== undefined && { category }) },
      ]);
    this.networks.delete(key);
    this.networks.set(key, n);
    if (this.networks.size > MAX_NETWORKS) {
      this.networks.delete(this.networks.keys().next().value!);
    }
    return n;
  }

  /** The table with the library of the method that was used, which the setup may not name. */
  private withLibrary(t: ResultTable): ResultTable {
    const { method } = t.header;
    const library = this.summary.methodLibrary;
    if (!method || library === undefined) return t;
    return { ...t, header: { ...t.header, method: { ...method, library } } };
  }

  private export(q: ExportRequest & { path: string }): ExportResult {
    const opts = {
      ...(q.indicator !== undefined && { indicator: q.indicator }),
      ...(q.perImpactCategory !== undefined && { perImpactCategory: q.perImpactCategory }),
      ...(q.perSubCompartment !== undefined && { perSubCompartment: q.perSubCompartment }),
      ...(q.inventoryIndicator !== undefined && { inventoryIndicator: q.inventoryIndicator }),
    };
    const named: NamedTable[] = q.tables
      .filter((t) => this.summary.tables.includes(t))
      .map((t) => ({ name: TABLE_TITLES[t], table: this.withLibrary(this.table(t, opts)) }));
    if (named.length === 0) throw new Error('Nothing to export');
    if (q.format === 'xlsx') {
      writeResultsXlsx(q.path, named);
      return { path: q.path, files: [q.path] };
    }
    return { path: q.path, files: writeResultsCsv(q.path, named) };
  }
}
