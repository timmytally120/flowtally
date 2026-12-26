import {
  COMPARTMENT_SPELLINGS,
  UNSPECIFIED,
  countingDamageCategory,
  parameterSetTexts,
  type CalculationSetup,
  type ResultHeader,
  type ResultRow,
  type ResultTable,
} from '../model';
import { activityLabels } from './labels';
import { defaultIndicator, resolveIndicator, type IndicatorChoice } from './lcia/indicators';
import type { CompiledMethod, Indicator, ImpactSteps } from './lcia/types';
import type { UntypedMaterial } from './stages';
import { isProductStage, type Activity, type FlowKey } from './types';

/** A value column as the tables read it (`ResultColumn` without what only its network needs). */
export interface TableColumn {
  readonly name: string;
  /** By `system.activities`. */
  readonly scaling: Float64Array;
  /** By `system.flows`. */
  readonly inventory: Float64Array;
  readonly impacts?: ImpactSteps;
  /** The column's own `TableSource.perUnitImpacts`, where the columns come from different calculations. */
  readonly perUnitImpacts?: readonly Float64Array[];
}

/** What the result tables need: a `CalculationResult`, or several joined (`SetupResult`). */
export interface TableSource {
  readonly setup: CalculationSetup;
  readonly system: { readonly activities: readonly Activity[]; readonly flows: readonly FlowKey[] };
  readonly method?: CompiledMethod;
  readonly columns: readonly TableColumn[];
  /** Characterised direct flows per unit of each activity: one row per impact category. */
  readonly perUnitImpacts?: readonly Float64Array[];
  /** Indices into `system.flows`: no factor, and not zero in some column. */
  readonly missingCf: readonly number[];
  readonly untypedMaterials: readonly UntypedMaterial[];
}

/** The result tables of a calculation, in reference units. */
export interface ResultTables {
  readonly inventory: ResultTable;
  readonly characterization?: ResultTable;
  readonly damage?: ResultTable;
  readonly normalization?: ResultTable;
  readonly weighting?: ResultTable;
}

const yesNo = (on: boolean) => (on ? 'Yes' : 'No');

/** The setup's switches as the tables' headers name them. */
export const PER_SUB_COMPARTMENT = 'Per sub-compartment';
export const EXCLUDE_INFRASTRUCTURE = 'Exclude infrastructure processes';
export const EXCLUDE_LONG_TERM = 'Exclude long-term emissions';

/** `fields`: what this table adds to the switches every table of the calculation has. */
function header(
  r: TableSource,
  results: string,
  indicator: string,
  fields: ResultHeader['fields'] = {},
): ResultHeader {
  const s = r.setup;
  const sets = s.parameterSets;
  return {
    calculation: s.calculation,
    results,
    products: s.products.map((p) => ({
      amount: p.amount,
      unit: p.unit,
      product: p.product,
      project: p.project,
    })),
    ...(s.method && { method: s.method }),
    ...(sets?.sets.length && {
      parameterSets: sets.sets.map((set, i) => ({
        name: set.name,
        values: parameterSetTexts(sets, i),
      })),
    }),
    indicator,
    defaultUnits: true,
    fields: {
      ...fields,
      [EXCLUDE_INFRASTRUCTURE]: yesNo(s.excludeInfrastructure),
      [EXCLUDE_LONG_TERM]: yesNo(s.excludeLongTerm),
    },
  };
}

/**
 * Inventory rows per (substance, compartment), summing sub-compartments, unless `perSubCompartment`
 * keeps them apart (as a third key column). Rows that are zero in every column are left out; rows
 * are sorted by substance, then compartment.
 */
