/**
 * Shared helpers for the synthetic golden fixtures (`test/fixtures/golden-synthetic/<folder>/`):
 * reference results of an independent LCA program for fully made-up models. Used by the engine's
 * golden suite and by importer tests whose imported records must calculate to the same numbers.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { calculate } from '../../src/core/engine/calculate';
import type { LcaModel } from '../../src/core/engine/model';
import { INDICATOR_STEPS, type IndicatorStepName } from '../../src/core/engine/lcia';
import { inventoryTable, substanceContributionTable } from '../../src/core/engine/results';
import {
  createUnitTable,
  type Method,
  toReference,
  type CalculationSetup,
  type Unit,
  type UnitTable,
} from '../../src/core/model';

const ROOT = fileURLToPath(new URL('../fixtures/golden-synthetic/', import.meta.url));

export interface ExpectedCase {
  readonly experiment: string;
  readonly product: string;
  readonly amount: number;
  readonly unit: string;
  readonly columns: readonly string[];
  /** Inventory tab Indicator other than Inventory (B22), with its category and cut-off %. */
  readonly indicator?: string;
  readonly category?: string;
  readonly perSubCompartment?: boolean;
  readonly cutoff?: number;
  readonly rows: readonly {
    readonly substance: string;
    readonly compartment: string;
    readonly subCompartment?: string;
    readonly unit: string;
    readonly values: readonly number[];
  }[];
}

/**
 * Rounding of one expected value, in reference units. The reference program writes at most 8
 * significant digits, and cuts most values of at least 1E-8 at 12 decimals of the display unit. So:
 * half a unit in the 12th decimal when the value lies on that grid, otherwise half a unit in its
 * 8th significant digit. Zeros are exact.
 */
export function roundingOf(value: number, unit: string, units: UnitTable): number {
  if (value === 0) return 0;
  const factor = units.get(unit)?.factor ?? 1;
  const digits = 0.5 * 10 ** (Math.floor(Math.log10(Math.abs(value))) - 7);
  const x = Math.abs(value) * 1e12;
  const onGrid = Math.abs(x - Math.round(x)) <= 1e-6 * Math.max(1, x);
  return factor * (onGrid ? Math.max(0.5e-12, digits) : digits);
}

/** One of a fixture's model files as an engine model. */
export function loadModel(folder: string, file = 'model.json'): LcaModel {
  const raw = JSON.parse(fs.readFileSync(`${ROOT}${folder}/${file}`, 'utf8')) as {
    units: Unit[];
  } & Omit<LcaModel, 'units'>;
  return { units: createUnitTable(raw.units), libraries: raw.libraries };
}

/**
 * A fixture's `model.json` as an engine model, its `expected.json` cases, and its made-up
 * `method.json` when it has one (B22).
 */
export function loadFixture(folder: string): {
  model: LcaModel;
  cases: readonly ExpectedCase[];
  method?: Method;
} {
  const file = (f: string) => `${ROOT}${folder}/${f}`;
  const read = (f: string): unknown => JSON.parse(fs.readFileSync(file(f), 'utf8'));
  const model = loadModel(folder);
  const cases = (read('expected.json') as { cases: ExpectedCase[] }).cases;
  if (!fs.existsSync(file('method.json'))) return { model, cases };
  return { model, cases, method: (read('method.json') as { method: Method }).method };
}

/** The Analyze setup of one expected case (all switches off, as the experiments ran). */
export function setupOf(c: ExpectedCase, project: string): CalculationSetup {
  return {
    name: c.product,
    calculation: 'analyze',
    products: [{ amount: c.amount, unit: c.unit, product: c.product, project }],
    perSubCompartment: false,
    excludeInfrastructure: false,
    excludeLongTerm: false,
    chartOptions: {},
  };
}

/**
 * Cells by position (column names may repeat), in reference units; relative 1e-9 plus the cell's
 * export rounding (8 significant digits, e.g. 1.1111111). A cell that is expected to
 * be 0 must be exactly 0, not a round-off residue.
 */
