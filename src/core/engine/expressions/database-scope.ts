import { parameterKey, type Parameter } from '../../model';
import { createScope } from './scope';
import { ExpressionError, type ParameterScope, type ScopeOptions } from './types';

/**
 * The database parameters' scope. They belong to the whole database, so every
 * calculation sees all of them, also those of imports it has nothing to do with. One that can't be
 * used (a name no expression can read, a formula that fails, a cycle) must therefore not stop the
 * others: only looking it up fails, with the reason. Of two parameters with one name the first
 * counts; the database holds one per name, so that happens only in models built in memory.
 */
export function createDatabaseScope(
  parameters: readonly Parameter[],
  options?: ScopeOptions,
): ParameterScope {
  const byName = new Map<string, Parameter>();
  for (const p of parameters) {
    const key = parameterKey(p.name);
    if (!byName.has(key)) byName.set(key, p);
  }
  const all = [...byName.values()];
  try {
    // Without sampling, so a second try doesn't use up draws.
    const scope = createScope(all);
    if (!options?.sample) return scope;
  } catch {
    return partialScope(byName, options);
  }
  return createScope(all, undefined, options);
}

/** The parameters that work, over a parent that says why the others don't. */
function partialScope(
  byName: ReadonlyMap<string, Parameter>,
  options: ScopeOptions | undefined,
): ParameterScope {
  const usable: Parameter[] = [];
  let scope: ParameterScope | undefined;
  let left = [...byName.entries()];
  let reasons = new Map<string, string>();
  for (let before = -1; left.length !== before;) {
    before = left.length;
    reasons = new Map();
    left = left.filter(([key, p]) => {
      try {
        scope = createScope([p], scope);
        usable.push(p);
        return false;
      } catch (e) {
        reasons.set(key, e instanceof Error ? e.message : String(e));
        return true;
      }
    });
  }
  const broken: ParameterScope = {
    lookup: (name) => {
      const key = parameterKey(name);
      const reason = reasons.get(key);
      if (reason === undefined) return undefined;
      throw new ExpressionError(
        `Database parameter '${byName.get(key)!.name}' can't be used: ${reason}`,
      );
    },
    evaluate: (amount) => createScope([]).evaluate(amount),
  };
  return createScope(usable, broken, options);
}
