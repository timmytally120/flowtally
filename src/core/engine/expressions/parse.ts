import { ExpressionError } from './types';

/** Expression syntax tree. Names are stored lower-cased. */
export type Expr =
  | { readonly type: 'num'; readonly value: number }
  | { readonly type: 'name'; readonly name: string }
  | { readonly type: 'unary'; readonly op: 'neg' | 'pos' | 'not'; readonly arg: Expr }
  | { readonly type: 'binary'; readonly op: BinaryOp; readonly left: Expr; readonly right: Expr }
  | { readonly type: 'call'; readonly fn: string; readonly args: readonly Expr[] };

export type BinaryOp =
  'or' | 'and' | '=' | '<>' | '<' | '<=' | '>' | '>=' | '+' | '-' | '*' | '/' | '^';

/**
 * Binding powers, lowest to highest. The precedence table lives only here. `left` is the power an
 * infix operator needs from the expression on its left; `right` the minimum power of its right
 * operand. Left-associative operators have right = left + 1, right-associative ones right = left.
 */
const INFIX: Readonly<Record<BinaryOp, { left: number; right: number }>> = {
  or: { left: 10, right: 11 },
  and: { left: 20, right: 21 },
  '=': { left: 40, right: 41 },
  '<>': { left: 40, right: 41 },
  '<': { left: 40, right: 41 },
  '<=': { left: 40, right: 41 },
  '>': { left: 40, right: 41 },
  '>=': { left: 40, right: 41 },
  '+': { left: 50, right: 51 },
  '-': { left: 50, right: 51 },
  '*': { left: 60, right: 61 },
  '/': { left: 60, right: 61 },
  '^': { left: 80, right: 80 },
};
/** Operand power of prefix `not` (looser than comparisons) and of unary +/- (tighter than `*`, looser than `^`). */
const NOT_POWER = 30;
const SIGN_POWER = 70;

/** Function names with their arity: [min, max] arguments. */
export const FUNCTIONS: Readonly<Record<string, readonly [number, number]>> = {
  if: [3, 3],
  min: [1, Infinity],
  max: [1, Infinity],
  abs: [1, 1],
  sqrt: [1, 1],
  exp: [1, 1],
  ln: [1, 1],
  log: [1, 1],
};
export const KEYWORDS: ReadonlySet<string> = new Set(['and', 'or', 'not']);

type Token =
  | { readonly kind: 'num'; readonly value: number; readonly pos: number }
  | { readonly kind: 'name'; readonly text: string; readonly pos: number }
  | { readonly kind: 'op'; readonly text: string; readonly pos: number }
  | { readonly kind: 'end'; readonly pos: number };

const isDigit = (c: string | undefined): boolean => c !== undefined && c >= '0' && c <= '9';
const isNameStart = (c: string | undefined): boolean =>
  c !== undefined && (c === '_' || c.toLowerCase() !== c.toUpperCase());

/**
 * The first character of `name` that an expression can't read as part of a name, or undefined.
 * A name is `_` or a letter with upper and lower case (A-Z, accented, Greek, ...), then such
 * letters, digits 0-9 or `_`; a leading digit counts as invalid. This is the tokenizer's own
 * rule, so a name without such a character reads back as one name token.
 */
export function invalidNameCharacter(name: string): string | undefined {
  for (let i = 0; i < name.length; i++) {
    const c = name[i];
    if (isNameStart(c) || (i > 0 && isDigit(c))) continue;
    return String.fromCodePoint(name.codePointAt(i) as number);
  }
  return undefined;
}

