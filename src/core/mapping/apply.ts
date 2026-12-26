import type { LcaModel } from '../engine/model';
import {
  COMPARTMENT_SECTION,
  isGlobalFactor,
  parseCompartment,
  resolveUnit,
  UNSPECIFIED,
  type Amount,
  type Compartment,
  type ElementaryExchange,
  type ElementaryFlow,
  type Method,
  type Process,
  type Uncertainty,
  type UnitTable,
} from '../model';
import { classifyContext } from './contexts';
import {
  describeCf,
  describeExchange,
  descriptorKey,
  NATIVE_LIST,
  type FlowDescriptor,
} from './descriptors';
import { unitFactor } from './match';
import type { ResolvedTarget, RuleIndex } from './rules';

/**
 * Mapping at calculation time: imports keep flows as published, and before a
 * calculation each elementary exchange is translated into the method's flows.
 *
 * Per exchange:
 * - `direct`: the method already characterises it as written (name, compartment, sub-compartment,
 *   with the engine's `(unspecified)` fallback); nothing changes;
 * - `uuid`: the method has a CF for the same flow UUID under another name; the exchange takes the
 *   CF's name, compartment and sub-compartment;
 * - `accepted` / `proposed`: stored rules (direct or through FEDEFL) lead to a flow the method
 *   characterises; the exchange becomes that flow, its amount multiplied by the conversion factor;
 * - `no-cf`: rules lead somewhere, but the method has no CF there;
 * - `unmapped`: no rule applies. The exchange stays as it is and contributes nothing.
 */
export type MappingOutcome = 'direct' | 'uuid' | 'accepted' | 'proposed' | 'no-cf' | 'unmapped';

/** The fields an exchange takes when it is translated. */
export interface TargetFlow {
  readonly compartment: Compartment;
  readonly subCompartment: string;
  readonly substance: string;
  readonly unit: string;
  readonly uuid?: string;
  readonly context?: string;
}

export interface FlowResolution {
  readonly outcome: MappingOutcome;
  readonly source: FlowDescriptor;
  readonly target?: TargetFlow;
  /** Exchange amount × factor = translated amount (in `target.unit`). */
  readonly factor: number;
  readonly resolved?: ResolvedTarget;
}

export interface MappingSessionOptions {
  readonly rules: RuleIndex;
  readonly units: UnitTable;
  /** Flow master data by UUID (CAS, synonyms, list), when available. */
  readonly flows?: ReadonlyMap<string, ElementaryFlow>;
}

export interface MappingSession {
  readonly method: Method;
  /** Flow lists the method's CFs use, most CFs first. */
  readonly methodLists: readonly { list: string; cfs: number }[];
  resolve(ex: ElementaryExchange): FlowResolution;
}

const norm = (s: string): string => s.trim().toLowerCase();
const cfKey = (c: string, sub: string, name: string): string => `${c}\t${norm(sub)}\t${norm(name)}`;

/** Compartment and sub-compartment of a rule target written in its list's own context. */
function targetPlace(
  list: string,
  context: string,
): { compartment: Compartment; subCompartment: string } | undefined {
  if (list === NATIVE_LIST) {
    const [first, ...rest] = context.split('/');
    const compartment = first === undefined ? undefined : parseCompartment(first);
    if (!compartment) return undefined;
    const sub = rest.join('/').trim();
    return { compartment, subCompartment: sub === '' ? UNSPECIFIED : sub };
  }
  const c = classifyContext(context);
  return c.compartment
    ? { compartment: c.compartment, subCompartment: c.subCompartment }
    : undefined;
}

