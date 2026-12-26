import { describe, expect, it } from 'vitest';
import type { Parameter, Uncertainty } from '../../model';
import {
  createDatabaseScope,
  createScope,
  evaluateExpression,
  ExpressionError,
  invalidNameCharacter,
  isParameterName,
  parseExpression,
  referencedNames,
} from '.';

const calc = (text: string, vars: Record<string, number> = {}): number =>
  evaluateExpression(parseExpression(text), (n) => vars[n]);

const input = (name: string, value: number, uncertainty?: Uncertainty): Parameter => ({
  kind: 'input',
  scope: 'process',
  name,
  value,
  hidden: false,
  ...(uncertainty ? { uncertainty } : {}),
});
const calculated = (name: string, expression: string): Parameter => ({
  kind: 'calculated',
  scope: 'process',
  name,
  expression,
});

describe('precedence and associativity', () => {
  it.each([
    ['1 + 2 * 3', 7],
    ['(1 + 2) * 3', 9],
    ['10 - 4 - 3', 3],
    ['100 / 10 / 5', 2],
    ['2 ^ 3 ^ 2', 512],
    ['-2 ^ 2', -4],
    ['(-2) ^ 2', 4],
    ['2 ^ -1', 0.5],
    ['-3 * -2', 6],
    ['+4 - -1', 5],
    ['2 * 3 ^ 2', 18],
    ['1 + 2 < 4', 1],
    ['1 < 2 < 3', 1],
    ['3 > 2 > 1', 0],
    ['1 or 0 and 0', 1],
    ['not 0 and 0', 0],
    ['not 1 = 2', 1],
    ['not 1 < 2 or 1', 1],
    ['2 * (3 + 4) - 1', 13],
  ])('%s = %s', (text, expected) => {
    expect(calc(text)).toBe(expected);
  });
});

describe('comparisons and logic', () => {
  it.each([
    ['1 = 1', 1],
    ['1 = 2', 0],
    ['1 <> 2', 1],
    ['2 <> 2', 0],
    ['1 < 2', 1],
    ['2 < 2', 0],
    ['2 <= 2', 1],
    ['3 <= 2', 0],
    ['3 > 2', 1],
    ['2 > 2', 0],
    ['2 >= 2', 1],
    ['1 >= 2', 0],
    ['5 and 3', 1],
    ['5 and 0', 0],
    ['0 or 0', 0],
    ['0 or -2', 1],
    ['not 5', 0],
    ['not 0', 1],
    ['not not 7', 1],
  ])('%s gives %s', (text, expected) => {
    expect(calc(text)).toBe(expected);
  });
});

describe('numbers', () => {
  it.each([
    ['12', 12],
    ['1.5', 1.5],
    ['.5', 0.5],
    ['5.', 5],
    ['1e-3', 0.001],
    ['1E+3', 1000],
    ['2.5e2', 250],
    ['  7  ', 7],
  ])('%s', (text, expected) => {
    expect(calc(text)).toBeCloseTo(expected, 12);
  });

  it('does not treat a trailing e without digits as an exponent', () => {
    expect(() => parseExpression('2e')).toThrow(ExpressionError);
  });
});

describe('functions', () => {
  it('evaluates every function', () => {
    expect(calc('if(1, 10, 20)')).toBe(10);
    expect(calc('if(0, 10, 20)')).toBe(20);
    expect(calc('if(2 > 1, 3, 4)')).toBe(3);
    expect(calc('min(3, 1, 2)')).toBe(1);
    expect(calc('min(4)')).toBe(4);
    expect(calc('max(3, 1, 2)')).toBe(3);
    expect(calc('abs(-2.5)')).toBe(2.5);
    expect(calc('sqrt(16)')).toBe(4);
    expect(calc('exp(0)')).toBe(1);
    expect(calc('ln(1)')).toBe(0);
    expect(calc('ln(exp(2))')).toBeCloseTo(2, 12);
    expect(calc('log(1000)')).toBeCloseTo(3, 12);
  });

  it('evaluates only the chosen branch of if', () => {
    expect(calc('if(1, 5, 1 / 0)')).toBe(5);
    expect(calc('if(0, 1 / 0, 6)')).toBe(6);
    expect(calc('if(1, 5, unknown_name)')).toBe(5);
    expect(() => calc('if(0, 5, 1 / 0)')).toThrow(/Division by zero/);
  });

  it('nests calls and expressions', () => {
    expect(calc('max(1, min(5, 2 + 2) * 2)')).toBe(8);
  });
});

