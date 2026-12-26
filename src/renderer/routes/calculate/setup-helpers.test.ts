import { describe, expect, it } from 'vitest';
import type { CalculationSetup } from '../../../core/model';
import type { LibraryInfo, MethodSummary } from '../../../shared/dto';
import {
  analyzeLink,
  compareLink,
  emptySetup,
  isValid,
  matchMethod,
  methodLabel,
  methodRefOf,
  repeatedMethodNames,
  newSetup,
  prefillKey,
  prefillOf,
  sameMethod,
  startValue,
  validateSetup,
  withNwSet,
} from './setup-helpers';

const lib = (id: number, name: string, editable: boolean): LibraryInfo => ({
  id,
  name,
  kind: editable ? 'project' : 'library',
  editable,
  counts: { processes: 0, stages: 0, setups: 0, methods: 0 },
});
const LIBS = [
  lib(1, 'My project', true),
  lib(2, 'Other project', true),
  lib(3, 'Background', false),
];

const query = (link: string) => new URLSearchParams(link.slice(link.indexOf('?') + 1));

describe('newSetup', () => {
  it('pre-fills 1 unit of the product, its name and the default method; it validates', () => {
    const s = newSetup({
      prefill: {
        calculation: 'analyze',
        products: [{ product: 'PET granulate', project: 'My project', unit: 'kg' }],
      },
      defaultMethod: { method: 'M', nwSet: 'N' },
    });
    expect(s.name).toBe('PET granulate, analysis');
    expect(s.calculation).toBe('analyze');
    expect(s.products).toEqual([
      { amount: 1, unit: 'kg', product: 'PET granulate', project: 'My project' },
    ]);
    expect(s.method).toEqual({ method: 'M', nwSet: 'N' });
    expect(isValid(validateSetup(s))).toBe(true);
  });

  it('is the empty setup without a pre-fill, with the default method when there is one', () => {
    expect(newSetup({})).toEqual(emptySetup());
    expect(newSetup({ defaultMethod: { method: 'M' } })).toEqual({
      ...emptySetup(),
      method: { method: 'M' },
    });
  });
});

describe('analyzeLink', () => {
  it('keeps the setup in the item’s project and carries product, library and unit', () => {
    const link = analyzeLink(
      { product: { name: ' Widget ', unit: 'p' }, libraryId: 2, library: 'Other project' },
      LIBS,
    )!;
    expect(link.startsWith('/calculations/setup/new?')).toBe(true);
    const q = query(link);
    expect(q.get('library')).toBe('2');
    expect(prefillOf(q)).toEqual({
      calculation: 'analyze',
      products: [{ product: 'Widget', project: 'Other project', unit: 'p' }],
    });
    // The single-product link is the oldest form (so its drafts keep their key).
    expect(link).toBe(
      '/calculations/setup/new?library=2&product=Widget&project=Other+project&unit=p',
    );
    expect(prefillKey(prefillOf(q))).toBe(':analyze:Other project\nWidget\np');
  });

  it('uses the first project for an item of a read-only library', () => {
    const q = query(
      analyzeLink(
        { product: { name: 'Steel', unit: 'kg' }, libraryId: 3, library: 'Background' },
        LIBS,
      )!,
    );
    expect(q.get('library')).toBe('1');
    expect(q.get('project')).toBe('Background');
  });

  it('has no project without one, and no link without a product', () => {
    const only = [lib(3, 'Background', false)];
    const link = analyzeLink(
      { product: { name: 'Steel', unit: 'kg' }, libraryId: 3, library: 'Background' },
      only,
    )!;
    expect(query(link).has('library')).toBe(false);
    expect(analyzeLink({ product: undefined, libraryId: 1, library: 'My project' }, LIBS)).toBe(
      undefined,
    );
    expect(
      analyzeLink(
        { product: { name: '  ', unit: 'kg' }, libraryId: 1, library: 'My project' },
        LIBS,
      ),
    ).toBeUndefined();
  });

  it('prefillOf needs a product and a library', () => {
    expect(prefillOf(new URLSearchParams('library=1'))).toBeUndefined();
    expect(prefillOf(new URLSearchParams('product=X'))).toBeUndefined();
    expect(prefillOf(new URLSearchParams('product=X&project=P'))).toEqual({
      calculation: 'analyze',
      products: [{ product: 'X', project: 'P', unit: '' }],
    });
    // Every line needs both; one line without its library spoils the pre-fill.
    expect(prefillOf(new URLSearchParams('product=X&project=P&product=Y'))).toBeUndefined();
    expect(
      prefillOf(new URLSearchParams('product=X&project=P&product=&project=Q')),
    ).toBeUndefined();
    expect(prefillKey(undefined)).toBe('');
  });
});

