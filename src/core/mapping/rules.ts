import { FEDEFL_LIST, type FlowDescriptor } from './descriptors';
import type { MappingRule, RuleStatus } from './types';

/**
 * Applies stored rules to find a flow's counterpart in another list:
 * 1. a direct rule from the source list into the target list;
 * 2. otherwise a chain through the hub list (FEDEFL): source → hub, then hub → target;
 * 3. a hub → target step may also use a target → hub rule backwards, when its match condition
 *    is `=` (factor inverted). Many lists map several of their flows onto one FEDEFL flow, so a
 *    backwards step can have several candidates; the best one is taken and the others are counted
 *    in `alternatives`. Order: accepted before proposed; among accepted, rules a person made or
 *    verified (origin or Verifier `user`) first; then confidence; then, among a person's rules, the
 *    newest, else the oldest rule. Direct lookups choose the same way.
 *
 * A rule from a list into the same list applies as a direct step only (an alias inside one list).
 *
 * Rejected rules never apply. Proposed rules apply only with `includeProposed`; a chain is as
 * strong as its weakest rule.
 */
export interface ResolvedTarget {
  readonly list: string;
  readonly name: string;
  readonly uuid?: string;
  readonly context: string;
  readonly unit?: string;
  /** Source amount × factor = target amount (in `unit` when given). */
  readonly factor: number;
  /** The source unit the factor applies to, when the first rule names one. */
  readonly sourceUnit?: string;
  readonly status: Exclude<RuleStatus, 'rejected'>;
  readonly via: 'direct' | 'hub';
  readonly rules: readonly MappingRule[];
  /** Other equally applicable targets of a backwards step that weren't taken. */
  readonly alternatives: number;
}

export interface RuleIndexOptions {
  readonly includeProposed?: boolean;
  readonly hubList?: string;
}

export interface RuleIndex {
  resolve(source: FlowDescriptor, targetList: string): ResolvedTarget | undefined;
  /**
   * True when a rejected rule exists from the source to the target (by UUID, or by name and
   * context): a person said this pair is wrong, so no chain or proposal should lead there.
   */
  isRejected(source: FlowRef, target: FlowRef): boolean;
  readonly size: number;
}

export interface FlowRef {
  readonly list: string;
  readonly name: string;
  readonly uuid?: string;
  readonly context: string;
}

const norm = (s: string): string => s.trim().toLowerCase();
const uuidKey = (list: string, uuid: string): string => `${list}\tu\t${uuid.toLowerCase()}`;
const nameKey = (list: string, name: string, context: string): string =>
  `${list}\tn\t${norm(name)}\t${norm(context)}`;

/** One usable step: from a flow to a flow, with a factor. */
interface Step {
  readonly rule: MappingRule;
  readonly to: FlowRef & { unit?: string };
  readonly factor: number;
  readonly fromUnit?: string;
}

/** An accepted rule a person made or verified (not a FEDEFL row or an automatic match). */
const byPerson = (r: MappingRule): boolean =>
  r.status === 'accepted' && (r.origin === 'user' || r.verifier?.trim().toLowerCase() === 'user');

/** Positive when `a` is newer than `b`: by id when both are stored, else by timestamp. */
function newer(a: MappingRule, b: MappingRule): number {
  if (a.id !== undefined && b.id !== undefined) return a.id - b.id;
  const ta = a.updatedAt ?? a.lastUpdated ?? '';
  const tb = b.updatedAt ?? b.lastUpdated ?? '';
  return ta < tb ? -1 : ta > tb ? 1 : 0;
}

function better(a: MappingRule, b: MappingRule): boolean {
  if (a.status !== b.status) return a.status === 'accepted';
  const pa = byPerson(a);
  const pb = byPerson(b);
  // A person's decision beats FEDEFL and automatic rules.
  if (pa !== pb) return pa;
  const ca = a.confidence ?? 1;
  const cb = b.confidence ?? 1;
  if (ca !== cb) return ca > cb;
  // Among a person's rules (which carry no confidence) the newest wins.
  if (pa) {
    const n = newer(a, b);
    if (n !== 0) return n > 0;
  }
  return (a.id ?? Number.MAX_SAFE_INTEGER) < (b.id ?? Number.MAX_SAFE_INTEGER);
}

function bestOf(steps: readonly Step[]): { step: Step; alternatives: number } | undefined {
  let best: Step | undefined;
  for (const s of steps) if (!best || better(s.rule, best.rule)) best = s;
  return best && { step: best, alternatives: steps.length - 1 };
}

