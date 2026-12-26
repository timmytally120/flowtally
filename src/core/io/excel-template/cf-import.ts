import {
  normalizeSubCompartment,
  parseCompartment,
  type CharacterizationFactor,
  type DamageCategory,
  type DamageFactor,
  type ImpactCategory,
  type ImportSummary,
  type Method,
  type NwSet,
  type NwValue,
} from '../../model';
import { throwIfAborted, type ImportContext } from '../importer';
import { parseNumber, parseYes } from '../numbers';
import { CF_SHEETS } from './definitions';
import {
  createReporter,
  opt,
  projectName,
  readTable,
  sheetNameSet,
  type Reporter,
  type TableRow,
} from './table';

const NW_COLUMNS = ['Normalization multiplier', 'Weighting factor'] as const;
type NwColumn = (typeof NW_COLUMNS)[number];

interface NwDraft {
  level: 'damage' | 'impact';
  readonly normalization: NwValue[];
  readonly weighting: NwValue[];
  readonly rows: NwRow[];
}

/** One row of a set, for the checks. */
interface NwRow {
  readonly row: number;
  readonly category: string;
  /** Columns that aren't blank. */
  readonly filled: readonly NwColumn[];
  /** Columns that hold a number. */
  readonly valid: readonly NwColumn[];
}

/** Category names are compared as the calculation does (`lcia/compile.ts`). */
const nameKey = (s: string): string => s.trim().toLowerCase();
/** Letters and digits only, to suggest a name that differs in spacing or punctuation. */
const looseKey = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function quoteNames(names: readonly string[]): string {
  const shown = names.slice(0, 5).map((n) => `"${n}"`);
  const more = names.length - shown.length;
  return shown.join(', ') + (more > 0 ? ` and ${more} more` : '');
}

/** A yes/no cell of the Method sheet; anything but Yes, No or blank is read as No, with a warning. */
function yesNo(head: TableRow | undefined, column: string, reporter: Reporter, item: string) {
  const text = head?.get(column) ?? '';
  if (!['', 'yes', 'no'].includes(text.toLowerCase())) {
    reporter.report(
      'warning',
      'bad-value',
      head?.row,
      `"${column}" is "${text}", which is read as No. Enter Yes or No`,
      item,
    );
  }
  return parseYes(text);
}

/**
 * Warns about values of a set that the calculation won't use, and about values it will read as 0:
 * it looks values up by category name, at the level the method uses, and the first value
 * wins. Nothing is corrected.
 */
function checkNwSet(
  setName: string,
  set: NwDraft,
  method: { readonly useDamage: boolean; readonly used: readonly NwColumn[] },
  categories: readonly string[],
  reporter: Reporter,
): void {
  const item = `NW sets / ${setName}`;
  const firstRow = set.rows[0]?.row;
  const level = method.useDamage ? 'damage' : 'impact';
  const known = new Set(categories.map(nameKey));
  const unmatched = new Map<string, NwRow>();
  for (const r of set.rows) {
    const k = nameKey(r.category);
    if (!known.has(k) && !unmatched.has(k)) unmatched.set(k, r);
  }

  if (set.level !== level) {
    const noneMatches = set.rows.every((r) => unmatched.has(nameKey(r.category)));
    const why = method.useDamage ? 'uses damage assessment' : "doesn't use damage assessment";
    reporter.report(
      'warning',
      'bad-value',
      firstRow,
      `Set "${setName}" is marked ${set.level === 'damage' ? 'Damage' : 'Impact'}, but this method ${why}, so its sets apply to ${level} categories. ${
        noneMatches
          ? 'None of the names in the set is one, so the whole set counts as 0'
          : `Only names that match ${level === 'damage' ? 'a damage' : 'an impact'} category count`
      }`,
      item,
    );
    if (noneMatches) return;
  }

  const listed = new Set(set.rows.map((r) => nameKey(r.category)));
  const absent = categories.filter((c) => !listed.has(nameKey(c)));
  for (const r of unmatched.values()) {
    const alike = absent.filter((c) => looseKey(c) === looseKey(r.category));
    const guess =
      alike.length === 1
        ? alike[0]
        : unmatched.size === 1 && absent.length === 1
          ? absent[0]
          : undefined;
    reporter.report(
      'warning',
      'unresolved-ref',
      r.row,
      `"${r.category}" is not ${level === 'damage' ? 'a damage' : 'an impact'} category of this method, so its values don't count${
        guess === undefined ? '' : `; did you mean "${guess}"?`
      }`,
      item,
    );
  }

  const seen = new Set<string>();
  for (const r of set.rows) {
    const k = nameKey(r.category);
    if (unmatched.has(k)) continue;
    const again = r.valid.filter((c) => seen.has(`${c}\t${k}`));
    for (const c of r.valid) seen.add(`${c}\t${k}`);
    if (again.length > 0) {
      reporter.report(
        'warning',
        'unexpected-row',
        r.row,
        `"${r.category}" already has a value in this set (${again.join(', ')}); the first one counts`,
        item,
      );
    }
  }

  for (const column of method.used) {
    const given = new Set(
      set.rows.filter((r) => r.filled.includes(column)).map((r) => nameKey(r.category)),
    );
    const missing = categories.filter((c) => !given.has(nameKey(c)));
    if (missing.length === 0) continue;
    reporter.report(
      'warning',
      'bad-value',
      firstRow,
      `No "${column}" for ${quoteNames(missing)}: counted as 0. Enter 0 if that is intended`,
      item,
    );
  }
}

