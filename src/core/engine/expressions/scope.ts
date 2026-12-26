import type { Amount, Parameter } from '../../model';
import { evaluateExpression, parseCached, referencedNames } from './evaluate';
import { FUNCTIONS, invalidNameCharacter, KEYWORDS } from './parse';
import { ExpressionError, type CreateScope, type ParameterScope, type ScopeOptions } from './types';

const PLAIN_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** Builds a scope; see `CreateScope`. Throws `ExpressionError` on any invalid parameter. */
export const createScope: CreateScope = (
  parameters: readonly Parameter[],
  parent?: ParameterScope,
  options?: ScopeOptions,
): ParameterScope => {
  const values = new Map<string, number>();
  const lookup = (name: string): number | undefined => {
    const key = name.toLowerCase();
    return values.get(key) ?? parent?.lookup(key);
  };

  const byName = new Map<string, Parameter>();
  for (const p of parameters) {
    const name = p.name.trim();
    const key = name.toLowerCase();
    // One rule with the editors and the tokenizer (`isParameterName`): a stored name no expression
    // can read (`co₂`, `m²`, CJK) stops the calculation (B14).
    if (name === '') throw new ExpressionError(`Invalid parameter name '${p.name}'`);
    const bad = invalidNameCharacter(name);
    if (bad !== undefined) {
      throw new ExpressionError(
        bad >= '0' && bad <= '9'
          ? `Invalid parameter name '${p.name}': it starts with a digit`
          : `Invalid parameter name '${p.name}': '${bad}' can't be part of a name`,
      );
    }
    if (KEYWORDS.has(key) || Object.hasOwn(FUNCTIONS, key)) {
      throw new ExpressionError(`Parameter name '${p.name}' is a reserved word`);
    }
    if (byName.has(key)) throw new ExpressionError(`Duplicate parameter '${p.name}' in one scope`);
    byName.set(key, p);
  }

  const sample = options?.sample;
  for (const [key, p] of byName) {
    if (p.kind !== 'input') continue;
    const drawn =
      sample && p.uncertainty && p.uncertainty.distribution !== 'undefined'
        ? sample(p.value, p.uncertainty)
        : p.value;
    values.set(key, drawn);
  }

  // Calculated parameters: depth-first in dependency order, tracking the path for cycles.
  const visiting: string[] = [];
  const visit = (key: string): void => {
    if (values.has(key)) return;
    const p = byName.get(key);
    if (p?.kind !== 'calculated') return;
    const at = visiting.indexOf(key);
    if (at >= 0) {
      const cycle = [...visiting.slice(at), key].map((k) => byName.get(k)?.name ?? k);
      throw new ExpressionError(`Parameter cycle ${cycle.join(' → ')}`);
    }
    visiting.push(key);
    const expr = parseCached(p.expression);
    for (const dep of referencedNames(expr)) visit(dep);
    visiting.pop();
    try {
      values.set(key, evaluateExpression(expr, lookup));
    } catch (e) {
      if (e instanceof ExpressionError && e.expression === undefined) {
        throw new ExpressionError(`Parameter '${p.name}': ${e.message}`, p.expression);
      }
      throw e;
    }
  };
  for (const key of byName.keys()) visit(key);

  const evaluate = (amount: Amount): number => {
    if (typeof amount === 'number') {
      if (!Number.isFinite(amount))
        throw new ExpressionError(`Amount is not a finite number (${amount})`);
      return amount;
    }
    const text = amount.trim();
    if (PLAIN_NUMBER.test(text)) return Number(text);
    try {
      return evaluateExpression(parseCached(text), lookup);
    } catch (e) {
      if (e instanceof ExpressionError && e.expression === undefined) {
        throw new ExpressionError(e.message, text);
      }
      throw e;
    }
  };

  return { lookup, evaluate };
};