describe('compareLink and Compare setups', () => {
  const item = (name: string | undefined, libraryId: number, library: string, unit = 'kg') => ({
    product: name === undefined ? undefined : { name, unit },
    libraryId,
    library,
  });

  it('makes one line per product in selection order, kept in the first item’s project', () => {
    const { link, skipped } = compareLink(
      [item('Frame A', 2, 'Other project', 'p'), item(' Frame B ', 1, 'My project', 'p')],
      LIBS,
    );
    expect(skipped).toBe(0);
    const q = query(link!);
    expect(q.get('library')).toBe('2');
    const prefill = prefillOf(q)!;
    expect(prefill).toEqual({
      calculation: 'compare',
      products: [
        { product: 'Frame A', project: 'Other project', unit: 'p' },
        { product: 'Frame B', project: 'My project', unit: 'p' },
      ],
    });
    expect(prefillKey(prefill)).toBe(':compare:Other project\nFrame A\np\nMy project\nFrame B\np');
    const s = newSetup({ prefill, defaultMethod: { method: 'M' } });
    expect(s.name).toBe('Frame A vs Frame B');
    expect(s.calculation).toBe('compare');
    expect(s.products).toEqual([
      { amount: 1, unit: 'p', product: 'Frame A', project: 'Other project' },
      { amount: 1, unit: 'p', product: 'Frame B', project: 'My project' },
    ]);
    expect(s.method).toEqual({ method: 'M' });
    expect(isValid(validateSetup(s))).toBe(true);
  });

  it('uses the first project when the first item is read-only, and has no cap', () => {
    const many = Array.from({ length: 60 }, (_, i) => item(`Steel ${i}`, 3, 'Background'));
    const { link } = compareLink(many, LIBS);
    const q = query(link!);
    expect(q.get('library')).toBe('1');
    const prefill = prefillOf(q)!;
    expect(prefill.products).toHaveLength(60);
    expect(prefill.products[59]).toEqual({
      product: 'Steel 59',
      project: 'Background',
      unit: 'kg',
    });
    expect(newSetup({ prefill }).name).toBe('Comparison of 60 products');
  });

  it('names up to three products, then counts them', () => {
    const three = compareLink(
      [item('A', 1, 'My project'), item('B', 1, 'My project'), item('C', 1, 'My project')],
      LIBS,
    );
    expect(newSetup({ prefill: prefillOf(query(three.link!))! }).name).toBe('A vs B vs C');
    const four = compareLink(
      ['A', 'B', 'C', 'D'].map((n) => item(n, 1, 'My project')),
      LIBS,
    );
    expect(newSetup({ prefill: prefillOf(query(four.link!))! }).name).toBe(
      'Comparison of 4 products',
    );
  });

  it('skips items without a product (or gone), and needs two products', () => {
    const r = compareLink(
      [
        item(undefined, 1, 'My project'),
        item('A', 1, 'My project'),
        undefined,
        item('  ', 1, 'My project'),
        item('B', 1, 'My project'),
      ],
      LIBS,
    );
    expect(r.skipped).toBe(3);
    expect(prefillOf(query(r.link!))!.products.map((p) => p.product)).toEqual(['A', 'B']);
    expect(
      compareLink([item('A', 1, 'My project'), item(undefined, 1, 'My project')], LIBS),
    ).toEqual({
      link: undefined,
      skipped: 1,
    });
    expect(compareLink([], LIBS)).toEqual({ link: undefined, skipped: 0 });
  });
});

