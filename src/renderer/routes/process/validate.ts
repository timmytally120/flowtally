import { invalidNameCharacter, referencedNames } from '../../../core/engine/expressions';
import { parseCached } from '../../../core/engine/expressions/evaluate';
import { FUNCTIONS, KEYWORDS } from '../../../core/engine/expressions/parse';
import {
  isHundredPercent,
  parameterKey,
  type Amount,
  type Parameter,
  type Process,
  type Uncertainty,
} from '../../../core/model';
import { isWasteCategoryType, isWasteScenario } from './sections';

export interface FieldError {
  /**
   * Dotted path such as `technosphere.2.amount` (flat array index) or `name`; `products.sum` and
   * `wasteFractions.sum` are a section's total, which no single row is to blame for.
   */
  path: string;
  message: string;
}

export interface ValidateOptions {
  /** Evaluates an amount for the allocation and remaining-waste sums; undefined when it can't. */
  evaluate?: (amount: Amount) => number | undefined;
  /**
   * Whether the Units table has a unit (exact name, as the engine looks it up); leave it out
   * until the table has loaded. A unit it lacks can't be calculated.
   */
  knownUnit?: (unit: string) => boolean;
}

const PLAIN_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

export type NameSet = ReadonlySet<string>;

export function nameSet(params: readonly Parameter[]): Set<string> {
  return new Set(params.map((p) => parameterKey(p.name)));
}

export function union(...sets: NameSet[]): Set<string> {
  return new Set(sets.flatMap((s) => [...s]));
}

/** Validates an amount: a number, or an expression over `known` (lower-cased) parameter names. */
export function checkAmount(amount: Amount, known: NameSet): string | undefined {
  if (typeof amount === 'number') return Number.isFinite(amount) ? undefined : 'Enter a number';
  const text = amount.trim();
  if (text === '') return 'Enter an amount';
  if (PLAIN_NUMBER.test(text)) return undefined;
  try {
    const unknown = referencedNames(parseCached(text)).filter((n) => !known.has(n));
    if (unknown.length > 0) return `Unknown parameter '${unknown.join("', '")}'`;
  } catch (e) {
    return e instanceof Error ? e.message : 'Invalid expression';
  }
  return undefined;
}

const finite = (n: number | undefined): n is number => n !== undefined && Number.isFinite(n);

export function validateUncertainty(u: Uncertainty | undefined, path: string): FieldError[] {
  if (!u || u.distribution === 'undefined') return [];
  const at = `${path}.uncertainty`;
  switch (u.distribution) {
    case 'lognormal':
      if (!finite(u.sd2)) return [{ path: `${at}.sd2`, message: 'Enter SD²' }];
      return u.sd2 < 1 ? [{ path: `${at}.sd2`, message: 'SD² must be at least 1' }] : [];
    case 'normal':
      if (!finite(u.sd2)) return [{ path: `${at}.sd2`, message: 'Enter 2·SD' }];
      return u.sd2 < 0 ? [{ path: `${at}.sd2`, message: '2·SD cannot be negative' }] : [];
    default: {
      const out: FieldError[] = [];
      if (!finite(u.min)) out.push({ path: `${at}.min`, message: 'Enter a minimum' });
      if (!finite(u.max)) out.push({ path: `${at}.max`, message: 'Enter a maximum' });
      if (out.length === 0 && u.min! > u.max!) {
        out.push({ path: `${at}.min`, message: 'Minimum is above the maximum' });
      }
      return out;
    }
  }
}

function required(path: string, value: string, label: string): FieldError[] {
  return value.trim() === '' ? [{ path, message: `${label} is required` }] : [];
}

function unitError(
  path: string,
  unit: string,
  knownUnit: ((unit: string) => boolean) | undefined,
): FieldError[] {
  const missing = required(path, unit, 'Unit');
  if (missing.length > 0) return missing;
  return knownUnit && !knownUnit(unit)
    ? [{ path, message: 'Unknown unit; pick one from the list' }]
    : [];
}

