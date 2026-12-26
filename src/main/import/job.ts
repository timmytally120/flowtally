/**
 * The import wizard's work, run inside a worker thread (`import-worker.ts`) on its own SQLite
 * connection, but plain code so tests can drive it directly. Electron-free.
 *
 * A session reads the file once without storing anything (the preview, with the distinct
 * elementary flows collected for the mapping review), answers review queries, and finally commits:
 * the user's mapping decisions are saved as rules, then the file is imported in one transaction by
 * `importIntoDatabase`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_NAME } from '../../shared/app-info';
import Database from 'better-sqlite3';
import { throwIfAborted, type Importer } from '../../core/io/importer';
import type { ImportRecord } from '../../core/io/records';
import { detectImporter } from '../../core/io/registry';
import type {
  AiCoverage,
  AiProposalCheck,
  AiProposalInput,
  AiSourceFlow,
} from '../../core/ai/types';
import {
  attachAiProposals,
  buildReview,
  checkAiProposals,
  coverageKey,
  coverageReport,
  createMappingSession,
  createMatcher,
  createRuleIndex,
  decisionsToRules,
  ExchangeCollector,
  methodTargets,
  reviewCounts,
  reviewFlow,
  searchTargets,
  type AiAttached,
  type ReviewEntry,
} from '../../core/mapping';
import type { FlowDescriptor, MappingRule } from '../../core/mapping';
import {
  alignUnit,
  type ElementaryFlow,
  type Library,
  type Unit,
  type UnitTable,
} from '../../core/model';
import type {
  AiMappingProposal,
  DatabaseParameterConflict,
  ImportCommitRequest,
  ImportPreview,
  ImportReplacements,
  ImportResult,
  MappingReview,
  ReviewFlow,
  SeedRulesResult,
} from '../../shared/dto';
import {
  importIntoDatabase,
  planDestination,
  type DestinationPlan,
} from '../services/import-service';
import { ReplacementKeys } from '../services/import-replacements';
import { seedFedeflFiles } from '../services/mapping-service';
import { loadFlowIndex, loadMappingSession, loadModel } from '../services/model-loader';
import {
  findRuleId,
  getLibraryId,
  loadMethod,
  loadRules,
  loadUnitTable,
  saveRules,
  setProposalDecision,
} from '../services/repositories';

/** Opens the database for a worker: writable, foreign keys on, waiting out short main writes. */
export function openWorkerDatabase(dbPath: string): Database.Database {
  const db = new Database(dbPath, { fileMustExist: true });
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 30000');
  return db;
}

export interface StepOptions {
  readonly signal?: AbortSignal;
  /** 0-1 when the importer reports a total; called often, so throttle downstream. */
  readonly onProgress?: (fraction: number | undefined) => void;
}

export interface SessionInit {
  readonly sessionId: string;
  readonly dbPath: string;
  readonly path: string;
  readonly catalogId?: string;
  readonly catalogName?: string;
}

/** Library names are shown everywhere and used as keys by setups. */
const MAX_LIBRARY_NAME = 200;

export class ImportSession {
  private review?: { methodId: number; entries: Map<string, ReviewEntry> };
  private targetList?: { methodId: number; targets: FlowDescriptor[] };
  /** The assistant's attached proposals by method and review row key. */
  private readonly aiProposals = new Map<number, Map<string, AiAttached>>();

  private constructor(
    private readonly db: Database.Database,
    private readonly init: SessionInit,
    private readonly importer: Importer,
    private readonly plan: DestinationPlan,
    readonly preview: ImportPreview,
    /** Database units plus the file's own (aligned), for the review's unit checks. */
    private readonly units: UnitTable,
    /** The file's flows by UUID (open formats). */
    private readonly flows: ReadonlyMap<string, ElementaryFlow>,
    private readonly collector: ExchangeCollector,
    /** What the file's records replace by. */
    private readonly replaceKeys: ReplacementKeys,
  ) {}

