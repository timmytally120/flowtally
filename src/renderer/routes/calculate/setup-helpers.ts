import {
  parameterSetProblems,
  type CalculationSetup,
  type ParameterSetProblems,
  type SetupProduct,
} from '../../../core/model';
import type { LibraryInfo, MethodRef, MethodSummary } from '../../../shared/dto';
import { LINKS, type SetupPrefill } from '../../../shared/testids';

export interface SetupErrors {
  name?: string;
  products?: string;
  /** Messages by product line index. */
  lines: Record<number, string>;
  parameterSets?: ParameterSetProblems;
}

export function validateSetup(setup: CalculationSetup): SetupErrors {
  const errors: SetupErrors = { lines: {} };
  if (setup.name.trim() === '') errors.name = 'Enter a name';
  if (setup.products.length === 0) errors.products = 'Add at least one product';
  setup.products.forEach((p, i) => {
    if (p.product.trim() === '' || p.project.trim() === '')
      errors.lines[i] = 'Choose a product from the list';
    else if (!(p.amount > 0) || !Number.isFinite(p.amount))
      errors.lines[i] = 'Amount must be above 0';
  });
  const sets = parameterSetProblems(setup.parameterSets);
  if (sets.general || Object.keys(sets.names).length + Object.keys(sets.values).length > 0) {
    errors.parameterSets = sets;
  }
  return errors;
}

export function isValid(e: SetupErrors): boolean {
  return !e.name && !e.products && Object.keys(e.lines).length === 0 && !e.parameterSets;
}

export function emptySetup(): CalculationSetup {
  return {
    name: '',
    calculation: 'analyze',
    products: [],
    perSubCompartment: false,
    excludeInfrastructure: false,
    excludeLongTerm: false,
    chartOptions: {},
  };
}

/** Products named in a Compare setup's name; more than this are counted instead. */
const COMPARE_NAMED = 3;

/**
 * The name of a pre-filled setup: "<product>, analysis" from Analyze; from Compare "A vs B" (up
 * to three products) or "Comparison of n products".
 */
export function prefillName(prefill: SetupPrefill): string {
  const names = prefill.products.map((p) => p.product);
  if (prefill.calculation === 'analyze') return `${names[0] ?? ''}, analysis`;
  return names.length <= COMPARE_NAMED
    ? names.join(' vs ')
    : `Comparison of ${names.length} products`;
}

/**
 * A new setup: empty, or pre-filled (from Analyze or Compare) with one line of 1 unit per
 * product, named by `prefillName`; with the project's default method and NW set when given.
 */
export function newSetup(opts: {
  prefill?: SetupPrefill;
  defaultMethod?: MethodRef;
}): CalculationSetup {
  const { prefill, defaultMethod } = opts;
  return {
    ...emptySetup(),
    ...(prefill && {
      name: prefillName(prefill),
      calculation: prefill.calculation,
      products: prefill.products.map((p) => ({
        amount: 1,
        unit: p.unit,
        product: p.product,
        project: p.project,
      })),
    }),
    ...(defaultMethod && {
      method: {
        method: defaultMethod.method,
        ...(defaultMethod.nwSet !== undefined && { nwSet: defaultMethod.nwSet }),
        ...(defaultMethod.library !== undefined && { library: defaultMethod.library }),
      },
    }),
  };
}

/**
 * The start value of the new setup under draft key `key`. While unsaved edits of it are waiting
 * (`waiting`), it stays the value they were made from, so a changed default method doesn't make
 * them stale (they would be dropped); otherwise it is `fresh`. Remembers the choice in `memo`.
 */
export function startValue(
  memo: Map<string, CalculationSetup>,
  key: string,
  fresh: CalculationSetup,
  waiting: boolean,
): CalculationSetup {
  const value = (waiting ? memo.get(key) : undefined) ?? fresh;
  memo.set(key, value);
  return value;
}

/** Whether two method choices (either may be "no method") are the same, library included. */
export function sameMethod(a: MethodRef | undefined, b: MethodRef | undefined): boolean {
  return a?.method === b?.method && a?.nwSet === b?.nwSet && a?.library === b?.library;
}

/**
 * Reads an Analyze or Compare pre-fill from a new setup's query string: repeated `product`,
 * `project` and `unit` parameters, one of each per line (a missing unit is empty). Undefined
 * without products, or when any line lacks its product or library.
 */
export function prefillOf(search: URLSearchParams): SetupPrefill | undefined {
  const names = search.getAll('product');
  const projects = search.getAll('project');
  const units = search.getAll('unit');
  if (names.length === 0 || projects.length !== names.length) return undefined;
  const products = names.map((product, i) => ({
    product,
    project: projects[i] ?? '',
    unit: units[i] ?? '',
  }));
  if (products.some((p) => p.product === '' || p.project === '')) return undefined;
  return { calculation: search.get('calc') === 'compare' ? 'compare' : 'analyze', products };
}