describe('startValue', () => {
  it('keeps the start value while unsaved edits of it wait, else takes the fresh one', () => {
    const memo = new Map<string, CalculationSetup>();
    const before = newSetup({});
    const after = newSetup({ defaultMethod: { method: 'M' } });
    expect(startValue(memo, 'k', before, false)).toBe(before);
    // The default changed while a draft made on `before` waits: it must still match.
    expect(startValue(memo, 'k', after, true)).toBe(before);
    // Nothing waits any more: the new default applies.
    expect(startValue(memo, 'k', after, false)).toBe(after);
    expect(startValue(memo, 'other', after, true)).toBe(after);
  });

  it('sameMethod compares method and NW set, "no method" included', () => {
    expect(sameMethod(undefined, undefined)).toBe(true);
    expect(sameMethod({ method: 'M' }, { method: 'M' })).toBe(true);
    expect(sameMethod({ method: 'M' }, { method: 'M', nwSet: 'N' })).toBe(false);
    expect(sameMethod({ method: 'M' }, undefined)).toBe(false);
  });
});

describe('method references', () => {
  const m = (id: number, name: string, library: string): MethodSummary => ({
    id,
    libraryId: id * 10,
    library,
    name,
  });
  const list = [m(1, 'M', 'Methods A'), m(2, 'M', 'Methods B'), m(3, 'U', 'Methods A')];

  it('labels a method with its library only when another library has that name', () => {
    const repeated = repeatedMethodNames(list);
    expect([...repeated]).toEqual(['M']);
    expect(methodLabel({ method: 'M', library: 'Methods B' }, repeated)).toBe('M (Methods B)');
    expect(methodLabel({ method: 'U', library: 'Methods A' }, repeated)).toBe('U');
    expect(methodLabel({ method: 'M' }, repeated)).toBe('M');
  });

  it('matches a reference as the calculation resolves it', () => {
    expect(matchMethod({ method: 'M', library: 'Methods B' }, list).item?.id).toBe(2);
    expect(matchMethod({ method: 'U' }, list).item?.id).toBe(3);
    const ambiguous = matchMethod({ method: 'M' }, list);
    expect(ambiguous.item).toBeUndefined();
    expect(ambiguous.candidates.map((c) => c.id)).toEqual([1, 2]);
    expect(matchMethod({ method: 'U', library: 'Methods B' }, list).item).toBeUndefined();
    expect(matchMethod(undefined, list)).toEqual({ candidates: [] });
  });

  it('keeps the library when the method or its NW set is chosen', () => {
    expect(methodRefOf(list[1]!)).toEqual({ method: 'M', library: 'Methods B' });
    expect(methodRefOf(list[1]!, 'W')).toEqual({ method: 'M', nwSet: 'W', library: 'Methods B' });
    const ref = { method: 'M', nwSet: 'W', library: 'Methods B' };
    expect(withNwSet(ref, '')).toEqual({ method: 'M', library: 'Methods B' });
    expect(withNwSet({ method: 'M' }, 'X')).toEqual({ method: 'M', nwSet: 'X' });
  });

  it('tells same-named methods of different libraries apart', () => {
    expect(
      sameMethod({ method: 'M', library: 'Methods A' }, { method: 'M', library: 'Methods B' }),
    ).toBe(false);
    expect(
      sameMethod({ method: 'M', library: 'Methods A' }, { method: 'M', library: 'Methods A' }),
    ).toBe(true);
    expect(newSetup({ defaultMethod: { method: 'M', library: 'Methods B' } }).method).toEqual({
      method: 'M',
      library: 'Methods B',
    });
  });
});