  /** Detects the format and reads the file without storing anything. */
  static async open(init: SessionInit, opts: StepOptions = {}): Promise<ImportSession> {
    const t0 = performance.now();
    const db = openWorkerDatabase(init.dbPath);
    try {
      const bytes = fs.statSync(init.path).size;
      const detected = await detectImporter(init.path);
      if (!detected) {
        throw new Error(
          `"${path.basename(init.path)}" is not a format ${APP_NAME} can import (` +
            `openLCA JSON-LD, ILCD, EcoSpold, or a ${APP_NAME} template).`,
        );
      }
      const { importer, detection } = detected;
      const plan = planDestination(db, init.path, importer, init.catalogName);
      const dbUnits = loadUnitTable(db);
      const units = new Map<string, Unit>(dbUnits);
      const flows = new Map<string, ElementaryFlow>();
      const collector = new ExchangeCollector(flows);
      const replaceKeys = new ReplacementKeys();

      const onRecord = (r: ImportRecord) => {
        throwIfAborted(opts.signal);
        replaceKeys.add(r);
        switch (r.type) {
          case 'unit':
            if (!units.has(r.unit.name)) units.set(r.unit.name, alignUnit(r.unit, units));
            break;
          case 'flow':
            flows.set(r.flow.uuid, r.flow);
            break;
          case 'process':
            for (const ex of r.process.elementary) collector.add(ex);
            break;
          default:
            break;
        }
      };
      const summary = await importer.import(init.path, {
        onRecord,
        units: dbUnits,
        ...(opts.signal && { signal: opts.signal }),
        ...(opts.onProgress && {
          onProgress: (done: number, total?: number) =>
            opts.onProgress?.(total ? Math.min(1, done / total) : undefined),
        }),
      });
      const preview: ImportPreview = {
        sessionId: init.sessionId,
        path: init.path,
        fileName: path.basename(init.path),
        bytes,
        format: importer.format,
        formatLabel: importer.label,
        confidence: detection.confidence,
        summary,
        blockers: plan.blockers,
        library: { name: plan.library.name, kind: plan.library.kind },
        ...(init.catalogId !== undefined && { catalogId: init.catalogId }),
        flows: collector.size,
        exchanges: collector.exchanges,
        durationMs: Math.round(performance.now() - t0),
      };
      return new ImportSession(
        db,
        init,
        importer,
        plan,
        preview,
        units,
        flows,
        collector,
        replaceKeys,
      );
    } catch (e) {
      db.close();
      throw e;
    }
  }

  /**
   * What importing into the library named `library` would replace there.
   */
  replacements(library: string): ImportReplacements {
    const name = library.trim();
    const row = this.db.prepare('SELECT id FROM libraries WHERE name = ?').get(name) as
      { id: number } | undefined;
    return this.replaceKeys.countIn(this.db, name, row?.id);
  }

  /** The file's database parameters that the database defines differently now. */
  databaseParameterConflicts(): DatabaseParameterConflict[] {
    return this.replaceKeys.databaseConflicts(this.db);
  }

  /** Classifies the file's flows against a method. */
  reviewFor(methodId: number): MappingReview {
    const method = loadMethod(this.db, methodId);
    const all = new Map(loadFlowIndex(this.db));
    for (const [uuid, f] of this.flows) all.set(uuid, f);
    const rules = createRuleIndex(loadRules(this.db), { includeProposed: true });
    const session = createMappingSession(method, { rules, units: this.units, flows: all });
    const targets = methodTargets(method, all);
    const rejected = (source: FlowDescriptor, target: FlowDescriptor) =>
      rules.isRejected(source, target);
    const entries = attachAiProposals(
      buildReview(
        this.collector.entries(),
        session,
        createMatcher(targets, this.units),
        all,
        rejected,
      ),
      this.aiProposals.get(methodId) ?? new Map(),
    );
    this.review = { methodId, entries: new Map(entries.map((e) => [e.row.key, e])) };
    this.targetList = { methodId, targets };
    return {
      sessionId: this.init.sessionId,
      methodId,
      method: method.name,
      methodLists: session.methodLists.map((l) => l.list),
      rows: entries.map((e) => e.row),
      counts: reviewCounts(entries),
    };
  }

  /** Flows of the reviewed method matching `text`, to pick a target by hand. */
  targets(text: string, limit = 50): ReviewFlow[] {
    if (!this.targetList) throw new Error('Choose a method for the mapping review first');
    const n = Math.min(200, Math.max(1, Math.floor(limit)));
    return searchTargets(this.targetList.targets, text, n).map(reviewFlow);
  }