/**
 * Imports the characterisation-factor template as one `method` record. A factor
 * for an impact category that is not on `Impact categories` creates it with an empty unit and an
 * `unresolved-ref` warning. A blank NW-set level defaults to `damage` when the method uses damage
 * assessment, else `impact`. Values the calculation won't use are stored as written, with a warning
 * (`checkNwSet`).
 */
export async function importCfTemplate(path: string, ctx: ImportContext): Promise<ImportSummary> {
  const reporter = createReporter(ctx.maxDiagnosticsPerCode);
  const sheets = await sheetNameSet(path);
  const S = CF_SHEETS;
  const methodTable = await readTable(path, S.method, sheets, reporter);
  if (!sheets.has(S.method.name.toLowerCase())) {
    reporter.report('error', 'bad-header', 1, `Missing sheet "${S.method.name}"`);
  }
  const impactTable = await readTable(path, S.impactCategories, sheets, reporter);
  const factorTable = await readTable(path, S.factors, sheets, reporter);
  const damageTable = await readTable(path, S.damageCategories, sheets, reporter);
  const nwTable = await readTable(path, S.nwSets, sheets, reporter);

  const head = methodTable?.rows[0];
  const fallbackName = projectName(path);
  let name = fallbackName;
  if (head) {
    name = head.get('Name');
    if (name === '') {
      reporter.report('error', 'bad-value', head.row, 'The method has no name', 'Method');
      name = fallbackName;
    }
  }
  const item = `Method / ${name}`;
  if ((methodTable?.rows.length ?? 0) > 1) {
    reporter.report(
      'warning',
      'unexpected-row',
      methodTable?.rows[1]?.row,
      'Only the first row of the Method sheet is used',
      item,
    );
  }
  const useDamage = yesNo(head, 'Use damage assessment', reporter, item);
  const useNormalization = yesNo(head, 'Use normalization', reporter, item);
  const useWeighting = yesNo(head, 'Use weighting', reporter, item);
  const useAddition = yesNo(head, 'Use addition', reporter, item);

  // Impact categories, in sheet order.
  const categories = new Map<string, { unit: string; factors: CharacterizationFactor[] }>();
  for (const r of impactTable?.rows ?? []) {
    const cat = r.get('Impact category');
    if (cat === '') {
      reporter.report(
        'warning',
        'unexpected-row',
        r.row,
        'Row without a name',
        'Impact categories',
      );
      continue;
    }
    if (categories.has(cat)) {
      reporter.report(
        'warning',
        'unexpected-row',
        r.row,
        `Duplicate impact category "${cat}"`,
        item,
      );
      continue;
    }
    const unit = r.get('Unit');
    if (unit === '') reporter.report('warning', 'missing-unit', r.row, 'Missing unit', item);
    categories.set(cat, { unit, factors: [] });
  }

  for (const r of factorTable?.rows ?? []) {
    const cat = r.get('Impact category');
    const substance = r.get('Substance');
    const fitem = `Factors / ${cat}`;
    const compartment = parseCompartment(r.get('Compartment'));
    if (!compartment) {
      reporter.report(
        'error',
        'bad-value',
        r.row,
        `Unknown compartment "${r.get('Compartment')}"`,
        fitem,
      );
      continue;
    }
    if (cat === '' || substance === '') {
      reporter.report(
        'warning',
        'unexpected-row',
        r.row,
        'Factor row without category or substance',
        'Factors',
      );
      continue;
    }
    const value = parseNumber(r.get('Factor'));
    if (value === undefined) {
      reporter.report(
        'error',
        'bad-number',
        r.row,
        `Factor of "${substance}" is not a number`,
        fitem,
      );
      continue;
    }
    const unit = r.get('Unit (per)');
    if (unit === '') reporter.report('warning', 'missing-unit', r.row, 'Missing unit', fitem);
    let entry = categories.get(cat);
    if (!entry) {
      reporter.report(
        'warning',
        'unresolved-ref',
        r.row,
        `Impact category "${cat}" is not on the Impact categories sheet`,
        fitem,
      );
      entry = { unit: '', factors: [] };
      categories.set(cat, entry);
    }
    entry.factors.push({
      compartment,
      subCompartment: normalizeSubCompartment(r.get('Sub-compartment')),
      substance,
      ...opt('cas', r.get('CAS')),
      value,
      unit,
    });
  }

  const impactCategories: ImpactCategory[] = [...categories].map(([n, c]) => ({
    name: n,
    unit: c.unit,
    factors: c.factors,
  }));

  const damage = new Map<string, { unit: string; factors: DamageFactor[] }>();
  for (const r of damageTable?.rows ?? []) {
    const dn = r.get('Damage category');
    const ditem = `Damage categories / ${dn}`;
    const impact = r.get('Impact category');
    if (dn === '' || impact === '') {
      reporter.report(
        'warning',
        'unexpected-row',
        r.row,
        'Row without damage or impact category',
        'Damage categories',
      );
      continue;
    }
    const factor = parseNumber(r.get('Factor'));
    if (factor === undefined) {
      reporter.report(
        'error',
        'bad-number',
        r.row,
        `Factor for "${impact}" is not a number`,
        ditem,
      );
      continue;
    }
    if (!categories.has(impact)) {
      reporter.report(
        'warning',
        'unresolved-ref',
        r.row,
        `Unknown impact category "${impact}"`,
        ditem,
      );
    }
    let entry = damage.get(dn);
    if (!entry) {
      entry = { unit: r.get('Unit'), factors: [] };
      damage.set(dn, entry);
    }
    if (entry.unit === '') entry.unit = r.get('Unit');
    entry.factors.push({ impactCategory: impact, factor });
  }
  const damageCategories: DamageCategory[] = [...damage].map(([n, d]) => ({
    name: n,
    unit: d.unit,
    factors: d.factors,
  }));

  const sets = new Map<string, NwDraft>();
  for (const r of nwTable?.rows ?? []) {
    const sn = r.get('Set name');
    const sitem = `NW sets / ${sn}`;
    const category = r.get('Category');
    if (sn === '' || category === '') {
      reporter.report(
        'warning',
        'unexpected-row',
        r.row,
        'Row without set or category name',
        'NW sets',
      );
      continue;
    }
    const levelText = r.get('Level').toLowerCase();
    let level: 'damage' | 'impact' = useDamage ? 'damage' : 'impact';
    if (levelText === 'damage' || levelText === 'impact') level = levelText;
    else if (levelText !== '') {
      reporter.report('warning', 'bad-value', r.row, `Unknown level "${r.get('Level')}"`, sitem);
    }
    let set = sets.get(sn);
    if (!set) {
      set = { level, normalization: [], weighting: [], rows: [] };
      sets.set(sn, set);
    } else if (set.level !== level && levelText !== '') {
      reporter.report(
        'warning',
        'bad-value',
        r.row,
        `Set "${sn}" mixes levels; "${set.level}" is kept`,
        sitem,
      );
    }
    const filled: NwColumn[] = [];
    const valid: NwColumn[] = [];
    for (const [column, target] of [
      [NW_COLUMNS[0], set.normalization],
      [NW_COLUMNS[1], set.weighting],
    ] as const) {
      const text = r.get(column);
      if (text === '') continue;
      filled.push(column);
      const value = parseNumber(text);
      if (value === undefined) {
        reporter.report('error', 'bad-number', r.row, `${column} "${text}" is not a number`, sitem);
      } else {
        valid.push(column);
        target.push({ category, value });
      }
    }
    set.rows.push({ row: r.row, category, filled, valid });
  }
  if (head) {
    const used = [
      ...(useNormalization ? [NW_COLUMNS[0]] : []),
      ...(useWeighting ? [NW_COLUMNS[1]] : []),
    ];
    const names = (useDamage ? damageCategories : impactCategories).map((c) => c.name);
    for (const [n, s] of sets) checkNwSet(n, s, { useDamage, used }, names, reporter);
  }
  const nwSets: NwSet[] = [...sets].map(([n, s]) => ({
    name: n,
    level: s.level,
    normalization: s.normalization,
    weighting: s.weighting,
  }));

  const method: Method = {
    name,
    ...opt('version', head?.get('Version') ?? ''),
    ...opt('comment', head?.get('Comment') ?? ''),
    useDamage,
    useNormalization,
    useWeighting,
    useAddition,
    ...opt('weightingUnit', head?.get('Weighting unit') ?? ''),
    impactCategories,
    damageCategories,
    nwSets,
  };
  throwIfAborted(ctx.signal);
  const counts: Record<string, number> = {};
  if (head) {
    await ctx.onRecord({ type: 'method', method });
    counts.method = 1;
  } else {
    reporter.report('error', 'bad-header', 1, 'The Method sheet has no data row', 'Method');
  }

  const tables = [methodTable, impactTable, factorTable, damageTable, nwTable];
  return {
    format: 'cf-template',
    frontEnd: 'excel',
    kind: 'method',
    project: fallbackName,
    counts,
    truncated: false,
    lastRow: Math.max(0, ...tables.map((t) => t?.lastRow ?? 0)),
    diagnosticCounts: reporter.sink.counts,
    diagnostics: reporter.sink.kept,
  };
}
