/**
 * The assistant in the main process: settings and the key, one run per feature,
 * progress events, the audit log, and the user's decisions on proposals. The renderer never sees
 * the key; every error it gets has passed the redactor. Electron-free (safeStorage is injected
 * through the key store).
 */
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import type Database from 'better-sqlite3';
import {
  estimateCost,
  parseAnswer,
  runAgent,
  type AiFeature,
  type AiModelInfo,
  type AiProvider,
  type AiProviderId,
  type AiRunOutcome,
  type AiTask,
} from '../../core/ai';
import type { MappingRule } from '../../core/mapping';
import type {
  AiActivityItem,
  AiAnswer,
  AiAskRequest,
  AiDecideRequest,
  AiDecideResult,
  AiKeyTestResult,
  AiMappingProposal,
  AiProcessCard,
  AiProgress,
  AiRunSummary,
  AiSettingsUpdate,
  AiStatus,
  AiSuggestRequest,
  AiSuggestResult,
  AiUsageTotals,
  DataChanged,
  Page,
} from '../../shared/dto';
import type { ImportService } from '../import/service';
import type { WriteGate } from '../services/write-gate';
import {
  closeStaleRuns,
  findRuleId,
  finishRun,
  getProposal,
  insertProposals,
  insertRun,
  listActivity,
  saveRules,
  setProposalDecision,
  usageTotals,
} from '../services/repositories';
import { MainDataPort, type PortScope } from './data-port';
import type { KeyStore } from './key-store';
import { AnthropicProvider } from './providers/anthropic';
import { ANTHROPIC_MODELS, withKnownPrices } from './providers/anthropic-models';
import { redactError } from './redact';
import type { SettingsStore } from './settings-store';

export interface AiServiceOptions {
  readonly keys: KeyStore;
  readonly settings: SettingsStore;
  /** The open database (read per call: it can change). */
  readonly db: () => Database.Database;
  readonly imports: ImportService;
  readonly gate: WriteGate;
  readonly onStatus: (s: AiStatus) => void;
  readonly onProgress: (p: AiProgress) => void;
  readonly onDataChanged: (d: DataChanged) => void;
  /** Test runs: a fake API on loopback, no retries. */
  readonly baseURL?: string;
  /** Tests: replaces the provider built from the stored key. */
  readonly providerFactory?: (id: AiProviderId, key: string) => AiProvider;
}

const PROVIDERS: AiStatus['providers'] = [
  { id: 'anthropic', label: 'Anthropic (Claude)', available: true },
];

/** Wizard runs map at most this many rows. */
export const MAX_SUGGEST_KEYS = 25;
const MAX_QUERY = 500;

interface Run {
  readonly id: string;
  readonly controller: AbortController;
  /** The wizard session a suggest run belongs to. */
  readonly sessionId?: string;
}

interface PendingProposal {
  readonly proposal: AiMappingProposal;
  readonly db: Database.Database;
}

export class AiService {
  private readonly runs = new Map<AiFeature, Run>();
  /** Map-gaps proposals waiting for `decide` (cleared on database switch). */
  private readonly pending = new Map<string, PendingProposal>();
  private liveModels?: AiModelInfo[];

  constructor(private readonly opts: AiServiceOptions) {}

  // ---- Settings and key ----

  status(): AiStatus {
    const s = this.opts.settings.get();
    const keyStored = this.opts.keys.has(s.provider);
    return {
      enabled: s.enabled,
      provider: s.provider,
      model: s.model,
      keyStored,
      encryptionAvailable: this.opts.keys.canStore(),
      ready: s.enabled && keyStored,
      providers: PROVIDERS,
    };
  }

  updateSettings(patch: AiSettingsUpdate): AiStatus {
    this.opts.settings.update(patch);
    return this.changed();
  }

  setKey(provider: AiProviderId, key: string): AiStatus {
    this.opts.keys.set(provider, key);
    this.liveModels = undefined;
    return this.changed();
  }

  clearKey(provider: AiProviderId): AiStatus {
    this.opts.keys.clear(provider);
    this.liveModels = undefined;
    for (const r of this.runs.values()) r.controller.abort();
    return this.changed();
  }

  async testKey(provider: AiProviderId): Promise<AiKeyTestResult> {
    const key = this.opts.keys.get(provider);
    if (!key) return { ok: false, message: 'No key is stored.' };
    try {
      const p = this.provider(provider, key);
      await p.testKey();
      const models = withKnownPrices(await p.listModels());
      this.liveModels = models;
      return { ok: true, message: 'The key works.', models };
    } catch (e) {
      return { ok: false, message: this.safeError(e).message };
    }
  }