export function inventoryTable(
  r: TableSource,
  perSubCompartment = r.setup.perSubCompartment,
): ResultTable {
  const groups = new Map<string, { key: string[]; unit: string; values: number[] }>();
  r.system.flows.forEach((f, i) => {
    const comp = COMPARTMENT_SPELLINGS[f.compartment].short;
    // An unspecified sub-compartment is left blank.
    const sub = f.subCompartment === UNSPECIFIED ? '' : f.subCompartment;
    const key = perSubCompartment ? [f.substance, comp, sub] : [f.substance, comp];
    const id = [...key.map((k) => k.toLowerCase()), f.unit].join('\t');
    let g = groups.get(id);
    if (!g) {
      g = { key, unit: f.unit, values: r.columns.map(() => 0) };
      groups.set(id, g);
    }
    r.columns.forEach((c, j) => (g.values[j]! += c.inventory[i]!));
  });
  const rows: ResultRow[] = [...groups.values()]
    .filter((g) => g.values.some((v) => v !== 0))
    .sort(
      (a, b) =>
        a.key[0]!.localeCompare(b.key[0]!) ||
        a.key.slice(1).join().localeCompare(b.key.slice(1).join()),
    );
  return {
    header: header(r, 'Inventory', 'Inventory', {
      [PER_SUB_COMPARTMENT]: yesNo(perSubCompartment),
    }),
    keyColumns: perSubCompartment
      ? ['Substance', 'Compartment', 'Subcompartment']
      : ['Substance', 'Compartment'],
    valueColumns: r.columns.map((c) => c.name),
    rows,
  };
}

/** The first row of a substance contribution table, and the row the cut-off groups into (B22). */
export const SUBSTANCE_TOTAL = 'Total of all compartments';
export const REMAINING_SUBSTANCES = 'Remaining substances';

export interface InventoryIndicator extends IndicatorChoice {
  /** Fraction 0-1 of |Total| in `column`: rows below it are summed into `Remaining substances`. */
  readonly cutoff?: number;
  /** The value column the cut-off refers to (default 0, the Total). */
  readonly column?: number;
}

/** `20 %`, `0.5 %`: a cut-off fraction as a table's header writes it. */
function percentText(fraction: number): string {
  return `${Number((fraction * 100).toPrecision(12))} %`;
}

/**
 * Substance contribution (B22): the inventory characterised for one indicator, the Inventory tab
 * with an Indicator other than Amount. Each flow is characterised on its own sub-compartment's
 * factor (the `(unspecified)` fallback as everywhere), then flows are grouped as in
 * `inventoryTable`: summed over sub-compartments unless `perSubCompartment`. So a summed row is not
 * the summed amount times one factor. Every substance in the inventory is listed, those without a
 * factor at 0. The first row is `Total of all compartments`; rows below the cut-off share of
 * |Total| (zeros too, once there is a cut-off) are summed into `Remaining substances`, right after
 * it, and the Total is unchanged. Rows are A-Z by substance, then compartment.
 */
export function substanceContributionTable(
  r: TableSource,
  ind: InventoryIndicator,
  perSubCompartment = r.setup.perSubCompartment,
): ResultTable {
  const m = r.method;
  if (!m) throw new Error('Inventory by indicator needs a method');
  const { step, category, unit, valueFor } = resolveIndicator(m, ind);
  const zero = new Float64Array(m.impactCategories.length);

  const groups = new Map<string, { key: string[]; values: number[] }>();
  r.system.flows.forEach((f, i) => {
    if (!r.columns.some((c) => c.inventory[i] !== 0)) return;
    const comp = COMPARTMENT_SPELLINGS[f.compartment].short;
    const sub = f.subCompartment === UNSPECIFIED ? '' : f.subCompartment;
    const key = perSubCompartment ? [f.substance, comp, sub] : [f.substance, comp];
    const id = key.map((k) => k.toLowerCase()).join('\t');
    let g = groups.get(id);
    if (!g) {
      g = { key, values: r.columns.map(() => 0) };
      groups.set(id, g);
    }
    // The steps are linear, so a flow's value is its amount times its value per unit.
    const v = valueFor(m.factorsFor(f) ?? zero);
    r.columns.forEach((c, j) => (g.values[j]! += v * c.inventory[i]!));
  });
  const body = [...groups.values()].sort(
    (a, b) =>
      a.key[0]!.localeCompare(b.key[0]!) ||
      a.key.slice(1).join().localeCompare(b.key.slice(1).join()),
  );
  const blank = perSubCompartment ? ['', ''] : [''];
  const total = r.columns.map((_, j) => body.reduce((s, g) => s + g.values[j]!, 0));
  const c0 = ind.column ?? 0;
  const col = Number.isInteger(c0) && c0 >= 0 && c0 < r.columns.length ? c0 : 0;
  const cutoff = Number.isFinite(ind.cutoff) ? Math.min(1, Math.max(0, ind.cutoff!)) : 0;
  const limit = cutoff * Math.abs(total[col] ?? 0);
  const kept: ResultRow[] = [];
  const remaining = r.columns.map(() => 0);
  let grouped = 0;
  for (const g of body) {
    if (cutoff > 0 && Math.abs(g.values[col]!) < limit) {
      grouped++;
      g.values.forEach((v, j) => (remaining[j]! += v));
    } else kept.push({ key: g.key, unit, values: g.values });
  }
  const rows: ResultRow[] = [{ key: [SUBSTANCE_TOTAL, ...blank], unit, values: total }];
  if (grouped > 0) rows.push({ key: [REMAINING_SUBSTANCES, ...blank], unit, values: remaining });
  rows.push(...kept);
  return {
    header: header(r, 'Inventory', step, {
      ...(category !== undefined && { Category: category }),
      [PER_SUB_COMPARTMENT]: yesNo(perSubCompartment),
      'Cut-off': percentText(cutoff),
    }),
    keyColumns: perSubCompartment
      ? ['Substance', 'Compartment', 'Subcompartment']
      : ['Substance', 'Compartment'],
    valueColumns: r.columns.map((c) => c.name),
    rows,
  };
}

