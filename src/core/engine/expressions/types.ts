import type { Amount, Parameter } from '../../model';
import type { Sampler } from '../types';

/**
 * Parameters visible at one level: database → project → process.
 * A child scope sees its parent's names; on a clash the child wins. Names are case-insensitive.
 */
export interface ParameterScope {
  /** Value of a parameter visible from this scope, or undefined. */
  lookup(name: string): number | undefined;
  /**
   * Evaluates an amount: a number is returned as is, a string is parsed as an expression over the
   * visible parameters. Throws `ExpressionError` on a syntax error, unknown name or function.
   */
  evaluate(amount: Amount): number;
}

export interface ScopeOptions {
  /** Draws input-parameter values that carry uncertainty (Monte Carlo). */
  readonly sample?: Sampler;
}

/**
 * The factory the engine calls, implemented in `expressions/`:
 * `createScope(parameters, parent?, options?)`. Input parameters take their value (sampled when
 * `options.sample` is given and they have uncertainty); calculated parameters are evaluated in
 * dependency order within the scope. A dependency cycle throws `ExpressionError`.
 * Parameters of other scopes in the list are ignored by the caller's choice: pass only one scope's.
 */
export type CreateScope = (
  parameters: readonly Parameter[],
  parent?: ParameterScope,
  options?: ScopeOptions,
) => ParameterScope;

export class ExpressionError extends Error {
  constructor(
    message: string,
    /** The expression text, when there is one. */
    readonly expression?: string,
  ) {
    super(expression === undefined ? message : `${message} in "${expression}"`);
    this.name = 'ExpressionError';
  }
}
