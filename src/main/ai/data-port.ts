/**
 * The assistant's tool backends over the open database and the import worker. Every method reads;
 * nothing here writes. One port serves one run: its `scope` says which method "within the method"
 * means and where proposals are checked.
 */
import type Database from 'better-sqlite3';
import type {
  AiCoverage,
  AiDataPort,
  AiProcessBrief,
  AiProcessHit,
  AiProposalCheck,
  AiProposalInput,
  AiSubstanceHit,
} from '../../core/ai';
import {
  checkAiProposals,
  createRuleIndex,
  methodTargets,
  searchTargets,
  type FlowDescriptor,
} from '../../core/mapping';
import type { ImportService } from '../import/service';
import { loadFlowIndex } from '../services/model-loader';
import {
  loadMethod,
  loadRules,
  loadUnitTable,
  processDoc,
  searchFlows,
  searchProcesses,
  searchSubstances,
} from '../services/repositories';

export type PortScope =
  /** The import wizard: the session's last review (method targets, file units) in the worker. */
  | { kind: 'wizard'; sessionId: string; methodId: number }
  /** Mapping a method's gaps: targets, units and rules from the open database. */
  | { kind: 'method'; methodId: number; libraryId?: number }
  /** Search and equivalents: no method. */
  | { kind: 'none' };

const MAX_COMMENT = 600;
const MAX_INPUTS = 15;

function amountOf(a: number | string): number {
  return typeof a === 'number' ? a : Number(a);
}

export class MainDataPort implements AiDataPort {
  private libraryNames?: Map<number, string>;
  private methodCtx?: { targets: FlowDescriptor[] };
  /** Uncovered flows of the last `methodCoverage`, by key (the sources map-gaps proposals name). */
  private gapSources = new Map<string, FlowDescriptor>();

  constructor(
    private readonly db: Database.Database,
    private readonly imports: ImportService,
    private readonly scope: PortScope,
  ) {}

  searchProcesses(query: string, limit: number): Promise<AiProcessHit[]> {
    return Promise.resolve().then(() => this.processHits(query, limit));
  }

  private processHits(query: string, limit: number): AiProcessHit[] {
    const libs = this.libraries();
    return searchProcesses(this.db, query, limit).map((h) => ({
      id: h.id,
      library: libs.get(h.libraryId) ?? '',
      name: h.name,
      products: h.products,
    }));
  }

  async searchSubstances(
    query: string,
    opts: { within: 'all' | 'method'; limit: number },
  ): Promise<AiSubstanceHit[]> {
    if (opts.within === 'method') return this.searchMethod(query, opts.limit);
    const half = Math.max(1, Math.ceil(opts.limit / 2));
    const native: AiSubstanceHit[] = searchSubstances(this.db, query, half).map((s) => ({
      list: 'Flowtally',
      name: s.name,
      context: s.compartment,
      unit: s.unit,
      ...(s.cas !== undefined && { cas: s.cas }),
      source: 'native',
    }));
    const flows: AiSubstanceHit[] = searchFlows(this.db, query, opts.limit).map((f) => ({
      list: f.list ?? '',
      name: f.name,
      context: f.context,
      unit: f.unit,
      uuid: f.uuid,
      ...(f.cas !== undefined && { cas: f.cas }),
      ...(f.synonyms && f.synonyms.length > 0 && { synonyms: f.synonyms.slice(0, 5) }),
      source: 'flow',
    }));
    return [...native, ...flows].slice(0, opts.limit);
  }

  getProcess(id: number): Promise<AiProcessBrief> {
    return Promise.resolve().then(() => this.processBrief(id));
  }

  private processBrief(id: number): AiProcessBrief {
    const doc = processDoc(this.db, id);
    const p = doc.process;
    const comment = p.metadata.Comment;
    const location = p.metadata.Geography ?? p.metadata.Location;
    return {
      id,
      library: doc.library,
      name: p.name || p.products[0]?.name || `Process ${id}`,
      category: p.products[0]?.category || p.categoryType,
      ...(location && { location }),
      products: p.products.map((x) => ({
        name: x.name,
        amount: amountOf(x.amount),
        unit: x.unit,
        allocation: amountOf(x.allocation),
      })),
      inputs: p.technosphere
        .slice(0, MAX_INPUTS)
        .map((x) => ({ name: x.name, amount: amountOf(x.amount), unit: x.unit })),
      elementaryCount: p.elementary.length,
      ...(comment && { comment: comment.slice(0, MAX_COMMENT) }),
    };
  }

  async methodCoverage(methodId: number, libraryId?: number): Promise<AiCoverage> {
    const { coverage, descriptors } = await this.imports.coverage(methodId, libraryId);
    this.gapSources = new Map(Object.entries(descriptors));
    return coverage;
  }

  async checkProposals(proposals: readonly AiProposalInput[]): Promise<AiProposalCheck[]> {
    const scope = this.scope;
    if (scope.kind === 'wizard') {
      return this.imports.query(scope.sessionId, {
        kind: 'aiCheck',
        methodId: scope.methodId,
        proposals: [...proposals],
      });
    }
    if (scope.kind !== 'method') throw new Error('There is nothing to map in this task');
    const rules = createRuleIndex(loadRules(this.db), { includeProposed: true });
    return checkAiProposals(proposals, {
      sources: this.gapSources,
      targets: this.targets(),
      units: loadUnitTable(this.db),
      isRejected: (s, t) => rules.isRejected(s, t),
    });
  }

  private async searchMethod(query: string, limit: number): Promise<AiSubstanceHit[]> {
    const scope = this.scope;
    if (scope.kind === 'wizard') {
      const hits = await this.imports.query(scope.sessionId, {
        kind: 'targets',
        text: query,
        limit,
      });
      return hits.map((t) => ({ ...t, source: 'method' }));
    }
    if (scope.kind !== 'method') throw new Error('No method is under review in this task');
    return searchTargets(this.targets(), query, limit).map((d) => ({
      list: d.list,
      name: d.name,
      context: d.context,
      unit: d.unit,
      ...(d.uuid !== undefined && { uuid: d.uuid }),
      ...(d.cas !== undefined && { cas: d.cas }),
      ...(d.synonyms && d.synonyms.length > 0 && { synonyms: d.synonyms.slice(0, 5) }),
      source: 'method',
    }));
  }

  private targets(): FlowDescriptor[] {
    if (this.scope.kind !== 'method') return [];
    this.methodCtx ??= {
      targets: methodTargets(loadMethod(this.db, this.scope.methodId), loadFlowIndex(this.db)),
    };
    return this.methodCtx.targets;
  }

  private libraries(): Map<number, string> {
    this.libraryNames ??= new Map(
      (
        this.db.prepare('SELECT id, name FROM libraries').all() as { id: number; name: string }[]
      ).map((r) => [r.id, r.name]),
    );
    return this.libraryNames;
  }
}