function amountError(path: string, amount: Amount, known: NameSet): FieldError[] {
  const m = checkAmount(amount, known);
  return m ? [{ path, message: m }] : [];
}

/** The sum of the amounts, or undefined when one can't be evaluated. */
export function sumOf(
  amounts: readonly Amount[],
  evaluate?: (a: Amount) => number | undefined,
): number | undefined {
  let sum = 0;
  for (const a of amounts) {
    const v =
      typeof a === 'number'
        ? a
        : (evaluate?.(a) ?? (PLAIN_NUMBER.test(a.trim()) ? Number(a) : undefined));
    if (!finite(v)) return undefined;
    sum += v;
  }
  return sum;
}

/**
 * Checks the parameters of one scope. Names must be valid and unique (case-insensitive); calculated
 * expressions may use names of this scope or `outer`; calculated parameters must not form a cycle.
 * Paths index the full `params` list.
 */
export function validateParameterList(
  params: readonly Parameter[],
  prefix: string,
  outer: NameSet,
): FieldError[] {
  const errors: FieldError[] = [];
  const own = new Map<string, number>();
  params.forEach((p, i) => {
    const name = p.name.trim();
    const key = name.toLowerCase();
    const at = `${prefix}.${i}`;
    // Checked as typed (not lower-cased): that is the text an expression's tokenizer reads.
    const bad = invalidNameCharacter(name);
    if (key === '') errors.push({ path: `${at}.name`, message: 'Name is required' });
    else if (bad !== undefined)
      errors.push({
        path: `${at}.name`,
        message:
          bad >= '0' && bad <= '9' // a digit is invalid only as the first character
            ? 'Start with a letter or _'
            : `'${bad}' can't be used in a name. Use letters, digits 0–9 and _`,
      });
    else if (KEYWORDS.has(key) || Object.hasOwn(FUNCTIONS, key))
      errors.push({ path: `${at}.name`, message: `'${p.name.trim()}' is a reserved word` });
    else if (own.has(key)) errors.push({ path: `${at}.name`, message: 'Name is already used' });
    if (key !== '' && !own.has(key)) own.set(key, i);
  });

  const known = union(outer, new Set(own.keys()));
  const deps = new Map<string, string[]>();
  params.forEach((p, i) => {
    const at = `${prefix}.${i}`;
    if (p.kind === 'input') {
      if (!Number.isFinite(p.value))
        errors.push({ path: `${at}.value`, message: 'Enter a number' });
      errors.push(...validateUncertainty(p.uncertainty, at));
      return;
    }
    const text = p.expression.trim();
    if (text === '') {
      errors.push({ path: `${at}.expression`, message: 'Enter an expression' });
      return;
    }
    try {
      const names = referencedNames(parseCached(text));
      const unknown = names.filter((n) => !known.has(n));
      if (unknown.length > 0) {
        errors.push({
          path: `${at}.expression`,
          message: `Unknown parameter '${unknown.join("', '")}'`,
        });
      }
      deps.set(p.name.trim().toLowerCase(), names);
    } catch (e) {
      errors.push({
        path: `${at}.expression`,
        message: e instanceof Error ? e.message : 'Invalid expression',
      });
    }
  });

  // Cycles among the calculated parameters of this scope.
  const state = new Map<string, 1 | 2>();
  const reported = new Set<string>();
  const visit = (key: string, trail: string[]): void => {
    const s = state.get(key);
    if (s === 2) return;
    if (s === 1) {
      const loop = [...trail.slice(trail.indexOf(key)), key];
      const i = own.get(key);
      if (i !== undefined && !reported.has(key)) {
        reported.add(key);
        errors.push({ path: `${prefix}.${i}.expression`, message: `Cycle: ${loop.join(' → ')}` });
      }
      return;
    }
    state.set(key, 1);
    for (const d of deps.get(key) ?? []) if (deps.has(d)) visit(d, [...trail, key]);
    state.set(key, 2);
  };
  for (const key of deps.keys()) visit(key, []);
  return errors;
}