/** The part of a new setup's draft key that tells pre-fills apart ('' without one). */
export function prefillKey(prefill: SetupPrefill | undefined): string {
  if (!prefill) return '';
  const lines = prefill.products.map((p) => `${p.project}\n${p.product}\n${p.unit}`);
  return `:${prefill.calculation}:${lines.join('\n')}`;
}

/** An item whose product a new setup can calculate (from its editor or the Explorer). */
export interface ProductItem {
  product: { name: string; unit: string } | undefined;
  libraryId: number;
  library: string;
}

const productLine = (item: ProductItem) => {
  const name = item.product?.name.trim() ?? '';
  return item.product && name !== ''
    ? { product: name, project: item.library, unit: item.product.unit }
    : undefined;
};

/** The item's project library if it is one, else the first project library. */
const targetLibrary = (item: ProductItem | undefined, libraries: readonly LibraryInfo[]) =>
  libraries.find((l) => l.id === item?.libraryId && l.editable)?.id ??
  libraries.find((l) => l.editable)?.id;

/**
 * The link of an item's Analyze action: a new setup holding 1 unit of its product, kept in the
 * item's project library (or, for an item of a read-only library, the first project library).
 * Undefined when the item has no product to calculate (a waste treatment, an unnamed product).
 */
export function analyzeLink(
  item: ProductItem,
  libraries: readonly LibraryInfo[],
): string | undefined {
  const line = productLine(item);
  if (!line) return undefined;
  return LINKS.newSetup(targetLibrary(item, libraries), {
    calculation: 'analyze',
    products: [line],
  });
}

/**
 * The link of the Explorer's Compare: a new Compare setup with 1 unit of each item's
 * product, in selection order, kept where Analyze would keep the first item's setup. Items
 * without a product (or not found: `undefined`) are skipped and counted; with fewer than two
 * products left there is no link.
 */
export function compareLink(
  items: readonly (ProductItem | undefined)[],
  libraries: readonly LibraryInfo[],
): { link: string | undefined; skipped: number } {
  const usable = items.flatMap((item) => {
    const line = item && productLine(item);
    return item && line ? [{ item, line }] : [];
  });
  const skipped = items.length - usable.length;
  if (usable.length < 2) return { link: undefined, skipped };
  const link = LINKS.newSetup(targetLibrary(usable[0]?.item, libraries), {
    calculation: 'compare',
    products: usable.map((u) => u.line),
  });
  return { link, skipped };
}

export function emptyLine(): SetupProduct {
  return { amount: 1, unit: '', product: '', project: '' };
}

/** Moves `from` to `to`; out-of-range moves return a copy. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || to < 0 || to >= list.length || from < 0 || from >= list.length) {
    return [...list];
  }
  const copy = [...list];
  const [x] = copy.splice(from, 1);
  copy.splice(to, 0, x as T);
  return copy;
}

// ---- Method references ----------------------------------------------------------------

/** Names that more than one listed method has (in different libraries). */
export function repeatedMethodNames(methods: readonly MethodSummary[]): Set<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const m of methods) (seen.has(m.name) ? repeated : seen).add(m.name);
  return repeated;
}

/** A method's name, with its library in brackets when another library has one of that name. */
export function methodLabel(
  ref: { readonly method: string; readonly library?: string },
  repeated: ReadonlySet<string>,
): string {
  return ref.library !== undefined && repeated.has(ref.method)
    ? `${ref.method} (${ref.library})`
    : ref.method;
}

/**
 * The listed method a reference means, as the calculation resolves it: that library's method when
 * the reference names one, else the only method of that name. `candidates` lists every method of
 * the name, so a reference by name alone that matches several is ambiguous.
 */
export function matchMethod(
  ref: { readonly method: string; readonly library?: string } | undefined,
  methods: readonly MethodSummary[],
): { item?: MethodSummary; candidates: MethodSummary[] } {
  if (!ref) return { candidates: [] };
  const candidates = methods.filter((m) => m.name === ref.method);
  const item =
    ref.library !== undefined
      ? candidates.find((m) => m.library === ref.library)
      : candidates.length === 1
        ? candidates[0]
        : undefined;
  return item ? { item, candidates } : { candidates };
}

/** The reference to a listed method, with its library; the NW set is kept when given. */
export function methodRefOf(item: MethodSummary, nwSet?: string): MethodRef {
  return { method: item.name, ...(nwSet !== undefined && { nwSet }), library: item.library };
}

/** The same reference with another NW set (`''` for none); method and library are kept. */
export function withNwSet(ref: MethodRef, nwSet: string): MethodRef {
  return {
    method: ref.method,
    ...(nwSet !== '' && { nwSet }),
    ...(ref.library !== undefined && { library: ref.library }),
  };
}
