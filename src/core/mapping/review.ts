/**
 * The import wizard's flow-mapping review: before a file is stored, its distinct
 * elementary flows are classified against one method, as the calculation would see them
 * (`MappingSession`), and the user's decisions become mapping rules.
 *
 * - **matched**: `direct`, `uuid`, or an `accepted` rule (direct or through FEDEFL);
 * - **suggested**: a stored `proposed` rule, or a new matcher proposal for a flow that is
 *   `no-cf` or `unmapped` (the matcher's `uuid` step is skipped, as in `npm run mapping propose`);
 * - **unmatched**: `no-cf` or `unmapped` with no proposal.
 *
 * Pure: no database. The worker (`main/import/job.ts`) feeds it records and the database's rules.
 */
import {
  isGlobalFactor,
  type ElementaryExchange,
  type ElementaryFlow,
  type Method,
  type UnitTable,
} from '../model';
import type { MappingSession } from './apply';
import { normalizeCas } from './cas';
import {
  describeCf,
  describeExchange,
  describeFlow,
  descriptorKey,
  nativeContext,
  NATIVE_LIST,
  type FlowDescriptor,
} from './descriptors';
import { unitFactor, type Matcher } from './match';
import type { ResolvedTarget } from './rules';
import type { MappingRule, RuleOrigin } from './types';

/** A flow in the review, in its own list's wording. */
export interface ReviewFlow {
  readonly list: string;
  readonly name: string;
  readonly uuid?: string;
  readonly context: string;
  readonly unit: string;
  readonly cas?: string;
}

export type ReviewGroup = 'matched' | 'suggested' | 'unmatched';

/** The outcomes of `MappingSession.resolve` (apply.ts). */
export type ReviewOutcome = 'direct' | 'uuid' | 'accepted' | 'proposed' | 'no-cf' | 'unmapped';

export interface ReviewRow {
  /** Stable key of the source flow within a session (decisions refer to it). */
  readonly key: string;
  readonly source: ReviewFlow;
  /** Exchanges in the file that use this flow. */
  readonly uses: number;
  readonly outcome: ReviewOutcome;
  readonly group: ReviewGroup;
  /** Matched rows (except `direct`): the method flow it becomes; source × factor = target. */
  readonly target?: ReviewFlow;
  readonly factor?: number;
  /** Matched rows: `same` (characterised as written), `uuid`, `rule` (direct rule) or `hub`. */
  readonly via?: 'same' | 'uuid' | 'rule' | 'hub';
  /** The (first) rule behind a matched or suggested row: its origin (`user`, `fedefl:…`, …). */
  readonly ruleOrigin?: string;
  /** Suggested rows: a stored proposed rule or a new matcher proposal. */
  readonly proposal?: {
    readonly target: ReviewFlow;
    readonly factor: number;
    /** `auto:name`, `auto:cas`, `auto:synonym`, `ai`, or a stored rule's origin. */
    readonly origin: string;
    readonly confidence?: number;
    readonly rationale?: string;
    /** `~`: a proxy (the assistant's or a stored rule's); `=` when absent. */
    readonly condition?: '=' | '~';
    /** The model that proposed it (origin `ai`). */
    readonly model?: string;
    /** The assistant proposal's audit id (`ai_proposals.id`), updated at commit. */
    readonly proposalId?: string;
  };
}

/**
 * The user's decision on one row. `accept` saves a rule from the source to `target` (the row's
 * proposal when omitted; `factor` defaults to the proposal's, else the unit conversion from the
 * source unit to the target unit). `reject` saves the row's proposal as a rejected rule.
 */
export interface ReviewDecision {
  readonly key: string;
  readonly action: 'accept' | 'reject';
  readonly target?: ReviewFlow;
  readonly factor?: number;
}

/** One distinct elementary flow of a file: its first exchange and how many exchanges use it. */
export interface CollectedFlow {
  readonly key: string;
  readonly exchange: ElementaryExchange;
  readonly uses: number;
}

/** A review row with the source descriptor it was built from (decisions need it). */
export interface ReviewEntry {
  readonly row: ReviewRow;
  readonly source: FlowDescriptor;
}

/**
 * Collects the distinct elementary exchanges of a file while it is read. The key follows
 * `MappingSession.resolve`'s cache key (descriptor, sub-compartment, unit), so one row stands for
 * exactly one resolution. `flows` is read when an exchange is added (open formats send their
 * flows before their processes), so pass the map the reader keeps filling.
 */