/**
 * Checks: the substances in this result that the method doesn't characterise, with their
 * amount per column (`r.missingCf`, already limited to flows in the result). Always split by
 * sub-compartment, as factors are; sorted by |first column|, largest first.
 */
export function checksTable(r: TableSource): ResultTable {
  const rows: ResultRow[] = r.missingCf
    .map((i) => {
      const f = r.system.flows[i]!;
      return {
        key: [
          f.substance,
          COMPARTMENT_SPELLINGS[f.compartment].short,
          f.subCompartment === UNSPECIFIED ? '' : f.subCompartment,
        ],
        unit: f.unit,
        values: r.columns.map((c) => c.inventory[i]!),
      };
    })
    .sort(
      (a, b) =>
        Math.abs(b.values[0] ?? 0) - Math.abs(a.values[0] ?? 0) ||
        a.key.join('\t').localeCompare(b.key.join('\t')),
    );
  return {
    header: header(r, 'Checks', 'Checks'),
    keyColumns: ['Substance', 'Compartment', 'Subcompartment'],
    valueColumns: r.columns.map((c) => c.name),
    rows,
  };
}

/**
 * Checks: the materials by mass without a waste type, with the assembly each is in. A list
 * of names, without value columns.
 */
export function untypedMaterialsTable(r: TableSource): ResultTable {
  return {
    header: header(r, 'Checks', 'Materials without waste type'),
    keyColumns: ['Material', 'Project', 'Used in'],
    valueColumns: [],
    rows: r.untypedMaterials.map((m) => ({
      key: [m.material, m.library, m.usedIn],
      unit: '',
      values: [],
    })),
  };
}

function impactTable(
  r: TableSource,
  indicator: string,
  keyColumn: string,
  names: readonly { name: string; unit: string }[],
  pick: (s: ImpactSteps) => Float64Array | undefined,
  total?: { unit: string; pick: (s: ImpactSteps) => number | undefined },
): ResultTable | undefined {
  const steps = r.columns.map((c) => c.impacts);
  if (steps.some((s) => !s || !pick(s))) return undefined;
  const rows: ResultRow[] = [];
  if (total) {
    rows.push({ key: ['Total'], unit: total.unit, values: steps.map((s) => total.pick(s!) ?? 0) });
  }
  names.forEach((n, i) =>
    rows.push({ key: [n.name], unit: n.unit, values: steps.map((s) => pick(s!)![i] ?? 0) }),
  );
  return {
    header: header(r, 'Impact assessment', indicator),
    keyColumns: [keyColumn],
    valueColumns: r.columns.map((c) => c.name),
    rows,
  };
}