export function createMappingSession(method: Method, opts: MappingSessionOptions): MappingSession {
  const { units, rules, flows } = opts;
  /** Reference units of the CFs under each (compartment, sub-compartment, substance) key. */
  const keys = new Map<string, Set<string>>();
  const refOf = (unit: string) => resolveUnit(unit, units)?.referenceUnit ?? unit;
  const byUuid = new Map<string, TargetFlow>();
  const lists = new Map<string, number>();
  for (const cat of method.impactCategories) {
    for (const cf of cat.factors) {
      // Regional factors aren't used by the engine in v1, so they don't characterise a flow here
      // either.
      if (!isGlobalFactor(cf)) continue;
      const key = cfKey(cf.compartment, cf.subCompartment, cf.substance);
      const set = keys.get(key) ?? new Set<string>();
      set.add(refOf(cf.unit));
      keys.set(key, set);
      const uuid = cf.flow?.uuid;
      if (uuid !== undefined && !byUuid.has(uuid)) {
        byUuid.set(uuid, {
          compartment: cf.compartment,
          subCompartment: cf.subCompartment,
          substance: cf.substance,
          unit: cf.unit,
          uuid,
          ...(cf.flow?.context !== undefined && { context: cf.flow.context }),
        });
      }
      const list = describeCf(cf, flows).list;
      lists.set(list, (lists.get(list) ?? 0) + 1);
    }
  }
  const methodLists = [...lists.entries()]
    .map(([list, cfs]) => ({ list, cfs }))
    .sort((a, b) => b.cfs - a.cfs || a.list.localeCompare(b.list));

  /**
   * The engine's lookup (`engine/lcia/compile.ts`): a CF with the exact sub-compartment, else the
   * compartment's `(unspecified)` one, in either case only when its unit converts to the flow's.
   */
  const characterised = (c: Compartment, sub: string, name: string, unit: string): boolean => {
    const ref = refOf(unit);
    return (
      keys.get(cfKey(c, sub, name))?.has(ref) === true ||
      keys.get(cfKey(c, UNSPECIFIED, name))?.has(ref) === true
    );
  };

  const cache = new Map<string, FlowResolution>();

  const resolveUncached = (ex: ElementaryExchange, source: FlowDescriptor): FlowResolution => {
    if (
      source.compartment &&
      characterised(source.compartment, ex.subCompartment, ex.substance, ex.unit)
    ) {
      return { outcome: 'direct', source, factor: 1 };
    }
    if (source.uuid !== undefined) {
      const t = byUuid.get(source.uuid);
      if (t && unitFactor(ex.unit, t.unit, units) !== undefined) {
        return { outcome: 'uuid', source, target: { ...t, unit: ex.unit }, factor: 1 };
      }
    }
    let noCf: FlowResolution | undefined;
    for (const { list } of methodLists) {
      const r = rules.resolve(source, list);
      if (!r) continue;
      const known = r.uuid === undefined ? undefined : byUuid.get(r.uuid);
      const place = known ?? targetPlace(r.list, r.context);
      if (!place) continue;
      // The factor applies to the rule's source unit; convert the exchange's unit into it first.
      const pre = r.sourceUnit === undefined ? 1 : unitFactor(ex.unit, r.sourceUnit, units);
      if (pre === undefined) continue;
      // The result is written in the target unit's reference unit, which the table always knows.
      const tu = r.unit === undefined ? undefined : resolveUnit(r.unit, units);
      if (r.unit !== undefined && !tu) continue;
      const unit = tu ? tu.referenceUnit : ex.unit;
      const target: TargetFlow = {
        compartment: place.compartment,
        subCompartment: place.subCompartment,
        substance: known?.substance ?? r.name,
        unit,
        ...(r.uuid !== undefined && { uuid: r.uuid }),
        context: r.context,
      };
      const resolution: FlowResolution = {
        outcome: r.status,
        source,
        target,
        factor: pre * r.factor * (tu?.factor ?? 1),
        resolved: r,
      };
      if (characterised(target.compartment, target.subCompartment, target.substance, unit)) {
        return resolution;
      }
      noCf ??= { ...resolution, outcome: 'no-cf' };
    }
    return noCf ?? { outcome: 'unmapped', source, factor: 1 };
  };

  return {
    method,
    methodLists,
    resolve(ex) {
      const source = describeExchange(ex, flows);
      const key = `${descriptorKey(source)}\t${ex.subCompartment}\t${ex.unit}`;
      let r = cache.get(key);
      if (!r) {
        r = resolveUncached(ex, source);
        cache.set(key, r);
      }
      return r;
    },
  };
}

/**
 * Uncertainty of an amount multiplied by `factor`: lognormal SD² is relative and stays; normal
 * (2·SD) scales with |factor|; triangle and uniform bounds scale, swapping for a negative factor.
 */
function scaleUncertainty(u: Uncertainty, factor: number): Uncertainty {
  if (factor === 1) return u;
  switch (u.distribution) {
    case 'normal':
      return u.sd2 === undefined ? u : { ...u, sd2: u.sd2 * Math.abs(factor) };
    case 'triangle':
    case 'uniform': {
      const lo = u.min === undefined ? undefined : u.min * factor;
      const hi = u.max === undefined ? undefined : u.max * factor;
      const [min, max] = factor < 0 ? [hi, lo] : [lo, hi];
      return {
        distribution: u.distribution,
        ...(u.sd2 !== undefined && { sd2: u.sd2 }),
        ...(min !== undefined && { min }),
        ...(max !== undefined && { max }),
      };
    }
    default:
      return u;
  }
}

function scale(amount: Amount, factor: number): Amount {
  if (factor === 1) return amount;
  return typeof amount === 'number' ? amount * factor : `(${amount}) * ${factor}`;
}

export interface ApplyOptions {
  /** Also apply rules that are only proposed (default false: accepted rules only). */
  readonly includeProposed?: boolean;
}

export interface ApplyResult {
  readonly model: LcaModel;
  /** Exchanges per outcome. */
  readonly counts: Readonly<Record<MappingOutcome, number>>;
}

/** Translates every elementary exchange the session can map; processes without changes are shared. */
export function applyMapping(
  model: LcaModel,
  session: MappingSession,
  opts: ApplyOptions = {},
): ApplyResult {
  const counts: Record<MappingOutcome, number> = {
    direct: 0,
    uuid: 0,
    accepted: 0,
    proposed: 0,
    'no-cf': 0,
    unmapped: 0,
  };
  const libraries = model.libraries.map((lib) => ({
    ...lib,
    processes: lib.processes.map((p): Process => {
      let changed = false;
      const elementary = p.elementary.map((ex): ElementaryExchange => {
        const r = session.resolve(ex);
        counts[r.outcome]++;
        const apply =
          r.target !== undefined &&
          (r.outcome === 'uuid' ||
            r.outcome === 'accepted' ||
            (r.outcome === 'proposed' && opts.includeProposed === true));
        if (!apply) return ex;
        changed = true;
        const t = r.target;
        return {
          ...ex,
          section: COMPARTMENT_SECTION[t.compartment],
          substance: t.substance,
          subCompartment: t.subCompartment,
          amount: scale(ex.amount, r.factor),
          ...(ex.uncertainty && { uncertainty: scaleUncertainty(ex.uncertainty, r.factor) }),
          unit: t.unit,
          ...(t.uuid !== undefined || t.context !== undefined
            ? {
                flow: {
                  ...(t.uuid !== undefined && { uuid: t.uuid }),
                  ...(t.context !== undefined && { context: t.context }),
                },
              }
            : {}),
        };
      });
      return changed ? { ...p, elementary } : p;
    }),
  }));
  return { model: { ...model, libraries }, counts };
}