export function createRuleIndex(
  rules: Iterable<MappingRule>,
  opts: RuleIndexOptions = {},
): RuleIndex {
  const hub = opts.hubList ?? FEDEFL_LIST;
  const forward = new Map<string, MappingRule[]>();
  const backward = new Map<string, MappingRule[]>();
  let size = 0;
  /** Rejected pairs as source key → target keys (both by UUID and by name and context). */
  const rejected = new Map<string, Set<string>>();
  const refKeys = (list: string, name: string, context: string, uuid?: string): string[] =>
    uuid ? [uuidKey(list, uuid), nameKey(list, name, context)] : [nameKey(list, name, context)];
  const add = (map: Map<string, MappingRule[]>, key: string, r: MappingRule) => {
    const list = map.get(key);
    if (list) list.push(r);
    else map.set(key, [r]);
  };
  for (const r of rules) {
    if (r.status === 'rejected') {
      const targets = refKeys(
        r.targetListName,
        r.targetFlowName,
        r.targetFlowContext,
        r.targetFlowUuid,
      );
      for (const k of refKeys(
        r.sourceListName,
        r.sourceFlowName,
        r.sourceFlowContext,
        r.sourceFlowUuid,
      )) {
        const set = rejected.get(k) ?? new Set<string>();
        for (const t of targets) set.add(t);
        rejected.set(k, set);
      }
      continue;
    }
    if (r.status === 'proposed' && !opts.includeProposed) continue;
    if (!(r.conversionFactor > 0) || !Number.isFinite(r.conversionFactor)) continue;
    size++;
    if (r.sourceFlowUuid) add(forward, uuidKey(r.sourceListName, r.sourceFlowUuid), r);
    add(forward, nameKey(r.sourceListName, r.sourceFlowName, r.sourceFlowContext), r);
    if (r.matchCondition === '=') {
      if (r.targetFlowUuid) add(backward, uuidKey(r.targetListName, r.targetFlowUuid), r);
      add(backward, nameKey(r.targetListName, r.targetFlowName, r.targetFlowContext), r);
    }
  }

  /**
   * Rules that pass `keep`, found by UUID first; by name and context when no UUID-keyed rule
   * passes (a flow may have UUID rules into one list and name rules into another).
   */
  const lookup = (
    map: Map<string, MappingRule[]>,
    f: FlowRef,
    keep: (r: MappingRule) => boolean,
  ): MappingRule[] => {
    const byUuid = (f.uuid ? (map.get(uuidKey(f.list, f.uuid)) ?? []) : []).filter(keep);
    if (byUuid.length > 0) return byUuid;
    return (map.get(nameKey(f.list, f.name, f.context)) ?? []).filter(keep);
  };

  const forwardSteps = (from: FlowRef, toList: string): Step[] =>
    lookup(forward, from, (r) => r.targetListName === toList).map((r) => ({
      rule: r,
      to: {
        list: r.targetListName,
        name: r.targetFlowName,
        ...(r.targetFlowUuid !== undefined && { uuid: r.targetFlowUuid }),
        context: r.targetFlowContext,
        ...(r.targetUnit !== undefined && { unit: r.targetUnit }),
      },
      factor: r.conversionFactor,
      ...(r.sourceUnit !== undefined && { fromUnit: r.sourceUnit }),
    }));

  const backwardSteps = (from: FlowRef, toList: string): Step[] =>
    lookup(backward, from, (r) => r.sourceListName === toList).map((r) => ({
      rule: r,
      to: {
        list: r.sourceListName,
        name: r.sourceFlowName,
        ...(r.sourceFlowUuid !== undefined && { uuid: r.sourceFlowUuid }),
        context: r.sourceFlowContext,
        ...(r.sourceUnit !== undefined && { unit: r.sourceUnit }),
      },
      factor: 1 / r.conversionFactor,
      ...(r.targetUnit !== undefined && { fromUnit: r.targetUnit }),
    }));

  /** One step from `from` into `toList`: forward rules first, then backwards `=` rules. */
  const oneStep = (from: FlowRef, toList: string) =>
    bestOf(forwardSteps(from, toList)) ?? bestOf(backwardSteps(from, toList));

  const result = (
    steps: readonly Step[],
    via: ResolvedTarget['via'],
    alternatives: number,
  ): ResolvedTarget => {
    const last = steps[steps.length - 1]!;
    const first = steps[0]!;
    return {
      ...last.to,
      factor: steps.reduce((f, s) => f * s.factor, 1),
      ...(first.fromUnit !== undefined && { sourceUnit: first.fromUnit }),
      status: steps.every((s) => s.rule.status === 'accepted') ? 'accepted' : 'proposed',
      via,
      rules: steps.map((s) => s.rule),
      alternatives,
    };
  };

  const isRejected = (source: FlowRef, target: FlowRef): boolean => {
    if (rejected.size === 0) return false;
    const targets = refKeys(target.list, target.name, target.context, target.uuid);
    return refKeys(source.list, source.name, source.context, source.uuid).some((k) => {
      const set = rejected.get(k);
      return set !== undefined && targets.some((t) => set.has(t));
    });
  };

  return {
    size,
    isRejected,
    resolve(source, targetList) {
      if (source.list === targetList) {
        // Only an explicit rule inside one list (e.g. a user's alias for a substance).
        const same = bestOf(forwardSteps(source, targetList));
        return same && result([same.step], 'direct', same.alternatives);
      }
      const direct = oneStep(source, targetList);
      if (direct) return result([direct.step], 'direct', direct.alternatives);
      if (source.list === hub || targetList === hub) return undefined;
      const toHub = oneStep(source, hub);
      if (!toHub) return undefined;
      const fromHub = oneStep(toHub.step.to, targetList);
      if (!fromHub) return undefined;
      // A chain must not lead to a target the person rejected for this source.
      if (isRejected(source, fromHub.step.to)) return undefined;
      return result([toHub.step, fromHub.step], 'hub', toHub.alternatives + fromHub.alternatives);
    },
  };
}