/** Validates a whole process. `outerNames` are the lower-cased file-level parameter names. */
export function validateProcess(
  process: Process,
  outerNames: NameSet,
  options: ValidateOptions = {},
): FieldError[] {
  const errors: FieldError[] = [];
  const known = union(outerNames, nameSet(process.parameters));
  errors.push(...required('name', process.name, 'Name'));

  process.products.forEach((p, i) => {
    const at = `products.${i}`;
    errors.push(...required(`${at}.name`, p.name, 'Name'));
    errors.push(...unitError(`${at}.unit`, p.unit, options.knownUnit));
    errors.push(...amountError(`${at}.amount`, p.amount, known));
    const a = amountError(`${at}.allocation`, p.allocation, known);
    errors.push(...a);
    if (a.length === 0) {
      const v = sumOf([p.allocation], options.evaluate);
      if (v !== undefined && (v < 0 || v > 100)) {
        errors.push({ path: `${at}.allocation`, message: 'Allocation must be between 0 and 100' });
      }
    }
  });
  // The products' allocation, even a single one's, must add up to 100 % (B16).
  if (process.products.length > 0) {
    const sum = sumOf(
      process.products.map((p) => p.allocation),
      options.evaluate,
    );
    if (sum !== undefined && !isHundredPercent(sum)) {
      errors.push({
        path: 'products.sum',
        message: `Allocation adds up to ${round(sum)} %, not 100 %`,
      });
    }
  }

  if (isWasteCategoryType(process.categoryType)) {
    const w = process.wasteOutput;
    if (!w) errors.push({ path: 'wasteOutput.name', message: 'Add the waste output' });
    else {
      errors.push(...required('wasteOutput.name', w.name, 'Name'));
      errors.push(...unitError('wasteOutput.unit', w.unit, options.knownUnit));
      errors.push(...amountError('wasteOutput.amount', w.amount, known));
    }
  }

  process.technosphere.forEach((t, i) => {
    const at = `technosphere.${i}`;
    errors.push(...required(`${at}.name`, t.name, 'Name'));
    errors.push(...unitError(`${at}.unit`, t.unit, options.knownUnit));
    errors.push(...amountError(`${at}.amount`, t.amount, known));
    errors.push(...validateUncertainty(t.uncertainty, at));
  });
  process.elementary.forEach((x, i) => {
    const at = `elementary.${i}`;
    errors.push(...required(`${at}.substance`, x.substance, 'Substance'));
    errors.push(...required(`${at}.subCompartment`, x.subCompartment, 'Sub-compartment'));
    errors.push(...unitError(`${at}.unit`, x.unit, options.knownUnit));
    errors.push(...amountError(`${at}.amount`, x.amount, known));
    errors.push(...validateUncertainty(x.uncertainty, at));
  });

  if (isWasteScenario(process.categoryType)) {
    process.wasteFractions.forEach((f, i) => {
      const at = `wasteFractions.${i}`;
      errors.push(...required(`${at}.destination`, f.destination, 'Destination'));
      // Without one the row treats nothing.
      if (f.section === 'separatedWaste') {
        errors.push(...required(`${at}.wasteType`, f.wasteType ?? '', 'Waste type or material'));
      }
      errors.push(...amountError(`${at}.percentage`, f.percentage, known));
    });
    const remaining = process.wasteFractions.filter((f) => f.section === 'remainingWaste');
    if (remaining.length > 0) {
      const sum = sumOf(
        remaining.map((f) => f.percentage),
        options.evaluate,
      );
      if (sum !== undefined && !isHundredPercent(sum)) {
        errors.push({
          path: 'wasteFractions.sum',
          message: `Remaining waste adds up to ${round(sum)} %, not 100 %`,
        });
      }
    }
  }

  process.externalDocuments.forEach((d, i) =>
    errors.push(...required(`externalDocuments.${i}.name`, d.name, 'Name')),
  );
  process.literatureReferences.forEach((d, i) =>
    errors.push(...required(`literatureReferences.${i}.name`, d.name, 'Name')),
  );

  errors.push(...validateParameterList(process.parameters, 'parameters', outerNames));
  return errors;
}

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}