/**
 * Damage, normalisation and weighting split by impact category (the "Per impact category" switch):
 * each impact category's share of its damage category's result, in that damage category's unit
 * (normalisation: dimensionless; weighting: the weighting unit). Impact categories that belong to
 * no damage category are left out. The steps are linear, so a category's share is the method's
 * chain applied to that category's result alone.
 */
export function perImpactCategorySteps(
  m: CompiledMethod,
  characterization: Float64Array,
): {
  indicators: Indicator[];
  damage?: Float64Array;
  normalization?: Float64Array;
  weighting?: Float64Array;
} {
  const countedIn = countingDamageCategory(m.method.damageCategories);
  const unitOf = (impactCategory: string): string | undefined =>
    m.method.damageCategories[countedIn(impactCategory) ?? -1]?.unit;
  const kept = m.impactCategories
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => unitOf(c.name) !== undefined);
  const sum = (v: Float64Array | undefined) => (v ? v.reduce((s, x) => s + x, 0) : undefined);
  const out = kept.map(({ i }) => {
    const h = new Float64Array(characterization.length);
    h[i] = characterization[i]!;
    const s = m.assess(h);
    return {
      damage: sum(s.damage),
      normalization: sum(s.normalization),
      weighting: sum(s.weighting),
    };
  });
  const column = (pick: (o: (typeof out)[number]) => number | undefined) =>
    out.length > 0 && out.every((o) => pick(o) !== undefined)
      ? Float64Array.from(out, (o) => pick(o)!)
      : undefined;
  const damage = column((o) => o.damage);
  const normalization = column((o) => o.normalization);
  const weighting = column((o) => o.weighting);
  return {
    indicators: kept.map(({ c }) => ({ name: c.name, unit: unitOf(c.name)! })),
    ...(damage && { damage }),
    ...(normalization && { normalization }),
    ...(weighting && { weighting }),
  };
}

export interface ResultTableOptions {
  /** Damage, normalisation and weighting rows per impact category instead of per damage category. */
  readonly perImpactCategory?: boolean;
}

export function resultTables(r: TableSource, options: ResultTableOptions = {}): ResultTables {
  const m = r.method;
  const inventory = inventoryTable(r);
  if (!m) return { inventory };
  if (options.perImpactCategory && m.damageCategories.length > 0) {
    return perCategoryTables(r, m, inventory);
  }
  const nwKey = m.damageCategories.length > 0 ? 'Damage category' : 'Impact category';
  const wUnit = m.weightingUnit ?? '';
  const characterization = impactTable(
    r,
    'Characterization',
    'Impact category',
    m.impactCategories,
    (s) => s.characterization,
  );
  const damage = impactTable(
    r,
    'Damage assessment',
    'Damage category',
    m.damageCategories,
    (s) => s.damage,
  );
  const normalization = impactTable(
    r,
    'Normalization',
    nwKey,
    m.nwCategories.map((c) => ({ name: c.name, unit: '' })),
    (s) => s.normalization,
  );
  const weighting = impactTable(
    r,
    'Weighting',
    nwKey,
    m.nwCategories.map((c) => ({ name: c.name, unit: wUnit })),
    (s) => s.weighting,
    { unit: wUnit, pick: (s) => s.singleScore },
  );
  return {
    inventory,
    ...(characterization && { characterization }),
    ...(damage && { damage }),
    ...(normalization && { normalization }),
    ...(weighting && { weighting }),
  };
}