describe('case-insensitivity', () => {
  it('ignores case of names, functions and keywords', () => {
    expect(calc('MAX(Alpha, bETA)', { alpha: 2, beta: 3 })).toBe(3);
    expect(calc('1 AND NOT 0 Or 0')).toBe(1);
    expect(calc('IF(Alpha, 1, 2)', { alpha: 0 })).toBe(2);
  });

  it('accepts underscores and digits in names', () => {
    expect(calc('_a1 + b_2', { _a1: 1, b_2: 2 })).toBe(3);
  });
});

describe('errors', () => {
  it('reports syntax errors with position and the text', () => {
    try {
      parseExpression('1 + * 2');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ExpressionError);
      expect((e as ExpressionError).message).toMatch(/Unexpected '\*' at position 5/);
      expect((e as ExpressionError).expression).toBe('1 + * 2');
    }
    expect(() => parseExpression('')).toThrow(/end of expression at position 1/);
    expect(() => parseExpression('(1 + 2')).toThrow(/Expected '\)'.* position 7/);
    expect(() => parseExpression('1 2')).toThrow(/Unexpected number at position 3/);
    expect(() => parseExpression('1 + #')).toThrow(/Unexpected character '#' at position 5/);
    expect(() => parseExpression('and 1')).toThrow(/keyword 'and'/);
    expect(() => parseExpression('1 + ')).toThrow(ExpressionError);
  });

  it('reports unknown names, unknown functions and wrong arity', () => {
    expect(() => calc('x + 1')).toThrow(/Unknown parameter 'x'/);
    expect(() => parseExpression('foo(1)')).toThrow(/Unknown function 'foo'/);
    expect(() => parseExpression('if(1, 2)')).toThrow(/'if' takes 3 argument/);
    expect(() => parseExpression('abs()')).toThrow(/'abs' takes 1 argument/);
    expect(() => parseExpression('abs(1, 2)')).toThrow(/'abs' takes 1 argument/);
    expect(() => parseExpression('max()')).toThrow(/at least 1/);
  });

  it('rejects division by zero and invalid math', () => {
    expect(() => calc('1 / 0')).toThrow(/Division by zero/);
    expect(() => calc('1 / (2 - 2)')).toThrow(/Division by zero/);
    expect(() => calc('sqrt(-1)')).toThrow(/sqrt/);
    expect(() => calc('ln(0)')).toThrow(/ln/);
    expect(() => calc('log(-5)')).toThrow(/log/);
    expect(() => calc('(-8) ^ 0.5')).toThrow(/non-finite/);
    expect(() => calc('10 ^ 400')).toThrow(/non-finite/);
    expect(() => calc('exp(1000)')).toThrow(/non-finite/);
  });
});

describe('referencedNames', () => {
  it('lists lower-cased unique names, not functions', () => {
    expect(referencedNames(parseExpression('Max(A, b) + a * if(C, 1, B)'))).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(referencedNames(parseExpression('1 + 2'))).toEqual([]);
  });
});

