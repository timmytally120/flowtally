import { describe, expect, it } from 'vitest';
import type { Parameter, ProductStage, StageLine } from '../../../core/model';
import {
  STAGE_SCHEMAS,
  STAGE_TYPES,
  blankStage,
  hasBlockingErrors,
  percentSums,
  remapLines,
  suggestFilter,
  validateStage,
} from './schema';

const line = (
  section: StageLine['section'],
  name: string,
  amount: number | string,
  unit = 'p',
): StageLine => ({ section, name, amount, unit });
const named = (s: ProductStage): ProductStage => ({
  ...s,
  products: [{ ...s.products[0]!, name: 'X' }],
});

describe('stage schemas', () => {
  it('cover every stage type with unique sections', () => {
    for (const t of STAGE_TYPES) {
      const sections = STAGE_SCHEMAS[t].sections.map((s) => s.section);
      expect(new Set(sections).size).toBe(sections.length);
      expect(STAGE_SCHEMAS[t].type).toBe(t);
    }
  });

  it('blank stages seed required lines and flag no type unverified', () => {
    expect(blankStage('assembly').lines).toHaveLength(0);
    expect(blankStage('assembly').unverified).toBe(false);
    expect(blankStage('life cycle').lines.map((l) => l.section)).toEqual(['assembly']);
    expect(blankStage('disposal scenario').lines.map((l) => l.section)).toEqual([
      'referenceAssembly',
    ]);
    expect(blankStage('reuse').unverified).toBe(false);
  });
});

/** Checked in a project that defines the parameters `a` and `x`. */
const check = (s: ProductStage) => validateStage(s, new Set(['a', 'x']));