function perCategoryTables(
  r: TableSource,
  m: CompiledMethod,
  inventory: ResultTable,
): ResultTables {
  const split = r.columns.map((c) => perImpactCategorySteps(m, c.impacts!.characterization));
  const names = split[0]?.indicators ?? [];
  const wUnit = m.weightingUnit ?? '';
  const table = (
    indicator: string,
    pick: (s: (typeof split)[number]) => Float64Array | undefined,
    unit: (i: number) => string,
    total?: (c: number) => number,
  ): ResultTable | undefined => {
    if (split.length === 0 || split.some((s) => !pick(s))) return undefined;
    const rows: ResultRow[] = [];
    if (total) {
      rows.push({ key: ['Total'], unit: wUnit, values: r.columns.map((_, c) => total(c)) });
    }
    names.forEach((n, i) =>
      rows.push({ key: [n.name], unit: unit(i), values: split.map((s) => pick(s)![i]!) }),
    );
    return {
      header: header(r, 'Impact assessment', indicator, { 'Per impact category': 'Yes' }),
      keyColumns: ['Impact category'],
      valueColumns: r.columns.map((c) => c.name),
      rows,
    };
  };
  const characterization = impactTable(
    r,
    'Characterization',
    'Impact category',
    m.impactCategories,
    (s) => s.characterization,
  );
  const damage = table(
    'Damage assessment',
    (s) => s.damage,
    (i) => names[i]!.unit,
  );
  const normalization = table(
    'Normalization',
    (s) => s.normalization,
    () => '',
  );
  const weighting = table(
    'Weighting',
    (s) => s.weighting,
    () => wUnit,
    (c) => r.columns[c]!.impacts!.singleScore ?? 0,
  );
  return {
    inventory,
    ...(characterization && { characterization }),
    ...(damage && { damage }),
    ...(normalization && { normalization }),
    ...(weighting && { weighting }),
  };
}

/**
 * Each activity's own direct contribution: scaling × its characterised direct flows, taken through
 * the method's steps to one indicator (default: the single score, else the first impact category),
 * per value column (B25). The first row is `Total of all processes`; every activity that runs
 * (non-zero scaling) in some column follows, zeros included, except product stages. Rows sum to the
 * total.
 */
export function processContributionTable(r: TableSource, indicator?: IndicatorChoice): ResultTable {
  const m = r.method;
  if (!m) throw new Error('Process contribution needs a method');
  const choice = indicator ?? defaultIndicator(m);
  const n = r.system.activities.length;
  const k = m.impactCategories.length;
  const { step, category, unit, valueFor } = resolveIndicator(m, choice);
  const h = new Float64Array(k);
  // Each activity's direct contribution per unit of its output; columns of one calculation share
  // it.
  const perUnitOf = new Map<readonly Float64Array[], Float64Array>();
  const unitValues = r.columns.map((col) => {
    const perUnit = col.perUnitImpacts ?? r.perUnitImpacts;
    if (!perUnit) throw new Error('Process contribution needs a method');
    let values = perUnitOf.get(perUnit);
    if (!values) {
      values = new Float64Array(n);
      for (let j = 0; j < n; j++) {
        for (let c = 0; c < k; c++) h[c] = perUnit[c]![j]!;
        values[j] = valueFor(h);
      }
      perUnitOf.set(perUnit, values);
    }
    return values;
  });
  const perActivity = r.system.activities.map((_, j) =>
    r.columns.map((col, ci) => unitValues[ci]![j]! * col.scaling[j]!),
  );
  const rows: ResultRow[] = [
    {
      key: ['Total of all processes', ''],
      unit,
      values: r.columns.map((_, ci) => perActivity.reduce((s, a) => s + a[ci]!, 0)),
    },
  ];
  // One row per process, and one per waste scenario and project: a scenario reached from two lines
  // is two columns but one row (B7-XP). Two processes that supply the same
  // product name stay apart.
  const label = activityLabels(r);
  const scenarios = new Map<string, number[]>();
  r.system.activities.forEach((a, j) => {
    // Product stages have no direct flows, so they have no row (B11, B7-XP); every waste scenario
    // reached is listed under its name, at 0.
    if (isProductStage(a)) return;
    if (!r.columns.some((col) => col.scaling[j] !== 0)) return;
    const id = `${a.product}\u0000${a.library}`;
    const values = a.source.kind === 'virtual' ? scenarios.get(id) : undefined;
    if (values) perActivity[j]!.forEach((v, ci) => (values[ci]! += v));
    else {
      const own = [...perActivity[j]!];
      if (a.source.kind === 'virtual') scenarios.set(id, own);
      rows.push({ key: [label(j), a.library], unit, values: own });
    }
  });
  return {
    header: header(r, 'Process contribution', step, {
      ...(category !== undefined && { Category: category }),
    }),
    keyColumns: ['Process', 'Project'],
    valueColumns: r.columns.map((c) => c.name),
    rows,
  };
}