describe('parameter names', () => {
  it.each(['co2_share', '_x1', 'é_rate', 'Δt', 'Fläche', 'x'])(
    'accepts %s, and an expression can use it',
    (name) => {
      expect(isParameterName(name)).toBe(true);
      expect(createScope([input(name, 3)]).evaluate(`${name} * 2`)).toBe(6);
    },
  );

  it.each(['co₂_share', 'area_m²', '面积', '1abc', 'a b', 'a-b', '', 'min', 'and', 'x𐐀'])(
    'refuses %j',
    (name) => {
      expect(isParameterName(name)).toBe(false);
    },
  );

  it('names the first character an expression cannot read', () => {
    expect(invalidNameCharacter('co₂_share')).toBe('₂');
    expect(invalidNameCharacter('area_m²')).toBe('²');
    expect(invalidNameCharacter('1abc')).toBe('1');
    expect(invalidNameCharacter('x𐐀')).toBe('𐐀'); // whole character, not half a surrogate pair
    expect(invalidNameCharacter('a1_b')).toBeUndefined();
  });

  it('agrees with the tokenizer for every character, first and later in a name', () => {
    const readsAsName = (text: string): boolean => {
      try {
        const e = parseExpression(text);
        return e.type === 'name' && e.name === text.toLowerCase();
      } catch {
        return false;
      }
    };
    const disagree: string[] = [];
    for (let code = 0x21; code <= 0xffff; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue; // lone surrogates
      const c = String.fromCharCode(code);
      for (const name of [`a${c}`, `${c}a`]) {
        if (isParameterName(name) !== readsAsName(name)) disagree.push(name);
      }
    }
    expect(disagree).toEqual([]);
  });

  // The engine keeps the editors' rule (one rule everywhere).
  it.each([
    ['co₂_share', '₂'],
    ['area_m²', '²'],
    ['面积', '面'],
  ])('the engine refuses a stored %s, naming %s, even when no expression uses it', (name, c) => {
    expect(() => createScope([input(name, 1)])).toThrow(
      `Invalid parameter name '${name}': '${c}' can't be part of a name`,
    );
  });

  // The editors refuse these too, but expressions read them, so imported models keep them.
  it.each(['é_rate', '_x1'])('the engine still calculates with %s', (name) => {
    expect(createScope([input(name, 4)]).evaluate(`${name} * 2`)).toBe(8);
  });

  it('a stored name with a leading digit is refused with its own message', () => {
    expect(() => createScope([input('1abc', 1)])).toThrow(
      "Invalid parameter name '1abc': it starts with a digit",
    );
  });
});