  async models(provider: AiProviderId): Promise<AiModelInfo[]> {
    if (this.liveModels) return this.liveModels;
    const key = this.opts.keys.get(provider);
    if (key) {
      try {
        this.liveModels = withKnownPrices(await this.provider(provider, key).listModels());
        return this.liveModels;
      } catch {
        // Offline or the key fails: the built-in list.
      }
    }
    return ANTHROPIC_MODELS;
  }

  // ---- Runs ----

  async suggest(req: AiSuggestRequest): Promise<AiSuggestResult> {
    const keys = [...new Set(req.keys)].slice(0, MAX_SUGGEST_KEYS);
    const db = this.opts.db();
    const method = this.methodName(db, req.methodId);
    const sources = await this.opts.imports.query(req.sessionId, {
      kind: 'aiRows',
      methodId: req.methodId,
      keys,
    });
    if (sources.length === 0) throw new Error('None of these flows are in the review');
    const scope: PortScope = { kind: 'wizard', sessionId: req.sessionId, methodId: req.methodId };
    const { summary, outcome } = await this.run(
      'suggest',
      `${sources.length} flow${sources.length === 1 ? '' : 's'} for ${method}`,
      { feature: 'suggest', method, sources },
      scope,
      req.sessionId,
    );
    const proposals = this.toProposals(summary, outcome);
    // Logged before they reach the session, so the commit finds the rows to record decisions on.
    this.audit(db, () => insertProposals(db, summary.runId, proposals.map(mappingRow)));
    if (proposals.length === 0 || summary.status !== 'ok') return { ...summary, proposals };
    try {
      await this.opts.imports.query(req.sessionId, {
        kind: 'aiAttach',
        methodId: req.methodId,
        proposals,
      });
    } catch (e) {
      // The wizard moved on while the model worked (import, cancel, another file).
      return {
        ...summary,
        status: 'cancelled',
        proposals: [],
        message: `The proposals came too late for this review: ${this.safeError(e).message}`,
      };
    }
    return { ...summary, proposals };
  }

  async ask(req: AiAskRequest): Promise<AiAnswer> {
    const db = this.opts.db();
    let task: AiTask;
    let scope: PortScope = { kind: 'none' };
    let prompt: string;
    let sourceCard: AiProcessCard | undefined;
    switch (req.feature) {
      case 'search':
        task = { feature: 'search', text: req.text.trim().slice(0, MAX_QUERY) };
        if (task.text === '') throw new Error('Type what you are looking for');
        prompt = task.text;
        break;
      case 'equivalents': {
        const port = new MainDataPort(db, this.opts.imports, scope);
        const process = await port.getProcess(req.processId);
        sourceCard = { id: process.id, library: process.library, name: process.name };
        task = { feature: 'equivalents', process };
        prompt = `${process.name} [${process.library}]`;
        break;
      }
      case 'map-gaps': {
        const method = this.methodName(db, req.methodId);
        const library =
          req.libraryId === undefined ? undefined : this.libraryName(db, req.libraryId);
        scope = {
          kind: 'method',
          methodId: req.methodId,
          ...(req.libraryId !== undefined && { libraryId: req.libraryId }),
        };
        task = {
          feature: 'map-gaps',
          methodId: req.methodId,
          method,
          ...(req.libraryId !== undefined && { libraryId: req.libraryId }),
          ...(library !== undefined && { library }),
        };
        prompt = library ? `${method} for ${library}` : method;
        break;
      }
    }
    const { summary, outcome } = await this.run(req.feature, prompt, task, scope);
    const known = new Set(outcome.processIds);
    const { segments, processes } = parseAnswer(outcome.text, (id) =>
      known.has(id) ? this.processCard(db, id) : undefined,
    );
    const proposals = req.feature === 'map-gaps' ? this.toProposals(summary, outcome) : [];
    if (req.feature === 'map-gaps') {
      // Only the latest map-gaps answer stays open for decisions.
      this.pending.clear();
      for (const p of proposals) this.pending.set(p.id, { proposal: p, db });
    }
    this.audit(db, () => {
      if (proposals.length > 0) insertProposals(db, summary.runId, proposals.map(mappingRow));
      if (sourceCard) {
        const src = sourceCard;
        const lines = outcome.text.split('\n');
        insertProposals(
          db,
          summary.runId,
          processes
            .filter((p) => p.id !== src.id)
            .map((p) => ({
              id: randomUUID(),
              kind: 'equivalent' as const,
              source: src,
              target: p,
              rationale: lineFor(lines, p.id),
              model: summary.model,
              createdAt: new Date().toISOString(),
            })),
        );
      }
    });
    return { ...summary, segments, processes, proposals };
  }