/** True when `name` can be defined and used in expressions: readable as one name, not reserved. */
export function isParameterName(name: string): boolean {
  const key = name.toLowerCase();
  return (
    name !== '' &&
    invalidNameCharacter(name) === undefined &&
    !KEYWORDS.has(key) &&
    !Object.hasOwn(FUNCTIONS, key)
  );
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (/\s/.test(c)) {
      i++;
    } else if (isDigit(c) || (c === '.' && isDigit(text[i + 1]))) {
      const start = i;
      while (isDigit(text[i])) i++;
      if (text[i] === '.') {
        i++;
        while (isDigit(text[i])) i++;
      }
      if (text[i] === 'e' || text[i] === 'E') {
        let j = i + 1;
        if (text[j] === '+' || text[j] === '-') j++;
        if (isDigit(text[j])) {
          while (isDigit(text[j])) j++;
          i = j;
        }
      }
      tokens.push({ kind: 'num', value: Number(text.slice(start, i)), pos: start });
    } else if (isNameStart(c)) {
      const start = i;
      while (isNameStart(text[i]) || isDigit(text[i])) i++;
      tokens.push({ kind: 'name', text: text.slice(start, i).toLowerCase(), pos: start });
    } else {
      const two = text.slice(i, i + 2);
      if (two === '<>' || two === '<=' || two === '>=') {
        tokens.push({ kind: 'op', text: two, pos: i });
        i += 2;
      } else if ('+-*/^=<>(),'.includes(c)) {
        tokens.push({ kind: 'op', text: c, pos: i });
        i++;
      } else {
        throw new ExpressionError(`Unexpected character '${c}' at position ${i + 1}`, text);
      }
    }
  }
  tokens.push({ kind: 'end', pos: text.length });
  return tokens;
}

/** Parses an expression. Throws `ExpressionError` (with the text) on a syntax error. */
export function parseExpression(text: string): Expr {
  const tokens = tokenize(text);
  let at = 0;
  const peek = (): Token => tokens[at] as Token;
  const fail = (message: string, token: Token): never => {
    throw new ExpressionError(`${message} at position ${token.pos + 1}`, text);
  };
  const describe = (t: Token): string =>
    t.kind === 'end' ? 'end of expression' : t.kind === 'num' ? 'number' : `'${t.text}'`;
  const isOp = (t: Token, s: string): boolean => t.kind === 'op' && t.text === s;
  const expectOp = (s: string): void => {
    const t = peek();
    if (!isOp(t, s)) fail(`Expected '${s}' but found ${describe(t)}`, t);
    at++;
  };

  const infixOf = (t: Token): BinaryOp | undefined => {
    if ((t.kind === 'op' || t.kind === 'name') && Object.hasOwn(INFIX, t.text)) {
      return t.text as BinaryOp;
    }
    return undefined;
  };

  const parseCall = (nameTok: Token & { kind: 'name' }): Expr => {
    const range = Object.hasOwn(FUNCTIONS, nameTok.text) ? FUNCTIONS[nameTok.text] : undefined;
    if (range === undefined) return fail(`Unknown function '${nameTok.text}'`, nameTok);
    at++; // '('
    const args: Expr[] = [];
    if (!isOp(peek(), ')')) {
      for (;;) {
        args.push(parseBp(0));
        if (isOp(peek(), ',')) at++;
        else break;
      }
    }
    expectOp(')');
    const [lo, hi] = range;
    if (args.length < lo || args.length > hi) {
      const want = lo === hi ? `${lo}` : hi === Infinity ? `at least ${lo}` : `${lo} to ${hi}`;
      fail(`Function '${nameTok.text}' takes ${want} argument(s), got ${args.length}`, nameTok);
    }
    return { type: 'call', fn: nameTok.text, args };
  };

  const parsePrefix = (): Expr => {
    const t = peek();
    if (t.kind === 'num') {
      at++;
      return { type: 'num', value: t.value };
    }
    if (t.kind === 'name') {
      if (t.text === 'not') {
        at++;
        return { type: 'unary', op: 'not', arg: parseBp(NOT_POWER) };
      }
      if (KEYWORDS.has(t.text)) return fail(`Unexpected keyword '${t.text}'`, t);
      at++;
      if (isOp(peek(), '(')) return parseCall(t);
      return { type: 'name', name: t.text };
    }
    if (t.kind === 'op') {
      if (t.text === '(') {
        at++;
        const inner = parseBp(0);
        expectOp(')');
        return inner;
      }
      if (t.text === '-' || t.text === '+') {
        at++;
        return { type: 'unary', op: t.text === '-' ? 'neg' : 'pos', arg: parseBp(SIGN_POWER) };
      }
    }
    return fail(`Unexpected ${describe(t)}`, t);
  };

  function parseBp(minPower: number): Expr {
    let left = parsePrefix();
    for (;;) {
      const op = infixOf(peek());
      if (op === undefined) break;
      const power = INFIX[op];
      if (power.left < minPower) break;
      at++;
      left = { type: 'binary', op, left, right: parseBp(power.right) };
    }
    return left;
  }

  const result = parseBp(0);
  const rest = peek();
  if (rest.kind !== 'end') fail(`Unexpected ${describe(rest)}`, rest);
  return result;
}
