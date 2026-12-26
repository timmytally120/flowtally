import { parseExpression, type Expr } from './parse';
import { ExpressionError } from './types';

const CACHE_LIMIT = 10_000;
const cache = new Map<string, Expr>();

/** Parses with a bounded cache (oldest entries are dropped first). */
export function parseCached(text: string): Expr {
  const hit = cache.get(text);
  if (hit) return hit;
  const expr = parseExpression(text);
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(text, expr);
  return expr;
}

/** Lower-cased unique parameter names used by an expression, in order of first use. */
export function referencedNames(expr: Expr): string[] {
  const names = new Set<string>();
  const walk = (e: Expr): void => {
    switch (e.type) {
      case 'name':
        names.add(e.name);
        break;
      case 'unary':
        walk(e.arg);
        break;
      case 'binary':
        walk(e.left);
        walk(e.right);
        break;
      case 'call':
        e.args.forEach(walk);
        break;
      case 'num':
        break;
    }
  };
  walk(expr);
  return [...names];
}

/**
 * Evaluates an expression. `lookup` returns a parameter value by lower-cased name.
 * Throws `ExpressionError` on an unknown name, division by zero, invalid input to
 * `sqrt`/`ln`/`log`, or any non-finite result.
 */
export function evaluateExpression(
  expr: Expr,
  lookup: (name: string) => number | undefined,
): number {
  const fail = (message: string): never => {
    throw new ExpressionError(message);
  };
  const finite = (n: number, what: string): number =>
    Number.isFinite(n) ? n : fail(`${what} gives a non-finite result`);

  const ev = (e: Expr): number => {
    switch (e.type) {
      case 'num':
        return finite(e.value, 'Number');
      case 'name': {
        const v = lookup(e.name);
        if (v === undefined) return fail(`Unknown parameter '${e.name}'`);
        return v;
      }
      case 'unary': {
        const a = ev(e.arg);
        if (e.op === 'neg') return -a;
        if (e.op === 'pos') return a;
        return a === 0 ? 1 : 0;
      }
      case 'binary':
        return binary(e.op, e.left, e.right);
      case 'call':
        return call(e.fn, e.args);
    }
  };

  const binary = (op: string, l: Expr, r: Expr): number => {
    if (op === 'and') return ev(l) !== 0 && ev(r) !== 0 ? 1 : 0;
    if (op === 'or') return ev(l) !== 0 || ev(r) !== 0 ? 1 : 0;
    const a = ev(l);
    const b = ev(r);
    switch (op) {
      case '+':
        return finite(a + b, `${a} + ${b}`);
      case '-':
        return finite(a - b, `${a} - ${b}`);
      case '*':
        return finite(a * b, `${a} * ${b}`);
      case '/':
        if (b === 0) return fail('Division by zero');
        return finite(a / b, `${a} / ${b}`);
      case '^':
        return finite(Math.pow(a, b), `${a} ^ ${b}`);
      case '=':
        return a === b ? 1 : 0;
      case '<>':
        return a !== b ? 1 : 0;
      case '<':
        return a < b ? 1 : 0;
      case '<=':
        return a <= b ? 1 : 0;
      case '>':
        return a > b ? 1 : 0;
      default:
        return a >= b ? 1 : 0;
    }
  };

  const call = (fn: string, args: readonly Expr[]): number => {
    const first = args[0] as Expr;
    if (fn === 'if') {
      // Only the chosen branch is evaluated.
      return ev(first) !== 0 ? ev(args[1] as Expr) : ev(args[2] as Expr);
    }
    const values = args.map(ev);
    const x = values[0] as number;
    switch (fn) {
      case 'min':
        return Math.min(...values);
      case 'max':
        return Math.max(...values);
      case 'abs':
        return Math.abs(x);
      case 'sqrt':
        return x < 0 ? fail(`sqrt of negative number ${x}`) : Math.sqrt(x);
      case 'exp':
        return finite(Math.exp(x), `exp(${x})`);
      case 'ln':
        return x <= 0 ? fail(`ln of non-positive number ${x}`) : Math.log(x);
      case 'log':
        return x <= 0 ? fail(`log of non-positive number ${x}`) : Math.log10(x);
      default:
        return fail(`Unknown function '${fn}'`);
    }
  };

  return ev(expr);
}
