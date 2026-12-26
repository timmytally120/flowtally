import type { ResultRow, ResultTable } from '../../../core/model/results';
import type {
  CalcSummary,
  IndicatorChoiceDto,
  IndicatorStepName,
  ResultTableName,
  UnitInfo,
} from '../../../shared/dto';

/**
 * Damage, normalisation and weighting can be split per impact category only when the method has
 * damage categories (it then has a damage table).
 */
export function hasPerImpactCategory(summary: Pick<CalcSummary, 'tables'>): boolean {
  return summary.tables.includes('damage');
}

export type TabName =
  | Exclude<ResultTableName, 'contribution' | 'checks' | 'wasteTypes'>
  | 'score'
  | 'contribution'
  | 'tree'
  | 'network'
  | 'checks';

/**
 * The result view's tabs for a calculation. Checks comes last, and exists whenever there is a
 * method or a material without a waste type.
 */
export function availableTabs(
  summary: Pick<CalcSummary, 'tables' | 'singleScore' | 'indicatorSteps'>,
): TabName[] {
  const has = (t: ResultTableName) => summary.tables.includes(t);
  const out: TabName[] = [];
  for (const t of [
    'inventory',
    'characterization',
    'damage',
    'normalization',
    'weighting',
  ] as const) {
    if (has(t)) out.push(t);
  }
  if (summary.singleScore && has('weighting')) out.push('score');
  if (has('contribution')) out.push('contribution');
  if (summary.indicatorSteps.length > 0) out.push('tree', 'network');
  if (has('checks') || has('wasteTypes')) out.push('checks');
  return out;
}

/** What the Indicator and Category lists were last set to; `''` is the Inventory tab's Amount. */
export interface IndicatorState {
  step: IndicatorStepName | '';
  category?: string;
}

/**
 * The indicator `v` stands for, or undefined for Amount or a step the method doesn't give. A
 * category the step doesn't have falls back to its first.
 */
export function indicatorChoice(
  steps: CalcSummary['indicatorSteps'],
  v: IndicatorState,
): IndicatorChoiceDto | undefined {
  const s = steps.find((x) => x.step === v.step);
  if (!s) return undefined;
  const category = (s.categories.find((c) => c.name === v.category) ?? s.categories[0])?.name;
  return { step: s.step, ...(category !== undefined && { category }) };
}

/** Where Process contribution, Tree and Network start: the single score, else the first category. */
export function initialIndicator(steps: CalcSummary['indicatorSteps']): IndicatorState {
  const start = steps.find((s) => s.step === 'Single score') ?? steps[0];
  return { step: start?.step ?? '' };
}

/** A number with its unit, if it has one (normalised results don't). */
export function withUnit(value: string, unit: string): string {
  return unit ? `${value} ${unit}` : value;
}

export type SortKey =
  { kind: 'key'; index: number } | { kind: 'unit' } | { kind: 'value'; index: number };

export interface RowFilter {
  text?: string;
  /** Exact match on the key column at `compartmentIndex` (default 1). */
  compartment?: string;
  compartmentIndex?: number;
}

