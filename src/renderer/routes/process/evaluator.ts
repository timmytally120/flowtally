import { createDatabaseScope, createScope } from '../../../core/engine/expressions';
import type { Amount, Parameter } from '../../../core/model';

/**
 * An amount evaluator that mirrors the engine's scopes (database, project, process), for the
 * allocation and remaining-waste sums. Returns undefined for anything that can't be evaluated.
 */
export function makeEvaluator(
  fileParameters: readonly Parameter[],
  processParameters: readonly Parameter[] = [],
): (amount: Amount) => number | undefined {
  try {
    const db = createDatabaseScope(fileParameters.filter((p) => p.scope === 'database'));
    const project = createScope(
      fileParameters.filter((p) => p.scope !== 'database'),
      db,
    );
    const scope = createScope(processParameters, project);
    return (a) => {
      try {
        return scope.evaluate(a);
      } catch {
        return undefined;
      }
    };
  } catch {
    return (a) => (typeof a === 'number' ? a : undefined);
  }
}