export function expectInventory(model: LcaModel, c: ExpectedCase, units: UnitTable): void {
  const r = calculate(model, setupOf(c, model.libraries[0]!.name), undefined);
  const table = inventoryTable(r);
  expect(table.valueColumns).toEqual(c.columns);
  const keyOf = (s: string, comp: string) => `${s}\t${comp}`.toLowerCase();
  const actual = new Map(table.rows.map((row) => [keyOf(row.key[0]!, row.key[1]!), row]));
  for (const e of c.rows) {
    const a = actual.get(keyOf(e.substance, e.compartment));
    // Our table leaves out a row that is 0 in every column; the reference has it when a process the
    // product names has the substance, also with the amount 0 (B32).
    if (!a && e.values.every((v) => v === 0)) continue;
    expect(a, `${c.product}: row ${e.substance}`).toBeDefined();
    actual.delete(keyOf(e.substance, e.compartment));
    e.values.forEach((v, j) => {
      const want = toReference(v, e.unit, units);
      const got = toReference(a!.values[j]!, a!.unit, units);
      expect(got.unit).toBe(want.unit);
      const label = `${c.product}: ${e.substance}, column ${j} (${c.columns[j]})`;
      expect(Math.abs(got.value - want.value), label).toBeLessThanOrEqual(
        v === 0 ? 0 : 1e-9 * Math.abs(want.value) + roundingOf(v, e.unit, units) + 1e-15,
      );
    });
  }
  // There is no other non-zero row.
  expect([...actual.keys()], `${c.product}: extra rows`).toEqual([]);
}

/**
 * An Inventory tab Indicator case (B22): `substanceContributionTable` for the case's
 * indicator, category, per-sub-compartment switch and cut-off, row for row in the reference order
 * (Total of all compartments, Remaining substances, then A-Z), same units, cells as above.
 */
export function expectSubstanceContribution(
  model: LcaModel,
  method: Method,
  nwSet: string | undefined,
  c: ExpectedCase,
  units: UnitTable,
): void {
  const step = c.indicator as IndicatorStepName;
  expect(INDICATOR_STEPS).toContain(step);
  const r = calculate(
    model,
    {
      ...setupOf(c, model.libraries[0]!.name),
      method: { method: method.name, ...(nwSet !== undefined && { nwSet }) },
    },
    method,
  );
  const table = substanceContributionTable(
    r,
    {
      step,
      ...(c.category !== undefined && { category: c.category }),
      cutoff: (c.cutoff ?? 0) / 100,
    },
    c.perSubCompartment ?? false,
  );
  expect(table.valueColumns).toEqual(c.columns);
  expect(table.header.indicator).toBe(step);
  expect(table.header.fields['Category']).toBe(c.category);
  expect(table.header.fields['Cut-off']).toBe(`${c.cutoff ?? 0} %`);
  const keyOf = (k: readonly string[]) => k.join('\t').toLowerCase();
  const want = c.rows.map((e) =>
    c.perSubCompartment
      ? [e.substance, e.compartment, e.subCompartment ?? '']
      : [e.substance, e.compartment],
  );
  expect(
    table.rows.map((x) => keyOf(x.key)),
    `${c.product}: rows`,
  ).toEqual(want.map(keyOf));
  c.rows.forEach((e, i) => {
    const a = table.rows[i]!;
    expect(a.unit, `${c.product}: unit of ${e.substance}`).toBe(e.unit);
    e.values.forEach((v, j) => {
      const label = `${c.product}: ${e.substance}, column ${j} (${c.columns[j]})`;
      expect(Math.abs(a.values[j]! - v), label).toBeLessThanOrEqual(
        v === 0 ? 0 : 1e-9 * Math.abs(v) + roundingOf(v, e.unit, units) + 1e-15,
      );
    });
  });
}