/** Rows whose key columns contain every word of `text`, optionally limited to one compartment. */
export function filterRows(rows: readonly ResultRow[], f: RowFilter): ResultRow[] {
  const words = (f.text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const ci = f.compartmentIndex ?? 1;
  const comp = f.compartment;
  return rows.filter((r) => {
    if (comp !== undefined && comp !== '' && r.key[ci] !== comp) return false;
    if (words.length === 0) return true;
    const hay = r.key.join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Stable sort; text columns by locale, value columns numerically. */
export function sortRows(
  rows: readonly ResultRow[],
  key: SortKey | undefined,
  dir: 'asc' | 'desc',
): ResultRow[] {
  if (!key) return [...rows];
  const sign = dir === 'asc' ? 1 : -1;
  const idx = rows.map((r, i) => ({ r, i }));
  idx.sort((a, b) => {
    let c: number;
    if (key.kind === 'value') c = (a.r.values[key.index] ?? 0) - (b.r.values[key.index] ?? 0);
    else {
      const x = key.kind === 'unit' ? a.r.unit : (a.r.key[key.index] ?? '');
      const y = key.kind === 'unit' ? b.r.unit : (b.r.key[key.index] ?? '');
      c = x.localeCompare(y, 'en', { sensitivity: 'base' });
    }
    return c !== 0 ? c * sign : a.i - b.i;
  });
  return idx.map((e) => e.r);
}

/** Distinct values of one key column, sorted. */
export function distinctKeys(rows: readonly ResultRow[], index: number): string[] {
  return [...new Set(rows.map((r) => r.key[index] ?? ''))].sort((a, b) => a.localeCompare(b));
}

export interface ScaledRow {
  unit: string;
  values: number[];
}

const isPowerOfTen = (f: number) => {
  const l = Math.log10(f);
  return Number.isFinite(l) && Math.abs(l - Math.round(l)) < 1e-9;
};

/**
 * Picks a unit of the same quantity so the row's largest |value| lies in [1, 1000), preferring
 * decimal prefixes; returns the row unchanged when none fits or the unit is unknown.
 */
export function readableRow(row: ResultRow, units: readonly UnitInfo[]): ScaledRow {
  const same: ScaledRow = { unit: row.unit, values: [...row.values] };
  const cur = units.find((u) => u.name === row.unit);
  if (!cur || cur.factor === 0) return same;
  const max = Math.max(0, ...row.values.map((v) => Math.abs(v)));
  if (max === 0 || !Number.isFinite(max)) return same;
  let cands = units.filter(
    (u) => u.quantity === cur.quantity && u.referenceUnit === cur.referenceUnit && u.factor > 0,
  );
  const decimal = cands.filter((u) => isPowerOfTen(u.factor));
  if (decimal.length > 0) cands = decimal;
  const fits = cands
    .map((u) => ({ u, scale: cur.factor / u.factor }))
    .filter(({ scale }) => {
      const m = max * scale;
      return m >= 1 && m < 1000;
    })
    .sort((a, b) => b.u.factor - a.u.factor);
  const best = fits[0];
  if (!best) return same;
  return { unit: best.u.name, values: row.values.map((v) => v * best.scale) };
}

// ---- charts ---------------------------------------------------------------------------------

export interface BarData {
  categories: string[];
  units: string[];
  series: { name: string; values: number[] }[];
}

/** Chart series from an impact table; `columns` are value-column indexes (default all). */
export function tableToBars(table: ResultTable, columns?: readonly number[]): BarData {
  const cols = columns ?? table.valueColumns.map((_, i) => i);
  const rows = table.rows.filter((r) => r.key[0] !== 'Total');
  return {
    categories: rows.map((r) => r.key[0] ?? ''),
    units: rows.map((r) => r.unit),
    series: cols.map((c) => ({
      name: table.valueColumns[c] ?? '',
      values: rows.map((r) => r.values[c] ?? 0),
    })),
  };
}

/** Single-score segments: weighting rows except `Total`, one value per column. */
export function scoreSegments(table: ResultTable): { name: string; values: number[] }[] {
  return table.rows
    .filter((r) => r.key[0] !== 'Total')
    .map((r) => ({ name: r.key[0] ?? '', values: [...r.values] }));
}

/** Analyze charts: the Total per category and one stacked segment per other column. */
export interface AnalyzeStacks {
  categories: string[];
  units: string[];
  totals: number[];
  segments: { name: string; values: number[] }[];
}

/**
 * An Analyze impact table as stacks: column 0 is the Total; the others (the product's own column
 * and one per input) are the segments, which sum to it.
 */
export function analyzeStacks(table: ResultTable): AnalyzeStacks {
  const rows = table.rows.filter((r) => r.key[0] !== 'Total');
  return {
    categories: rows.map((r) => r.key[0] ?? ''),
    units: rows.map((r) => r.unit),
    totals: rows.map((r) => r.values[0] ?? 0),
    segments: table.valueColumns.slice(1).map((name, i) => ({
      name,
      values: rows.map((r) => r.values[i + 1] ?? 0),
    })),
  };
}

// ---- process contribution ---------------------------------------------------------

/** The first row of a process contribution table. */
export const CONTRIBUTION_TOTAL = 'Total of all processes';

export interface ContributionOptions {
  /** The value column that orders the rows and that shares and the cut-off refer to. */
  column: number;
  /** Fraction 0-1: rows below `cutoff` × |Total| are hidden (0 shows every row, zeros too). */
  cutoff: number;
  text?: string;
  /** The first row's name (default `Total of all processes`). */
  totalKey?: string;
  /** Sum the hidden rows into a row of this name, pinned after the Total (substance contribution). */
  remainingKey?: string;
}

export interface ContributionView {
  /** The table with a `% of <column>` value column first. */
  table: ResultTable;
  /** `Total of all processes`, shown first whatever the sort. */
  pinned: ResultRow | undefined;
  /** With `remainingKey` and rows below the cut-off: their sum, shown right after the Total. */
  remaining: ResultRow | undefined;
  /** The Total and the remaining row, as the grid pins them. */
  pinnedRows: ResultRow[];
  /** Rows at or above the cut-off that match the text, largest |value| first, share first. */
  rows: ResultRow[];
  /** Rows below the cut-off and their sum (in the column's unit). */
  hidden: number;
  hiddenSum: number;
  /** The column's Total; when it is 0 there are no shares and no cut-off applies. */
  total: number;
}

/**
 * The Process contribution tab's view. The export table is complete and in system order; the view
 * pins the Total, orders by size, adds each row's signed share of |Total| (an avoided product's
 * credit is negative) and applies the cut-off.
 */
export function contributionView(table: ResultTable, o: ContributionOptions): ContributionView {
  const col = Math.min(Math.max(0, o.column), Math.max(0, table.valueColumns.length - 1));
  const totalKey = o.totalKey ?? CONTRIBUTION_TOTAL;
  const pinnedRow = table.rows.find((r) => r.key[0] === totalKey);
  const total = pinnedRow?.values[col] ?? 0;
  const share = (v: number) => (total !== 0 ? (v / Math.abs(total)) * 100 : Number.NaN);
  const withShare = (r: ResultRow): ResultRow => ({
    ...r,
    values: [share(r.values[col] ?? 0), ...r.values],
  });
  const limit = total !== 0 ? o.cutoff * Math.abs(total) : 0;
  let hidden = 0;
  let hiddenSum = 0;
  const hiddenValues = table.valueColumns.map(() => 0);
  const kept: { r: ResultRow; i: number }[] = [];
  table.rows.forEach((r, i) => {
    if (r === pinnedRow) return;
    const v = r.values[col] ?? 0;
    if (Math.abs(v) < limit) {
      hidden++;
      hiddenSum += v;
      r.values.forEach((x, j) => (hiddenValues[j]! += x));
    } else kept.push({ r, i });
  });
  const remainingRow: ResultRow | undefined =
    o.remainingKey !== undefined && hidden > 0 && pinnedRow
      ? {
          key: [o.remainingKey, ...pinnedRow.key.slice(1).map(() => '')],
          unit: pinnedRow.unit,
          values: hiddenValues,
        }
      : undefined;
  const pinned = pinnedRow && withShare(pinnedRow);
  const remaining = remainingRow && withShare(remainingRow);
  kept.sort((a, b) => Math.abs(b.r.values[col] ?? 0) - Math.abs(a.r.values[col] ?? 0) || a.i - b.i);
  const ordered = kept.map((k) => k.r);
  return {
    table: {
      ...table,
      valueColumns: [`% of ${table.valueColumns[col] ?? 'Total'}`, ...table.valueColumns],
      rows: table.rows.map(withShare),
    },
    pinned,
    remaining,
    pinnedRows: [pinned, remaining].filter((r): r is ResultRow => r !== undefined),
    rows: filterRows(ordered, { text: o.text ?? '', compartmentIndex: 99 }).map(withShare),
    hidden,
    hiddenSum,
    total,
  };
}

/** The most processes the contribution chart draws, besides `Remaining processes`. */
const CONTRIBUTION_BARS = 15;

/**
 * The contribution chart's bars: the largest `max` rows shown, then `Remaining processes` (every
 * other process, so the bars sum to the Total).
 */
export function contributionBars(
  view: ContributionView,
  column: number,
  max = CONTRIBUTION_BARS,
): { name: string; value: number }[] {
  const bars = view.rows
    .slice(0, max)
    .map((r) => ({ name: r.key[0] ?? '', value: r.values[column + 1] ?? 0 }));
  const rest = view.total - bars.reduce((a, b) => a + b.value, 0);
  const scale = Math.max(Math.abs(view.total), ...bars.map((b) => Math.abs(b.value)));
  if (Math.abs(rest) > scale * 1e-9) bars.push({ name: 'Remaining processes', value: rest });
  return bars;
}

/** A cut-off as the user typed it: `1 %`, `0.05 %`. */
export function percentText(fraction: number): string {
  return `${Number((fraction * 100).toPrecision(6))} %`;
}

/**
 * What a picture of the contribution chart says about its bars: `shown` processes pass the
 * cut-off and the filter, but only the largest are drawn.
 */
export function contributionNote(o: { cutoff: number; text: string; shown: number }): string {
  const filter = o.text.trim();
  return [
    `Cut-off ${percentText(o.cutoff)}`,
    ...(filter ? [`filter "${filter}"`] : []),
    ...(o.shown > CONTRIBUTION_BARS
      ? [`the largest ${CONTRIBUTION_BARS} of ${o.shown} processes`]
      : []),
  ].join(', ');
}

export function calculationType(calculation: CalcSummary['calculation']): string {
  return calculation === 'analyze' ? 'Analyze' : 'Compare';
}

/** `1 kg Paper`: a product line as it was calculated. The amount is written in full. */
export function productText(p: { amount: number; unit: string; product: string }): string {
  return `${p.amount} ${p.unit} ${p.product}`;
}

/**
 * Whether the result's columns are alternatives, to be compared: products, or parameter sets.
 * An Analyze without sets has parts that add up to its first column.
 */
export function isSideBySide(summary: Pick<CalcSummary, 'calculation' | 'parameterSets'>): boolean {
  return summary.calculation === 'compare' || summary.parameterSets !== undefined;
}

/** Products named in the summary line of a result; the details list them all. */
const PRODUCTS_SHOWN = 3;

/**
 * `Analyze 1 kg Paper`, `Compare 1 kg A, 1 kg B`, `Analyze 1 p Bottle with 3 parameter sets`:
 * what a result was calculated for.
 */
export function calculatedText(
  summary: Pick<CalcSummary, 'calculation' | 'products' | 'parameterSets'>,
): string {
  const { products } = summary;
  const shown = products.slice(0, PRODUCTS_SHOWN).map(productText).join(', ');
  const more = products.length - PRODUCTS_SHOWN;
  const n = summary.parameterSets?.sets.length ?? 0;
  const sets = n > 0 ? ` with ${n} parameter set${n === 1 ? '' : 's'}` : '';
  return `${calculationType(summary.calculation)} ${shown}${more > 0 ? ` and ${more} more` : ''}${sets}`;
}

/** What a result's switches left out, in words. */
export function excludedText(
  summary: Pick<CalcSummary, 'excludeInfrastructure' | 'excludeLongTerm'>,
): string[] {
  return [
    ...(summary.excludeInfrastructure ? ['infrastructure processes'] : []),
    ...(summary.excludeLongTerm ? ['long-term emissions'] : []),
  ];
}

/**
 * `Analyze 1 kg Paper · ReCiPe / World (2010) · without long-term emissions`: the line under a
 * result's title, and the last line of a chart's picture. `method` is the method's label.
 */
export function calculationLine(
  summary: Parameters<typeof calculatedText>[0] & Parameters<typeof excludedText>[0],
  method: string,
): string {
  const excluded = excludedText(summary);
  return [
    calculatedText(summary),
    method,
    ...(excluded.length > 0 ? [`without ${excluded.join(' and ')}`] : []),
  ].join(' · ');
}
