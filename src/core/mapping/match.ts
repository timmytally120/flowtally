import { resolveUnit, UNSPECIFIED, type UnitTable } from '../model';
import { normalizeCas } from './cas';
import { nativeSubCompartment } from './contexts';
import { descriptorKey, type FlowDescriptor } from './descriptors';
import type { MappingRule } from './types';

/**
 * The automatic matcher (brief task 6). For a source flow it tries, in order:
 * 1. `uuid`: the same UUID;
 * 2. `name`: the same name (case-insensitive, then ignoring punctuation) in the same compartment;
 * 3. `cas`: the same CAS number in the same compartment;
 * 4. `synonym`: the source name among the target's synonyms, or a source synonym as a target name;
 * otherwise the flow is unresolved (the assistant and the user take it from there).
 *
 * Sub-compartments must be compatible: equal (after translating both to the app's wording where a
 * clear equivalent exists), or the target is `(unspecified)`, which is what the engine's fallback
 * would use anyway. Units must convert (same reference unit); the factor becomes the rule's
 * conversion factor. Every result is a *proposal*: rules made from it start as `proposed`.
 */
export type MatchStep = 'uuid' | 'name' | 'cas' | 'synonym';

export interface MatchProposal {
  readonly target: FlowDescriptor;
  readonly step: MatchStep;
  /** 0-1. */
  readonly confidence: number;
  /** Source amount × factor = target amount. */
  readonly conversionFactor: number;
  readonly rationale: string;
}

export interface MatchOutcome {
  readonly proposal?: MatchProposal;
  /** Set when a step found several equally good targets with different names. */
  readonly ambiguous?: readonly FlowDescriptor[];
}

export interface Matcher {
  match(source: FlowDescriptor): MatchOutcome;
}

const exactName = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ');
/** Name without case, accents or punctuation: `Carbon dioxide, fossil` = `carbon dioxide fossil`. */
const looseName = (s: string): string =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

function subKey(sub: string): string {
  return nativeSubCompartment(sub) ?? sub.trim().toLowerCase();
}

/** 2 = same sub-compartment, 1 = target is `(unspecified)`, 0 = incompatible. */
function subScore(source: FlowDescriptor, target: FlowDescriptor): number {
  const s = subKey(source.subCompartment);
  const t = subKey(target.subCompartment);
  if (s === t) return 2;
  return t === UNSPECIFIED ? 1 : 0;
}

/**
 * Factor converting an amount in `from` into `to` (through the table, or reference-unit aliases
 * such as `m2*a` = `m2a`); undefined when they don't convert.
 */
export function unitFactor(from: string, to: string, units: UnitTable): number | undefined {
  if (from === to) return 1;
  const a = resolveUnit(from, units);
  const b = resolveUnit(to, units);
  if (!a || !b || a.referenceUnit !== b.referenceUnit || b.factor === 0) return undefined;
  return a.factor / b.factor;
}

function addTo<K>(map: Map<K, FlowDescriptor[]>, key: K, d: FlowDescriptor): void {
  const list = map.get(key);
  if (list) list.push(d);
  else map.set(key, [d]);
}

const BASE: Readonly<Record<Exclude<MatchStep, 'uuid'>, [exact: number, fallback: number]>> = {
  name: [0.95, 0.85],
  cas: [0.8, 0.7],
  synonym: [0.75, 0.65],
};