  /** The review rows `keys` as the assistant sees them (from the last review of `methodId`). */
  aiRows(methodId: number, keys: readonly string[]): AiSourceFlow[] {
    const review = this.reviewOf(methodId);
    const out: AiSourceFlow[] = [];
    for (const key of keys) {
      const e = review.entries.get(key);
      if (!e) continue;
      const s = e.row.source;
      out.push({
        key,
        list: s.list,
        name: s.name,
        context: s.context,
        unit: s.unit,
        ...(s.uuid !== undefined && { uuid: s.uuid }),
        ...(s.cas !== undefined && { cas: s.cas }),
        uses: e.row.uses,
      });
    }
    return out;
  }

  /** The assistant's `propose_mapping` checks against the last review of `methodId`. */
  aiCheck(methodId: number, proposals: readonly AiProposalInput[]): AiProposalCheck[] {
    const review = this.reviewOf(methodId);
    // Fresh rules: a pair rejected since the review (e.g. in the assistant) counts too.
    const rules = createRuleIndex(loadRules(this.db), { includeProposed: true });
    return checkAiProposals(proposals, {
      sources: new Map([...review.entries].map(([k, e]) => [k, e.source])),
      targets: this.targetList?.methodId === methodId ? this.targetList.targets : [],
      units: this.units,
      isRejected: (s, t) => rules.isRejected(s, t),
    });
  }

  /** Keeps checked proposals; they show as suggested rows now and in later reviews. Returns how many. */
  aiAttach(methodId: number, proposals: readonly AiMappingProposal[]): number {
    const review = this.reviewOf(methodId);
    let map = this.aiProposals.get(methodId);
    if (!map) {
      map = new Map<string, AiAttached>();
      this.aiProposals.set(methodId, map);
    }
    let n = 0;
    for (const p of proposals) {
      if (!review.entries.has(p.sourceKey)) continue;
      map.set(p.sourceKey, {
        id: p.id,
        target: p.target,
        factor: p.factor,
        condition: p.condition,
        confidence: p.confidence,
        rationale: p.rationale,
        model: p.model,
      });
      n++;
    }
    review.entries = new Map(
      attachAiProposals([...review.entries.values()], map).map((e) => [e.row.key, e]),
    );
    return n;
  }

  private reviewOf(methodId: number): NonNullable<ImportSession['review']> {
    if (!this.review || this.review.methodId !== methodId) {
      throw new Error('Run the mapping review for this method first');
    }
    return this.review;
  }

  /** Saves the decisions as rules, then imports the file into `library` (one transaction). */
  async commit(
    request: Omit<ImportCommitRequest, 'sessionId'>,
    opts: StepOptions = {},
  ): Promise<ImportResult> {
    const t0 = performance.now();
    if (this.preview.blockers.length > 0) throw new Error(this.preview.blockers.join(' '));
    let rules = { inserted: 0, updated: 0, kept: 0 };
    if (request.decisions.length > 0) {
      if (!this.review) throw new Error('The mapping review has not been run');
      const list = decisionsToRules(this.review.entries, request.decisions, this.units);
      throwIfAborted(opts.signal);
      // Explicit decisions replace what was stored for the same pair, reviewed or not.
      if (list.length > 0 || request.decisions.length > 0) {
        const entries = this.review.entries;
        this.db.transaction(() => {
          if (list.length > 0) rules = saveRules(this.db, list, 'always');
          this.recordDecisions(entries, request.decisions, list);
        })();
      }
    }
    const library = this.destination(request.library);
    const outcome = await importIntoDatabase(this.db, this.init.path, {
      format: this.importer.format,
      ...(library && { library }),
      ...(request.replaceDatabaseParameters && {
        replaceDatabaseParameters: request.replaceDatabaseParameters,
      }),
      ...(opts.signal && { signal: opts.signal }),
      ...(opts.onProgress && {
        onProgress: (done: number, total?: number) =>
          opts.onProgress?.(total ? Math.min(1, done / total) : undefined),
      }),
    });
    const libraryId = outcome.library ? getLibraryId(this.db, outcome.library) : undefined;
    return {
      importId: outcome.importId,
      ...(outcome.library !== undefined && { library: outcome.library }),
      ...(libraryId !== undefined && { libraryId }),
      counts: Object.fromEntries(
        Object.entries(outcome.summary.counts).filter((e): e is [string, number] => e[1] != null),
      ),
      replaced: Object.fromEntries(
        Object.entries(outcome.summary.replaced ?? {}).filter(
          (e): e is [string, number] => e[1] != null,
        ),
      ),
      parametersKept: outcome.summary.diagnosticCounts['database-parameter-kept'] ?? 0,
      rules,
      durationMs: Math.round(performance.now() - t0),
    };
  }

