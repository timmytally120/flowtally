import type { ContextClass } from '../../mapping/contexts';
import type { CharacterizationFactor, ImpactCategory, Method, NwSet, NwValue } from '../../model';
import { categoryPathOf, num, obj, objs, refId, str, type Json } from './json';
import type { ReferenceIndex, Report } from './reference';

/** What method mapping needs besides the method itself. */
export interface MethodEnv {
  readonly ref: ReferenceIndex;
  readonly report: Report;
  readonly classify: (context: string) => ContextClass;
  /** Reads an `lcia_categories` entity by id; undefined when the package lacks it or it is unreadable. */
  readonly loadCategory: (id: string) => Promise<Json | undefined>;
  /** v1.1 `nw_sets` entities by id. */
  readonly nwSets: ReadonlyMap<string, Json>;
}

function mapCategory(
  c: Json,
  refUnit: string | undefined,
  env: MethodEnv,
  item: string,
): ImpactCategory {
  const name = str(c, 'name') ?? refId(c) ?? '(unnamed category)';
  const where = `${item} / ${name}`;
  const factors: CharacterizationFactor[] = [];
  let formulas = 0;
  const unknown = new Set<string>();
  for (const f of objs(c, 'impactFactors')) {
    const flow = env.ref.flowOf(obj(f, 'flow'));
    const value = num(f, 'value');
    if (!flow || value === undefined) {
      env.report(
        'warning',
        'unresolved-ref',
        'Impact factor without a flow or a value; skipped',
        where,
      );
      continue;
    }
    if (str(f, 'formula') !== undefined) formulas++;
    const cls = env.classify(flow.category);
    if (cls.compartment === undefined && !unknown.has(flow.category)) {
      unknown.add(flow.category);
      env.report(
        'warning',
        'unknown-context',
        `Context "${flow.category}" is not recognised; its factors are kept as non-material`,
        where,
      );
    }
    // The factor is per unit of the given flow property; re-express per reference unit if needed.
    const { unit, scale } = env.ref.scaleFor(
      flow,
      refId(obj(f, 'flowProperty')),
      str(obj(f, 'unit'), 'name'),
    );
    const per = scale === 0 ? 1 : scale;
    const loc = obj(f, 'location');
    const known = env.ref.locations.get(refId(loc) ?? '');
    const locName = known?.code ?? known?.name ?? str(loc, 'code') ?? str(loc, 'name');
    const cas = flow.cas;
    factors.push({
      compartment: cls.compartment ?? 'non-material',
      subCompartment: cls.subCompartment,
      substance: flow.name,
      ...(cas !== undefined && { cas }),
      value: value / per,
      unit,
      flow: { uuid: flow.id, context: flow.category },
      ...(locName !== undefined && { location: locName }),
    });
  }
  if (formulas > 0) {
    env.report(
      'info',
      'unsupported-feature',
      `${formulas} characterisation factor formula(s) not imported; the values are used`,
      where,
    );
  }
  if (objs(c, 'parameters').length > 0) {
    env.report(
      'warning',
      'unsupported-feature',
      'Impact category parameters are not imported',
      where,
    );
  }
  return { name, unit: refUnit ?? str(c, 'refUnit') ?? str(c, 'referenceUnitName') ?? '', factors };
}

/**
 * One normalisation-weighting set. openLCA's `normalisationFactor` is the reference value the
 * result is divided by (a per-person-year magnitude); the model stores its inverse, so the value is
 * `1 / normalisationFactor`; zero or missing factors are skipped. The weighting factor
 * is kept as is.
 */
function mapNwSet(
  s: Json,
  byId: ReadonlyMap<string, Json>,
  categoryNames: ReadonlyMap<string, string>,
): NwSet {
  const set = objs(s, 'factors').length > 0 ? s : (byId.get(refId(s) ?? '') ?? s);
  const normalization: NwValue[] = [];
  const weighting: NwValue[] = [];
  for (const f of objs(set, 'factors')) {
    const ref = obj(f, 'impactCategory');
    const category = categoryNames.get(refId(ref) ?? '') ?? str(ref, 'name');
    if (category === undefined) continue;
    const n = num(f, 'normalisationFactor');
    if (n !== undefined && n !== 0) normalization.push({ category, value: 1 / n });
    const w = num(f, 'weightingFactor');
    if (w !== undefined) weighting.push({ category, value: w });
  }
  return {
    name: str(set, 'name') ?? str(s, 'name') ?? 'Normalization-weighting set',
    level: 'impact',
    normalization,
    weighting,
  };
}

/** Maps one olca `ImpactMethod` (its categories are read through `env.loadCategory`). */
export async function mapMethod(m: Json, env: MethodEnv): Promise<Method> {
  const name = str(m, 'name') ?? refId(m) ?? '(unnamed method)';
  const item = `Method "${name}"`;
  const impactCategories: ImpactCategory[] = [];
  const categoryNames = new Map<string, string>();
  for (const r of objs(m, 'impactCategories')) {
    const id = refId(r);
    const c = id === undefined ? undefined : await env.loadCategory(id);
    if (!c) {
      env.report(
        'warning',
        'unresolved-ref',
        `Impact category "${str(r, 'name') ?? id ?? '?'}" is not in the package`,
        item,
      );
      continue;
    }
    const cat = mapCategory(c, str(r, 'refUnit'), env, item);
    categoryNames.set(id ?? '', cat.name);
    impactCategories.push(cat);
  }
  const nwSets = objs(m, 'nwSets').map((s) => mapNwSet(s, env.nwSets, categoryNames));
  const version = str(m, 'version');
  const comment = str(m, 'description');
  const category = categoryPathOf(m);
  const weightingUnit = objs(m, 'nwSets')
    .map((s) => str(env.nwSets.get(refId(s) ?? '') ?? s, 'weightedScoreUnit'))
    .find((u) => u !== undefined);
  return {
    name,
    ...(version !== undefined && { version }),
    ...(comment !== undefined && { comment }),
    ...(category !== '' && { category }),
    useDamage: false,
    useNormalization: nwSets.some((s) => s.normalization.length > 0),
    useWeighting: nwSets.some((s) => s.weighting.length > 0),
    useAddition: false,
    ...(weightingUnit !== undefined && { weightingUnit }),
    impactCategories,
    damageCategories: [],
    nwSets,
  };
}