describe('validateStage', () => {
  it('accepts a good assembly', () => {
    const s = named({
      ...blankStage('assembly'),
      lines: [line('materialsAssemblies', 'Widget', 2), line('processes', 'Power', '2*a', 'kWh')],
    });
    expect(check(s)).toEqual([]);
  });

  it('requires a product name, a positive amount and a unit', () => {
    const s = blankStage('assembly');
    expect(check(s).map((e) => e.path)).toContain('product.0.name');
    const bad = check({
      ...named(s),
      products: [{ name: 'X', amount: 0, unit: '', category: '' }],
    });
    expect(bad.map((e) => e.path)).toEqual(['product.0.amount', 'product.0.unit']);
  });

  it('flags empty names and bad expressions', () => {
    const s = named({
      ...blankStage('assembly'),
      lines: [
        line('processes', '', 1),
        line('processes', 'A', '2 *'),
        line('processes', 'B', '  '),
      ],
    });
    const e = check(s);
    expect(e.map((x) => x.path)).toEqual(['line.0.name', 'line.1.amount', 'line.2.amount']);
    expect(hasBlockingErrors(e)).toBe(true);
  });

  it('life cycle needs exactly one assembly and at most one end of life', () => {
    const base = named({ ...blankStage('life cycle'), lines: [] });
    expect(check(base).map((x) => x.path)).toEqual(['section.assembly']);
    const two = { ...base, lines: [line('assembly', 'A', 1), line('assembly', 'B', 1)] };
    expect(check(two).map((x) => x.path)).toEqual(['section.assembly']);
    const eol = {
      ...base,
      lines: [
        line('assembly', 'A', 1),
        line('wasteOrDisposalScenario', 'W1', 1),
        line('wasteOrDisposalScenario', 'W2', 1),
      ],
    };
    expect(check(eol).map((x) => x.path)).toEqual(['section.wasteOrDisposalScenario']);
    expect(check({ ...base, lines: [line('assembly', 'A', 1)] })).toEqual([]);
  });

  it("a life cycle's end of life is a name only: no amount or unit to check (B10)", () => {
    const eolSchema = STAGE_SCHEMAS['life cycle'].sections.find(
      (s) => s.section === 'wasteOrDisposalScenario',
    )!;
    expect(eolSchema.amountKind).toBe('none');
    const base = named({ ...blankStage('life cycle'), lines: [] });
    const lc = (eol: StageLine) => ({ ...base, lines: [line('assembly', 'A', 1), eol] });
    // Blank, odd or stored amounts and units are all fine; only the name is required.
    expect(check(lc(line('wasteOrDisposalScenario', 'W', '', '')))).toEqual([]);
    expect(check(lc(line('wasteOrDisposalScenario', 'W', 1, 'kg')))).toEqual([]);
    expect(check(lc(line('wasteOrDisposalScenario', '', 1, ''))).map((x) => x.path)).toEqual([
      'line.1.name',
    ]);
  });

  it('disposal scenario warns when the split is not 100 %, without blocking', () => {
    const s = named({
      ...blankStage('disposal scenario'),
      lines: [
        line('referenceAssembly', 'A', 1),
        line('wasteScenarios', 'W', 60, '%'),
        line('reuses', 'R', 30, '%'),
      ],
    });
    const e = check(s);
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ path: 'group.split', severity: 'warning' });
    expect(hasBlockingErrors(e)).toBe(false);
    expect(percentSums(s)[0]).toMatchObject({ sum: 90, ok: false });
    const ok = { ...s, lines: [...s.lines.slice(0, 2), line('reuses', 'R', 40, '%')] };
    expect(check(ok)).toEqual([]);
  });

  it('rejects percentages outside 0 to 100 and skips sums with expressions', () => {
    const s = named({
      ...blankStage('disposal scenario'),
      lines: [line('referenceAssembly', 'A', 1), line('wasteScenarios', 'W', 120, '%')],
    });
    expect(check(s).map((x) => x.path)).toContain('line.1.amount');
    const expr = {
      ...s,
      lines: [line('referenceAssembly', 'A', 1), line('wasteScenarios', 'W', 'x', '%')],
    };
    expect(percentSums(expr)[0]).toMatchObject({ sum: undefined, ok: true });
    expect(check(expr)).toEqual([]);
  });

  it('disassembly: remainder to waste scenarios sums to 100, disposal shares are free', () => {
    const s = named({
      ...blankStage('disassembly'),
      lines: [
        line('disposalScenarios', 'D', 30, '%'),
        line('wasteScenarios', 'W1', 50, '%'),
        line('wasteScenarios', 'W2', 50, '%'),
      ],
    });
    expect(check(s)).toEqual([]);
    const off = { ...s, lines: [...s.lines.slice(0, 2)] };
    expect(check(off).map((x) => x.path)).toEqual(['group.remainder']);
  });

  it('reuse is validated like an assembly', () => {
    const s = named({ ...blankStage('reuse'), lines: [line('processes', 'Clean', 1)] });
    expect(check(s)).toEqual([]);
    expect(check({ ...s, lines: [line('wasteScenarios', 'W', 1)] })).toHaveLength(1);
  });
});