describe('createScope', () => {
  it('holds input parameters and is case-insensitive', () => {
    const scope = createScope([input('Mass', 4)]);
    expect(scope.lookup('mass')).toBe(4);
    expect(scope.lookup('MASS')).toBe(4);
    expect(scope.lookup('other')).toBeUndefined();
  });

  it('evaluates calculated parameters declared out of order', () => {
    const scope = createScope([
      calculated('c', 'b * 2'),
      calculated('b', 'a + 1'),
      input('a', 3),
      calculated('d', 'C + B + A'),
    ]);
    expect(scope.lookup('b')).toBe(4);
    expect(scope.lookup('c')).toBe(8);
    expect(scope.lookup('d')).toBe(15);
  });

  it('chains database → project → process with child overrides', () => {
    const database = createScope([input('rate', 1), input('base', 10)]);
    const project = createScope([input('rate', 2), calculated('scaled', 'rate * base')], database);
    const processScope = createScope(
      [input('rate', 5), calculated('own', 'rate + scaled')],
      project,
    );
    expect(database.lookup('rate')).toBe(1);
    expect(project.lookup('rate')).toBe(2);
    expect(project.lookup('scaled')).toBe(20);
    expect(processScope.lookup('rate')).toBe(5);
    expect(processScope.lookup('base')).toBe(10);
    expect(processScope.lookup('scaled')).toBe(20);
    expect(processScope.lookup('own')).toBe(25);
  });

  it('detects cycles and names them', () => {
    expect(() => createScope([calculated('a', 'b + 1'), calculated('b', 'a + 1')])).toThrow(
      /cycle a → b → a/,
    );
    expect(() => createScope([calculated('x', 'x + 1')])).toThrow(/cycle x → x/);
    expect(() =>
      createScope([calculated('p', 'q'), calculated('q', 'r'), calculated('r', 'q')]),
    ).toThrow(/cycle q → r → q/);
  });

  it('a database parameter that fails stops only what uses it', () => {
    const scope = createDatabaseScope([
      calculated('late', 'grid * 2'), // defined before the one it uses
      input('grid', 2),
      input('co₂', 1),
      calculated('bad', 'grid / 0'),
      calculated('worse', 'bad + 1'),
      calculated('x', 'y'),
      calculated('y', 'x'),
      input('GRID', 9), // the first of a name counts
    ]);
    expect(scope.evaluate('grid + late')).toBe(6);
    expect(() => scope.evaluate('bad')).toThrow(
      /Database parameter 'bad' can't be used: Parameter 'bad': Division by zero/,
    );
    expect(() => scope.evaluate('worse')).toThrow(/Database parameter 'worse' can't be used/);
    expect(() => scope.evaluate('x')).toThrow(/Database parameter 'x' can't be used/);
    expect(() => scope.evaluate('nowhere')).toThrow(/Unknown parameter 'nowhere'/);
    // A project parameter of the same name hides it, as it hides a working one.
    expect(createScope([input('bad', 3)], scope).evaluate('bad + grid')).toBe(5);
  });

  it('draws the database parameters once per sample, broken ones aside', () => {
    const uncertain = input('u', 1, { distribution: 'uniform', min: 0, max: 2 });
    for (const extra of [[], [calculated('bad', '1 / 0')]]) {
      let draws = 0;
      const scope = createDatabaseScope([uncertain, ...extra], { sample: () => 10 + draws++ });
      expect(scope.lookup('u')).toBe(10);
      expect(draws).toBe(1);
    }
  });

  it('rejects duplicate names within a scope, ignoring case', () => {
    expect(() => createScope([input('a', 1), input('A', 2)])).toThrow(/Duplicate parameter 'A'/);
  });

  it('rejects reserved and invalid names', () => {
    expect(() => createScope([input('And', 1)])).toThrow(/reserved/);
    expect(() => createScope([input('MIN', 1)])).toThrow(/reserved/);
    expect(() => createScope([input('if', 1)])).toThrow(/reserved/);
    expect(() => createScope([input('1abc', 1)])).toThrow(/Invalid parameter name/);
    expect(() => createScope([input('a b', 1)])).toThrow(/Invalid parameter name/);
  });

  it('throws evaluation errors of calculated parameters', () => {
    expect(() => createScope([calculated('a', '1 / 0')])).toThrow(
      /Parameter 'a': Division by zero/,
    );
    expect(() => createScope([calculated('a', 'missing + 1')])).toThrow(
      /Unknown parameter 'missing'/,
    );
    expect(() => createScope([calculated('a', '1 +')])).toThrow(ExpressionError);
  });

  describe('sampler', () => {
    const lognormal: Uncertainty = { distribution: 'lognormal', sd2: 1.2 };
    const undef: Uncertainty = { distribution: 'undefined' };

    it('applies only to inputs with a defined uncertainty', () => {
      const calls: number[] = [];
      const scope = createScope(
        [
          input('u', 10, lognormal),
          input('plain', 10),
          input('flat', 10, undef),
          calculated('derived', 'u + plain'),
        ],
        undefined,
        {
          sample: (value, uncertainty) => {
            expect(uncertainty).toBe(lognormal);
            calls.push(value);
            return value * 2;
          },
        },
      );
      expect(calls).toEqual([10]);
      expect(scope.lookup('u')).toBe(20);
      expect(scope.lookup('plain')).toBe(10);
      expect(scope.lookup('flat')).toBe(10);
      expect(scope.lookup('derived')).toBe(30);
    });

    it('is not used without options', () => {
      expect(createScope([input('u', 10, lognormal)]).lookup('u')).toBe(10);
    });
  });

  describe('evaluate', () => {
    const scope = createScope([input('n', 4), calculated('m', 'n * 2')]);

    it('returns numbers as is, without sampling', () => {
      const sampled = createScope([], undefined, { sample: () => 99 });
      expect(scope.evaluate(0.25)).toBe(0.25);
      expect(sampled.evaluate(3)).toBe(3);
    });

    it('parses plain numeric strings', () => {
      expect(scope.evaluate('0.5')).toBe(0.5);
      expect(scope.evaluate('  -1.5e2 ')).toBe(-150);
      expect(scope.evaluate('.25')).toBe(0.25);
    });

    it('evaluates expressions over the scope', () => {
      expect(scope.evaluate('n + m')).toBe(12);
      expect(scope.evaluate(' N * 2 ')).toBe(8);
      expect(scope.evaluate('if(n > 3, 1, 0)')).toBe(1);
    });

    it('throws ExpressionError with the text', () => {
      expect(() => scope.evaluate('zzz * 2')).toThrow(/Unknown parameter 'zzz' in "zzz \* 2"/);
      expect(() => scope.evaluate('2 +')).toThrow(ExpressionError);
      expect(() => scope.evaluate('')).toThrow(ExpressionError);
      expect(() => scope.evaluate('n / 0')).toThrow(/Division by zero/);
    });

    it('uses parent parameters', () => {
      const child = createScope([], scope);
      expect(child.evaluate('m + 1')).toBe(9);
    });
  });
});