export class ExchangeCollector {
  private readonly byKey = new Map<string, { exchange: ElementaryExchange; uses: number }>();
  private total = 0;

  constructor(private readonly flows?: ReadonlyMap<string, ElementaryFlow>) {}

  add(ex: ElementaryExchange): void {
    this.total++;
    const key = `${descriptorKey(describeExchange(ex, this.flows))}\t${ex.subCompartment}\t${ex.unit}`;
    const found = this.byKey.get(key);
    if (found) found.uses++;
    else this.byKey.set(key, { exchange: ex, uses: 1 });
  }

  /** Distinct flows. */
  get size(): number {
    return this.byKey.size;
  }

  /** Exchanges added. */
  get exchanges(): number {
    return this.total;
  }

  /** The distinct flows, most used first, then by name. */
  entries(): CollectedFlow[] {
    return [...this.byKey.entries()]
      .map(([key, v]) => ({ key, exchange: v.exchange, uses: v.uses }))
      .sort(
        (a, b) =>
          b.uses - a.uses ||
          a.exchange.substance.localeCompare(b.exchange.substance) ||
          (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
      );
  }
}

const targetKey = (d: FlowDescriptor): string => `${descriptorKey(d)}\t${d.unit}`;

/**
 * The flows a method characterises (global CFs only, as the engine uses), one per descriptor key
 * and unit, as matcher targets and as the choices for picking a target by hand.
 */
export function methodTargets(
  method: Method,
  flows?: ReadonlyMap<string, ElementaryFlow>,
): FlowDescriptor[] {
  const seen = new Set<string>();
  const out: FlowDescriptor[] = [];
  for (const cat of method.impactCategories) {
    for (const cf of cat.factors) {
      if (!isGlobalFactor(cf)) continue;
      const d = describeCf(cf, flows);
      const k = targetKey(d);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(d);
    }
  }
  return out;
}

const byName = (a: FlowDescriptor, b: FlowDescriptor): number =>
  a.name.localeCompare(b.name) || (a.context < b.context ? -1 : a.context > b.context ? 1 : 0);

/** Every token occurs in the name or in one synonym (not necessarily the same one). */
function hasAllTokens(tokens: readonly string[], names: readonly string[]): boolean {
  const lower = names.map((n) => n.toLowerCase());
  return tokens.every((t) => lower.some((n) => n.includes(t)));
}

/** Targets whose name, synonym or CAS matches `text` (case-insensitive; best matches first). */
export function searchTargets(
  targets: readonly FlowDescriptor[],
  text: string,
  limit = 50,
): FlowDescriptor[] {
  const q = text.trim().toLowerCase();
  const qCas = normalizeCas(text);
  const tokens = q.split(/[^\p{L}\p{N}]+/u).filter((t) => t !== '');
  const seen = new Set<string>();
  const ranked: { d: FlowDescriptor; rank: number }[] = [];
  for (const d of targets) {
    const k = targetKey(d);
    if (seen.has(k)) continue;
    seen.add(k);
    if (q === '') {
      ranked.push({ d, rank: 0 });
      continue;
    }
    const name = d.name.toLowerCase();
    let rank: number;
    if (name === q) rank = 0;
    else if (qCas !== undefined && normalizeCas(d.cas) === qCas) rank = 1;
    else if (name.startsWith(q)) rank = 2;
    else if (name.includes(q)) rank = 3;
    else if ((d.synonyms ?? []).some((s) => s.toLowerCase().includes(q))) rank = 4;
    else if (tokens.length > 1 && hasAllTokens(tokens, [d.name, ...(d.synonyms ?? [])])) rank = 5;
    else continue;
    ranked.push({ d, rank });
  }
  ranked.sort((a, b) => a.rank - b.rank || byName(a.d, b.d));
  return ranked.slice(0, Math.max(0, limit)).map((r) => r.d);
}

/** A descriptor in review wording. */
export function reviewFlow(d: FlowDescriptor): ReviewFlow {
  return {
    list: d.list,
    name: d.name,
    ...(d.uuid !== undefined && { uuid: d.uuid }),
    context: d.context,
    unit: d.unit,
    ...(d.cas !== undefined && { cas: d.cas }),
  };
}

function resolvedFlow(r: ResolvedTarget, fallbackUnit: string | undefined): ReviewFlow {
  return {
    list: r.list,
    name: r.name,
    ...(r.uuid !== undefined && { uuid: r.uuid }),
    context: r.context,
    unit: r.unit ?? fallbackUnit ?? '',
  };
}

/** Classifies every collected flow (see the module comment); rows keep the collector's order. */
export function buildReview(
  collected: readonly CollectedFlow[],
  session: MappingSession,
  matcher: Matcher,
  flows?: ReadonlyMap<string, ElementaryFlow>,
  /** Pairs a person rejected (the rule index's isRejected): such proposals are not offered again. */
  rejected?: (source: FlowDescriptor, target: FlowDescriptor) => boolean,
): ReviewEntry[] {
  return collected.map(({ key, exchange, uses }): ReviewEntry => {
    const res = session.resolve(exchange);
    const source = res.source;
    const base = { key, source: reviewFlow(source), uses, outcome: res.outcome };
    const rule0 = res.resolved?.rules[0];
    const row = ((): ReviewRow => {
      switch (res.outcome) {
        case 'direct':
          return { ...base, group: 'matched', via: 'same' };
        case 'uuid': {
          const t = res.target;
          const known = t?.uuid === undefined ? undefined : flows?.get(t.uuid);
          const target: ReviewFlow | undefined = known
            ? reviewFlow(describeFlow(known))
            : t && {
                list: session.methodLists[0]?.list ?? NATIVE_LIST,
                name: t.substance,
                ...(t.uuid !== undefined && { uuid: t.uuid }),
                context: t.context ?? nativeContext(t.compartment, t.subCompartment),
                unit: t.unit,
              };
          return {
            ...base,
            group: 'matched',
            via: 'uuid',
            factor: res.factor,
            ...(target && { target }),
          };
        }
        case 'accepted': {
          const r = res.resolved;
          return {
            ...base,
            group: 'matched',
            via: r?.via === 'hub' ? 'hub' : 'rule',
            factor: res.factor,
            ...(r && { target: resolvedFlow(r, res.target?.unit) }),
            ...(rule0 && { ruleOrigin: rule0.origin }),
          };
        }
        case 'proposed': {
          const r = res.resolved;
          if (!r) return { ...base, group: 'unmatched' };
          return {
            ...base,
            group: 'suggested',
            ...(rule0 && { ruleOrigin: rule0.origin }),
            proposal: {
              target: resolvedFlow(r, res.target?.unit),
              factor: res.factor,
              origin: rule0?.origin ?? 'auto:name',
              ...(rule0?.confidence !== undefined && { confidence: rule0.confidence }),
              ...(rule0?.rationale !== undefined && { rationale: rule0.rationale }),
            },
          };
        }
        default: {
          const p = matcher.match(source).proposal;
          const ruleOrigin = res.outcome === 'no-cf' && rule0 ? { ruleOrigin: rule0.origin } : {};
          if (p && p.step !== 'uuid' && !rejected?.(source, p.target)) {
            return {
              ...base,
              group: 'suggested',
              ...ruleOrigin,
              proposal: {
                target: reviewFlow(p.target),
                factor: p.conversionFactor,
                origin: `auto:${p.step}`,
                confidence: p.confidence,
                rationale: p.rationale,
              },
            };
          }
          return { ...base, group: 'unmatched', ...ruleOrigin };
        }
      }
    })();
    return { row, source };
  });
}

/** An assistant proposal attached to a session (structurally an `AiMappingProposal` minus its key). */
export interface AiAttached {
  readonly id: string;
  readonly target: ReviewFlow;
  readonly factor: number;
  readonly condition: '=' | '~';
  readonly confidence: number;
  readonly rationale: string;
  readonly model: string;
}

/**
 * Shows the assistant's proposals (by row key) as suggested rows with origin `ai`. Rows that are
 * already matched stay as they are; any other proposal on the row is replaced.
 */
export function attachAiProposals(
  entries: readonly ReviewEntry[],
  proposals: ReadonlyMap<string, AiAttached>,
): ReviewEntry[] {
  if (proposals.size === 0) return [...entries];
  return entries.map((e) => {
    const p = proposals.get(e.row.key);
    if (!p || e.row.group === 'matched') return e;
    return {
      source: e.source,
      row: {
        ...e.row,
        group: 'suggested',
        proposal: {
          target: p.target,
          factor: p.factor,
          origin: 'ai',
          confidence: p.confidence,
          rationale: p.rationale,
          condition: p.condition,
          model: p.model,
          proposalId: p.id,
        },
      },
    };
  });
}

/** Rows per group. */
export function reviewCounts(entries: readonly ReviewEntry[]): Record<ReviewGroup, number> {
  const counts: Record<ReviewGroup, number> = { matched: 0, suggested: 0, unmatched: 0 };
  for (const e of entries) counts[e.row.group]++;
  return counts;
}

const sameFlow = (a: ReviewFlow, b: ReviewFlow): boolean =>
  a.list === b.list &&
  (a.uuid ?? '') === (b.uuid ?? '') &&
  a.name.trim().toLowerCase() === b.name.trim().toLowerCase() &&
  a.context.trim().toLowerCase() === b.context.trim().toLowerCase() &&
  a.unit === b.unit;

function mapperOf(origin: string): string {
  if (origin.startsWith('auto:')) return 'flowtally matcher';
  if (origin === 'ai') return 'flowtally assistant';
  return 'user';
}

/**
 * Turns decisions into rules (the FEDEFL mapping columns plus status and origin):
 * - accept: status `accepted`, Verifier `user`, match condition `=` (the proposal's when it is
 *   taken unchanged); origin `user` when the target
 *   was chosen or edited by hand, else the proposal's origin;
 * - reject: the proposal as a `rejected` rule with Verifier `user`.
 * Throws when a key is unknown, a reject has no proposal, or an accept's units don't convert
 * and no factor was given.
 */
export function decisionsToRules(
  entries: ReadonlyMap<string, ReviewEntry>,
  decisions: readonly ReviewDecision[],
  units: UnitTable,
  date: string = new Date().toISOString().slice(0, 10),
): MappingRule[] {
  const last = new Map<string, ReviewDecision>();
  for (const d of decisions) last.set(d.key, d);
  const rules: MappingRule[] = [];
  for (const [key, d] of last) {
    const entry = entries.get(key);
    if (!entry) throw new Error(`Unknown flow in the decisions: ${key}`);
    const { row, source } = entry;
    const proposal = row.proposal;
    const label = `"${source.name}"`;
    let target: ReviewFlow;
    let factor: number;
    let origin: string;
    let status: MappingRule['status'];
    if (d.action === 'reject') {
      if (!proposal) throw new Error(`${label} has no proposal to reject`);
      target = proposal.target;
      factor = proposal.factor;
      origin = proposal.origin;
      status = 'rejected';
    } else {
      const chosen = d.target ?? proposal?.target;
      if (!chosen) throw new Error(`${label} needs a target`);
      target = chosen;
      const sameTarget = proposal !== undefined && sameFlow(chosen, proposal.target);
      const fromUnits = (): number => {
        const f = unitFactor(source.unit, chosen.unit, units);
        if (f === undefined) {
          throw new Error(
            `${label}: units ${source.unit} and ${chosen.unit} do not convert; give a conversion factor`,
          );
        }
        return f;
      };
      factor = d.factor ?? (sameTarget ? proposal.factor : fromUnits());
      const edited =
        proposal === undefined ||
        !sameTarget ||
        (d.factor !== undefined && d.factor !== proposal.factor);
      origin = edited ? 'user' : proposal.origin;
      status = 'accepted';
    }
    if (!(factor > 0) || !Number.isFinite(factor)) {
      throw new Error(`${label}: the conversion factor must be a positive number`);
    }
    const fromProposal = origin !== 'user' && proposal !== undefined;
    rules.push({
      sourceListName: source.list,
      sourceFlowName: source.name,
      ...(source.uuid !== undefined && { sourceFlowUuid: source.uuid }),
      sourceFlowContext: source.context,
      sourceUnit: source.unit,
      matchCondition: fromProposal && proposal.condition === '~' ? '~' : '=',
      conversionFactor: factor,
      targetFlowName: target.name,
      ...(target.uuid !== undefined && { targetFlowUuid: target.uuid }),
      targetFlowContext: target.context,
      targetUnit: target.unit,
      mapper: mapperOf(origin),
      verifier: 'user',
      lastUpdated: date,
      targetListName: target.list,
      status,
      origin: origin as RuleOrigin,
      ...(fromProposal && proposal.confidence !== undefined && { confidence: proposal.confidence }),
      ...(fromProposal && proposal.rationale !== undefined && { rationale: proposal.rationale }),
      ...(fromProposal && proposal.model !== undefined && { model: proposal.model }),
    });
  }
  return rules;
}