describe('stage parameters', () => {
  const input = (name: string, value = 1): Parameter => ({
    kind: 'input',
    scope: 'process',
    name,
    value,
    hidden: false,
  });
  const calc = (name: string, expression: string): Parameter => ({
    kind: 'calculated',
    scope: 'process',
    name,
    expression,
  });
  const lc = (amount: number | string, parameters: Parameter[] = []): ProductStage => ({
    ...named(blankStage('life cycle')),
    lines: [line('assembly', 'A', 1), line('processes', 'Transport', amount, 'tkm')],
    parameters,
  });
  const outer = new Set(['grid', 'dist']); // a database and a project parameter

  it('flags an unknown name in a line and in the product amount, and blocks the save', () => {
    const e = validateStage(lc('distnce * 2', [input('distance')]), outer);
    expect(e).toEqual([
      { path: 'line.1.amount', message: "Unknown parameter 'distnce'", severity: 'error' },
    ]);
    expect(hasBlockingErrors(e)).toBe(true);
    const s = lc(1);
    const product = { ...s, products: [{ ...s.products[0]!, amount: 'n' }] };
    expect(validateStage(product, outer).map((x) => x.path)).toEqual(['product.0.amount']);
  });

  it('accepts its own, project and database names, in any case', () => {
    expect(validateStage(lc('Distance * dist + GRID', [input('distance')]), outer)).toEqual([]);
  });

  it('may reuse the name of a project parameter, whose value it then replaces (B23)', () => {
    expect(validateStage(lc('dist', [input('dist', 450)]), outer)).toEqual([]);
  });

  it('calculated parameters use its own and outer names, without a cycle', () => {
    expect(validateStage(lc('c', [input('a'), calc('c', 'a * grid')]), outer)).toEqual([]);
    const loop = validateStage(lc(1, [calc('a', 'b'), calc('b', 'a')]), outer);
    expect(loop.map((x) => x.path)).toEqual(['parameters.0.expression']);
    expect(loop[0]!.message).toMatch(/^Cycle/);
    expect(loop[0]!.severity).toBe('error');
  });

  it('flags a missing or repeated name and a value that is not a number', () => {
    const e = validateStage(lc(1, [input(''), input('a'), input('A'), input('b', NaN)]), outer);
    expect(e.map((x) => x.path)).toEqual([
      'parameters.0.name',
      'parameters.2.name',
      'parameters.3.value',
    ]);
  });

  it("leaves a life cycle's end of life alone: it has no amount (B10)", () => {
    const s = lc(1);
    const eol = { ...s, lines: [...s.lines, line('wasteOrDisposalScenario', 'W', 'nope', '')] };
    expect(validateStage(eol, outer)).toEqual([]);
  });
});

describe('remapLines', () => {
  const touched = new Set(['product.0.name', 'line.0.amount', 'line.1.name', 'line.12.unit']);

  it('follows the lines when one is added or removed, and leaves other paths alone', () => {
    expect([...remapLines(touched, (i) => (i < 1 ? i : i + 1))]).toEqual([
      'product.0.name',
      'line.0.amount',
      'line.2.name',
      'line.13.unit',
    ]);
    expect([...remapLines(touched, (i) => (i === 1 ? undefined : i > 1 ? i - 1 : i))]).toEqual([
      'product.0.name',
      'line.0.amount',
      'line.11.unit',
    ]);
  });
});

describe('suggestFilter', () => {
  const filterOf = (type: keyof typeof STAGE_SCHEMAS, section: string) =>
    suggestFilter(STAGE_SCHEMAS[type].sections.find((s) => s.section === section)!);

  it('suggests what each section can name', () => {
    expect(filterOf('assembly', 'materialsAssemblies')).toEqual({ kinds: ['product', 'stage'] });
    expect(filterOf('life cycle', 'assembly')).toEqual({
      kinds: ['stage'],
      stageTypes: ['assembly'],
    });
    expect(filterOf('life cycle', 'wasteOrDisposalScenario')).toEqual({
      kinds: ['wasteScenario', 'stage'],
      stageTypes: ['disposal scenario'],
    });
    expect(filterOf('disposal scenario', 'wasteScenarios')).toEqual({ kinds: ['wasteScenario'] });
    expect(filterOf('disassembly', 'disposalScenarios')).toEqual({
      kinds: ['stage'],
      stageTypes: ['disposal scenario'],
    });
    expect(filterOf('life cycle', 'additionalLifeCycles')).toEqual({
      kinds: ['stage'],
      stageTypes: ['life cycle'],
    });
  });

  it('has a filter for every section', () => {
    for (const t of STAGE_TYPES) {
      for (const s of STAGE_SCHEMAS[t].sections)
        expect(suggestFilter(s).kinds?.length).toBeGreaterThan(0);
    }
  });
});