/** Builds a matcher over the target flows (e.g. a method's CF flows). Duplicates are merged. */
export function createMatcher(targets: Iterable<FlowDescriptor>, units: UnitTable): Matcher {
  const seen = new Set<string>();
  const byUuid = new Map<string, FlowDescriptor>();
  const byName = new Map<string, FlowDescriptor[]>();
  const byLoose = new Map<string, FlowDescriptor[]>();
  const byCas = new Map<string, FlowDescriptor[]>();
  const bySynonym = new Map<string, FlowDescriptor[]>();
  for (const t of targets) {
    const k = descriptorKey(t);
    if (seen.has(k) || t.compartment === undefined) continue;
    seen.add(k);
    if (t.uuid !== undefined && !byUuid.has(t.uuid)) byUuid.set(t.uuid, t);
    addTo(byName, `${t.compartment}\t${exactName(t.name)}`, t);
    addTo(byLoose, `${t.compartment}\t${looseName(t.name)}`, t);
    const cas = normalizeCas(t.cas);
    if (cas !== undefined) addTo(byCas, `${t.compartment}\t${cas}`, t);
    for (const s of t.synonyms ?? []) addTo(bySynonym, `${t.compartment}\t${exactName(s)}`, t);
  }

  /** Best candidates by sub-compartment score, with the unit factor; drops unconvertible ones. */
  const rank = (source: FlowDescriptor, candidates: readonly FlowDescriptor[]) => {
    let best = 0;
    let out: { t: FlowDescriptor; f: number }[] = [];
    for (const t of candidates) {
      const score = subScore(source, t);
      if (score === 0) continue;
      const f = unitFactor(source.unit, t.unit, units);
      if (f === undefined) continue;
      if (score > best) {
        best = score;
        out = [];
      }
      if (score === best) out.push({ t, f });
    }
    return { score: best, list: out };
  };

  const decide = (
    source: FlowDescriptor,
    step: Exclude<MatchStep, 'uuid'>,
    candidates: readonly FlowDescriptor[] | undefined,
    rationale: string,
    prefer?: (t: FlowDescriptor) => boolean,
  ): MatchOutcome | undefined => {
    if (!candidates || candidates.length === 0) return undefined;
    const { score, list } = rank(source, candidates);
    if (list.length === 0) return undefined;
    let pick = list;
    if (prefer && pick.length > 1) {
      const preferred = pick.filter((c) => prefer(c.t));
      if (preferred.length > 0) pick = preferred;
    }
    const names = new Set(pick.map((c) => exactName(c.t.name)));
    if (names.size > 1) return { ambiguous: pick.map((c) => c.t) };
    const chosen = pick[0]!;
    const [exact, fallback] = BASE[step];
    return {
      proposal: {
        target: chosen.t,
        step,
        confidence: score === 2 ? exact : fallback,
        conversionFactor: chosen.f,
        rationale:
          score === 2 ? rationale : `${rationale}; target sub-compartment is (unspecified)`,
      },
    };
  };

  return {
    match(source) {
      if (source.uuid !== undefined) {
        const t = byUuid.get(source.uuid);
        const f = t && unitFactor(source.unit, t.unit, units);
        if (t && f !== undefined) {
          return {
            proposal: {
              target: t,
              step: 'uuid',
              confidence: 1,
              conversionFactor: f,
              rationale: 'same UUID',
            },
          };
        }
      }
      if (source.compartment === undefined) return {};
      const c = source.compartment;
      let ambiguous: readonly FlowDescriptor[] | undefined;
      const attempts: (() => MatchOutcome | undefined)[] = [
        () => decide(source, 'name', byName.get(`${c}\t${exactName(source.name)}`), 'same name'),
        () => {
          const r = decide(
            source,
            'name',
            byLoose.get(`${c}\t${looseName(source.name)}`),
            'same name ignoring case and punctuation',
          );
          return r?.proposal
            ? { proposal: { ...r.proposal, confidence: r.proposal.confidence - 0.05 } }
            : r;
        },
        () => {
          const cas = normalizeCas(source.cas);
          if (cas === undefined) return undefined;
          const src = looseName(source.name);
          return decide(
            source,
            'cas',
            byCas.get(`${c}\t${cas}`),
            `same CAS ${cas}`,
            // Several names share a CAS (e.g. fossil and biogenic CO2): prefer a name containing
            // the source's.
            (t) => looseName(t.name).startsWith(src) || src.startsWith(looseName(t.name)),
          );
        },
        () => {
          const viaTarget = bySynonym.get(`${c}\t${exactName(source.name)}`);
          if (viaTarget)
            return decide(source, 'synonym', viaTarget, 'source name is a target synonym');
          const viaSource = (source.synonyms ?? []).flatMap(
            (s) => byName.get(`${c}\t${exactName(s)}`) ?? [],
          );
          return decide(source, 'synonym', viaSource, 'a source synonym is the target name');
        },
      ];
      for (const attempt of attempts) {
        const r = attempt();
        if (r?.proposal) return r;
        if (r?.ambiguous && !ambiguous) ambiguous = r.ambiguous;
      }
      return ambiguous ? { ambiguous } : {};
    },
  };
}

/** A proposed rule for a match (`uuid` matches need no rule: resolution treats them as identical). */
export function proposalToRule(
  source: FlowDescriptor,
  p: MatchProposal,
  date = new Date().toISOString().slice(0, 10),
): MappingRule {
  return {
    sourceListName: source.list,
    sourceFlowName: source.name,
    ...(source.uuid !== undefined && { sourceFlowUuid: source.uuid }),
    sourceFlowContext: source.context,
    sourceUnit: source.unit,
    matchCondition: '=',
    conversionFactor: p.conversionFactor,
    targetFlowName: p.target.name,
    ...(p.target.uuid !== undefined && { targetFlowUuid: p.target.uuid }),
    targetFlowContext: p.target.context,
    targetUnit: p.target.unit,
    mapper: 'flowtally matcher',
    lastUpdated: date,
    targetListName: p.target.list,
    status: 'proposed',
    origin: `auto:${p.step}`,
    confidence: p.confidence,
    rationale: p.rationale,
  };
}