  /** Updates the audit rows of assistant proposals the user decided on (same transaction as the rules). */
  private recordDecisions(
    entries: ReadonlyMap<string, ReviewEntry>,
    decisions: ImportCommitRequest['decisions'],
    rules: readonly MappingRule[],
  ): void {
    // decisionsToRules makes one rule per key, in the order of each key's first decision.
    const last = new Map<string, (typeof decisions)[number]>();
    for (const d of decisions) last.set(d.key, d);
    const decidedAt = new Date().toISOString();
    let decidedBy = 'user';
    try {
      decidedBy = os.userInfo().username || 'user';
    } catch {
      // keep the default
    }
    let i = 0;
    for (const [key, d] of last) {
      const rule = rules[i++];
      const id = entries.get(key)?.row.proposal?.proposalId;
      if (!id || !rule) continue;
      const decision =
        d.action === 'reject' ? 'rejected' : rule.origin === 'ai' ? 'accepted' : 'overridden';
      const ruleId = findRuleId(this.db, rule);
      setProposalDecision(this.db, id, {
        decision,
        decidedAt,
        decidedBy,
        ...(ruleId !== undefined && { ruleId }),
      });
    }
  }

  close(): void {
    if (this.db.open) this.db.close();
  }

  /** An existing library keeps its kind; a new one takes the requested kind. */
  private destination(req: ImportCommitRequest['library']): Library {
    const name = typeof req.name === 'string' ? req.name.trim() : '';
    if (name === '' || name.length > MAX_LIBRARY_NAME) {
      throw new Error(`A library name needs 1 to ${MAX_LIBRARY_NAME} characters`);
    }
    const row = this.db.prepare('SELECT kind FROM libraries WHERE name = ?').get(name) as
      { kind: Library['kind'] } | undefined;
    if (row) return { name, kind: row.kind };
    if (req.kind !== 'project' && req.kind !== 'library') {
      throw new Error('A new library is a project or a library');
    }
    return { name, kind: req.kind };
  }
}

/** Loads downloaded FEDEFL mapping files as rules (`mapping:seedFedefl`). */
export function seedRules(dbPath: string, files: readonly string[]): SeedRulesResult {
  const db = openWorkerDatabase(dbPath);
  try {
    return seedFedeflFiles(db, files);
  } finally {
    db.close();
  }
}

/**
 * Which flows of a library a method can't characterise, for the assistant's `get_method_coverage`
 * (read only). `descriptors` maps each uncovered flow's key (`coverageKey`) to its descriptor.
 */
export function methodCoverage(
  dbPath: string,
  methodId: number,
  libraryId?: number,
): { coverage: AiCoverage; descriptors: Record<string, FlowDescriptor> } {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    db.pragma('busy_timeout = 30000');
    const method = loadMethod(db, methodId);
    let library: string | undefined;
    let libs: string[];
    if (libraryId !== undefined) {
      const row = db.prepare('SELECT name FROM libraries WHERE id = ?').get(libraryId) as
        { name: string } | undefined;
      if (!row) throw new Error(`No library with id ${libraryId}`);
      library = row.name;
      libs = [row.name];
    } else {
      libs = (db.prepare('SELECT name FROM libraries ORDER BY id').all() as { name: string }[]).map(
        (r) => r.name,
      );
    }
    const report = coverageReport(loadModel(db, libs), loadMappingSession(db, method), libs);
    const descriptors: Record<string, FlowDescriptor> = {};
    const uncovered: AiSourceFlow[] = [];
    for (const u of report.uncovered) {
      if (uncovered.length >= 50) break;
      const key = coverageKey(u);
      if (Object.hasOwn(descriptors, key)) continue;
      descriptors[key] = u.descriptor;
      uncovered.push({
        key,
        list: u.list,
        name: u.name,
        context: u.context,
        unit: u.unit,
        ...(u.uuid !== undefined && { uuid: u.uuid }),
        ...(u.cas !== undefined && { cas: u.cas }),
        uses: u.occurrences,
      });
    }
    const covered = (['direct', 'uuid', 'accepted'] as const).reduce(
      (a, o) => a + report.byOutcome[o].flows,
      0,
    );
    return {
      coverage: {
        method: method.name,
        methodId,
        ...(library !== undefined && { library }),
        total: report.total.flows,
        covered,
        uncovered,
      },
      descriptors,
    };
  } finally {
    db.close();
  }
}