  cancel(feature: AiFeature): void {
    this.runs.get(feature)?.controller.abort();
  }

  /** The wizard's session ended (import, cancel, new file): its suggest run stops. */
  sessionEnded(sessionId: string): void {
    const r = this.runs.get('suggest');
    if (r?.sessionId === sessionId) r.controller.abort();
  }

  /** Accepts (a rule) or rejects (a rejected rule) a map-gaps proposal. */
  decide(req: AiDecideRequest): AiDecideResult {
    const db = this.opts.db();
    const held = this.pending.get(req.proposalId);
    const p = held && held.db === db ? held.proposal : undefined;
    if (!p) {
      const stored = getProposal(db, req.proposalId);
      throw new Error(
        stored?.decision
          ? 'This proposal was already decided'
          : 'This proposal is no longer open. Run the assistant again.',
      );
    }
    this.opts.gate.assertOpen();
    const accepted = req.action === 'accept';
    const rule = proposalRule(p, accepted ? 'accepted' : 'rejected');
    let ruleId: number | undefined;
    db.transaction(() => {
      saveRules(db, [rule], 'always');
      ruleId = findRuleId(db, rule);
      const logged = setProposalDecision(db, p.id, {
        decision: accepted ? 'accepted' : 'rejected',
        decidedAt: new Date().toISOString(),
        decidedBy: userName(),
        ...(ruleId !== undefined && { ruleId }),
      });
      if (!logged) console.error('The assistant audit log has no row for proposal', p.id);
    })();
    this.pending.delete(p.id);
    this.opts.onDataChanged({ reason: 'rules' });
    return {
      proposalId: p.id,
      decision: accepted ? 'accepted' : 'rejected',
      ...(ruleId !== undefined && { ruleId }),
    };
  }

  activity(q: { offset?: number; limit?: number }): Page<AiActivityItem> {
    const db = this.opts.db();
    this.audit(db, () => this.closeStale(db));
    return listActivity(db, q);
  }

  usage(): AiUsageTotals {
    return usageTotals(this.opts.db());
  }

  /** Another database was opened, or the app quits: runs stop, open proposals are dropped. */
  dispose(): void {
    for (const r of this.runs.values()) r.controller.abort();
    this.pending.clear();
  }

  // ---- Internals ----

  private async run(
    feature: AiFeature,
    prompt: string,
    task: AiTask,
    scope: PortScope,
    sessionId?: string,
  ): Promise<{ summary: AiRunSummary; outcome: AiRunOutcome }> {
    const status = this.status();
    if (!status.ready) throw new Error('Set up the AI assistant in Settings first.');
    if (this.runs.has(feature)) throw new Error('The assistant is already working on this.');
    const key = this.opts.keys.get(status.provider);
    if (!key) throw new Error('Set up the AI assistant in Settings first.');
    const db = this.opts.db();
    const run: Run = {
      id: randomUUID(),
      controller: new AbortController(),
      ...(sessionId !== undefined && { sessionId }),
    };
    this.runs.set(feature, run);
    const startedAt = new Date().toISOString();
    this.audit(db, () => this.closeStale(db));
    this.audit(db, () =>
      insertRun(db, {
        id: run.id,
        feature,
        provider: status.provider,
        model: status.model,
        prompt: prompt.slice(0, 200),
        startedAt,
      }),
    );
    try {
      const outcome = await runAgent(
        this.provider(status.provider, key),
        new MainDataPort(db, this.opts.imports, scope),
        task,
        {
          model: status.model,
          signal: run.controller.signal,
          onStep: (s) =>
            this.opts.onProgress({
              runId: run.id,
              feature,
              iteration: s.iteration,
              label: s.label,
              usage: s.usage,
            }),
        },
      );
      const message = outcome.message === undefined ? undefined : this.safeError(outcome.message);
      const costUsd = estimateCost(this.modelInfo(outcome.model), outcome.usage);
      const summary: AiRunSummary = {
        runId: run.id,
        feature,
        status: outcome.status,
        model: outcome.model,
        usage: outcome.usage,
        iterations: outcome.iterations,
        ...(costUsd !== undefined && { costUsd }),
        ...(message !== undefined && { message: message.message }),
      };
      this.audit(db, () =>
        finishRun(db, run.id, {
          status: outcome.status,
          finishedAt: new Date().toISOString(),
          iterations: outcome.iterations,
          usage: outcome.usage,
          ...(costUsd !== undefined && { costUsd }),
          ...(summary.message !== undefined && { error: summary.message }),
        }),
      );
      return { summary, outcome };
    } catch (e) {
      const err = this.safeError(e);
      this.audit(db, () =>
        finishRun(db, run.id, {
          status: 'error',
          finishedAt: new Date().toISOString(),
          iterations: 0,
          usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
          error: err.message,
        }),
      );
      throw err;
    } finally {
      this.runs.delete(feature);
    }
  }

  /** Runs left `running` by an earlier app session become `cancelled`. */
  private closeStale(db: Database.Database): void {
    const live = [...this.runs.values()].map((r) => r.id);
    closeStaleRuns(db, live, new Date().toISOString());
  }

  private provider(id: AiProviderId, key: string): AiProvider {
    if (this.opts.providerFactory) return this.opts.providerFactory(id, key);
    return new AnthropicProvider({
      apiKey: key,
      ...(this.opts.baseURL !== undefined && { baseURL: this.opts.baseURL, maxRetries: 0 }),
    });
  }

  private modelInfo(model: string): AiModelInfo | undefined {
    return (
      this.liveModels?.find((m) => m.id === model) ?? ANTHROPIC_MODELS.find((m) => m.id === model)
    );
  }

  private toProposals(summary: AiRunSummary, outcome: AiRunOutcome): AiMappingProposal[] {
    return outcome.proposals.map((p) => ({
      ...p,
      id: randomUUID(),
      runId: summary.runId,
      model: summary.model,
    }));
  }

  /** Audit writes wait behind an import's write; they are dropped if the database was switched. */
  private audit(db: Database.Database, write: () => void): void {
    this.opts.gate.defer(() => {
      if (!db.open || db !== this.opts.db()) return;
      try {
        write();
      } catch (e) {
        console.error('Could not write the assistant audit log:', this.safeError(e).message);
      }
    });
  }

  /** An error safe to show: the stored key and key-shaped strings are removed. */
  safeError(e: unknown): Error {
    const secrets: string[] = [];
    const key = this.opts.keys.get(this.opts.settings.get().provider);
    if (key) secrets.push(key);
    return redactError(e, secrets);
  }

  private changed(): AiStatus {
    const s = this.status();
    this.opts.onStatus(s);
    return s;
  }

  private methodName(db: Database.Database, id: number): string {
    const r = db.prepare('SELECT name FROM methods WHERE id = ?').get(id) as
      { name: string } | undefined;
    if (!r) throw new Error(`No method with id ${id}`);
    return r.name;
  }

  private libraryName(db: Database.Database, id: number): string {
    const r = db.prepare('SELECT name FROM libraries WHERE id = ?').get(id) as
      { name: string } | undefined;
    if (!r) throw new Error(`No library with id ${id}`);
    return r.name;
  }

  private processCard(db: Database.Database, id: number): AiProcessCard | undefined {
    const r = db
      .prepare(
        `SELECT p.id, p.name, l.name AS library FROM processes p
         JOIN libraries l ON l.id = p.library_id WHERE p.id = ?`,
      )
      .get(id) as AiProcessCard | undefined;
    return r && { id: r.id, name: r.name, library: r.library };
  }
}

function mappingRow(p: AiMappingProposal) {
  return {
    id: p.id,
    kind: 'mapping' as const,
    source: p.source,
    target: p.target,
    factor: p.factor,
    condition: p.condition,
    confidence: p.confidence,
    rationale: p.rationale,
    model: p.model,
    createdAt: new Date().toISOString(),
  };
}

/** The answer line that links a process (the equivalent's reason). */
function lineFor(lines: readonly string[], id: number): string {
  const tag = `[[process:${id}]]`;
  return (lines.find((l) => l.includes(tag)) ?? '').replace(/\[\[process:\d+\]\]/g, '').trim();
}

function userName(): string {
  try {
    return os.userInfo().username || 'user';
  } catch {
    return 'user';
  }
}

/** A decided assistant proposal as a mapping rule (origin `ai`, verified by the user). */
function proposalRule(p: AiMappingProposal, status: 'accepted' | 'rejected'): MappingRule {
  return {
    sourceListName: p.source.list,
    sourceFlowName: p.source.name,
    ...(p.source.uuid !== undefined && { sourceFlowUuid: p.source.uuid }),
    sourceFlowContext: p.source.context,
    sourceUnit: p.source.unit,
    matchCondition: p.condition,
    conversionFactor: p.factor,
    targetFlowName: p.target.name,
    ...(p.target.uuid !== undefined && { targetFlowUuid: p.target.uuid }),
    targetFlowContext: p.target.context,
    targetUnit: p.target.unit,
    mapper: 'flowtally assistant',
    verifier: 'user',
    lastUpdated: new Date().toISOString().slice(0, 10),
    targetListName: p.target.list,
    status,
    origin: 'ai',
    confidence: p.confidence,
    rationale: p.rationale,
    model: p.model,
  };
}
