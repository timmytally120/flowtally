import { runStatus } from './ResultsPage';
import { describe, expect, it } from 'vitest';
import type { ResultRow, ResultTable } from '../../../core/model/results';
import type { CalcSummary, UnitInfo } from '../../../shared/dto';
import { emptySetup, isValid, moveItem, validateSetup } from '../calculate/setup-helpers';
import {
  analyzeStacks,
  availableTabs,
  calculatedText,
  calculationLine,
  contributionBars,
  contributionNote,
  contributionView,
  distinctKeys,
  filterRows,
  hasPerImpactCategory,
  indicatorChoice,
  initialIndicator,
  readableRow,
  scoreSegments,
  sortRows,
  tableToBars,
  withUnit,
} from './result-helpers';

const rows: ResultRow[] = [
  { key: ['Carbon dioxide', 'Raw'], unit: 'kg', values: [5, 1] },
  { key: ['Methane', 'Air'], unit: 'kg', values: [0.001, 2] },
  { key: ['Crude oil', 'Raw'], unit: 'kg', values: [-3, 3] },
];

const units: UnitInfo[] = [
  { name: 'kg', quantity: 'Mass', factor: 1, referenceUnit: 'kg' },
  { name: 'g', quantity: 'Mass', factor: 0.001, referenceUnit: 'kg' },
  { name: 'mg', quantity: 'Mass', factor: 1e-6, referenceUnit: 'kg' },
  { name: 'ton', quantity: 'Mass', factor: 1000, referenceUnit: 'kg' },
  { name: 'lb', quantity: 'Mass', factor: 0.4536, referenceUnit: 'kg' },
  { name: 'MJ', quantity: 'Energy', factor: 1, referenceUnit: 'MJ' },
];

describe('filterRows', () => {
  it('matches words and compartment', () => {
    expect(filterRows(rows, { text: 'methane' })).toHaveLength(1);
    expect(filterRows(rows, { text: 'raw' })).toHaveLength(2);
    expect(filterRows(rows, { compartment: 'Raw' })).toHaveLength(2);
    expect(filterRows(rows, { text: 'oil', compartment: 'Air' })).toHaveLength(0);
    expect(filterRows(rows, {})).toHaveLength(3);
  });
  it('lists compartments', () => {
    expect(distinctKeys(rows, 1)).toEqual(['Air', 'Raw']);
  });
});

describe('sortRows', () => {
  it('sorts by key and value in both directions', () => {
    expect(sortRows(rows, { kind: 'key', index: 0 }, 'asc').map((r) => r.key[0])).toEqual([
      'Carbon dioxide',
      'Crude oil',
      'Methane',
    ]);
    expect(sortRows(rows, { kind: 'value', index: 0 }, 'desc').map((r) => r.values[0])).toEqual([
      5, 0.001, -3,
    ]);
    expect(sortRows(rows, undefined, 'asc')).toEqual(rows);
  });
});

describe('readableRow', () => {
  it('chooses a decimal unit with the largest value in [1, 1000)', () => {
    const r = readableRow({ key: ['x'], unit: 'kg', values: [0.0025, 0.0001] }, units);
    expect(r.unit).toBe('g');
    expect(r.values[0]).toBeCloseTo(2.5);
  });
  it('keeps the row when the unit is unknown, zero or already readable', () => {
    expect(readableRow({ key: ['x'], unit: 'p', values: [1e-9] }, units).unit).toBe('p');
    expect(readableRow({ key: ['x'], unit: 'kg', values: [0, 0] }, units).unit).toBe('kg');
    expect(readableRow({ key: ['x'], unit: 'kg', values: [12] }, units).unit).toBe('kg');
  });
  it('goes up to larger units', () => {
    expect(readableRow({ key: ['x'], unit: 'kg', values: [5000] }, units).unit).toBe('ton');
  });
});

const table: ResultTable = {
  header: {
    calculation: 'analyze',
    results: 'Impact assessment',
    products: [],
    indicator: 'Weighting',
    fields: {},
  },
  keyColumns: ['Impact category'],
  valueColumns: ['Total', 'Widget'],
  rows: [
    { key: ['Total'], unit: 'Pt', values: [3, 3] },
    { key: ['Human health'], unit: 'Pt', values: [1, 1] },
    { key: ['Ecosystems'], unit: 'Pt', values: [2, 2] },
  ],
};

describe('chart shaping', () => {
  it('drops Total and picks columns', () => {
    const b = tableToBars(table, [0]);
    expect(b.categories).toEqual(['Human health', 'Ecosystems']);
    expect(b.series).toEqual([{ name: 'Total', values: [1, 2] }]);
    expect(tableToBars(table).series).toHaveLength(2);
    expect(scoreSegments(table)).toHaveLength(2);
  });
  it('analyzeStacks: Total per category, the other columns as segments', () => {
    const s = analyzeStacks({
      ...table,
      valueColumns: ['Total', 'Widget', 'Steel', 'Avoided heat'],
      rows: [
        { key: ['Climate change'], unit: 'kg CO2 eq', values: [2, 0, 3, -1] },
        { key: ['Acidification'], unit: 'kg SO2 eq', values: [1, 0.5, 0.5, 0] },
      ],
    });
    expect(s.categories).toEqual(['Climate change', 'Acidification']);
    expect(s.units).toEqual(['kg CO2 eq', 'kg SO2 eq']);
    expect(s.totals).toEqual([2, 1]);
    expect(s.segments).toEqual([
      { name: 'Widget', values: [0, 0.5] },
      { name: 'Steel', values: [3, 0.5] },
      { name: 'Avoided heat', values: [-1, 0] },
    ]);
  });
});

describe('contributionView', () => {
  const contribution: ResultTable = {
    header: { ...table.header, results: 'Process contribution', indicator: 'Single score' },
    keyColumns: ['Process', 'Project'],
    valueColumns: ['Total', 'Bottle', 'Granulate'],
    rows: [
      { key: ['Total of all processes', ''], unit: 'Pt', values: [10, 0, 10] },
      { key: ['Bottle', 'P'], unit: 'Pt', values: [0, 0, 0] },
      { key: ['Electricity', 'B'], unit: 'Pt', values: [0.05, 0, 0.05] },
      { key: ['Granulate', 'P'], unit: 'Pt', values: [3, 0, 3] },
      { key: ['Avoided heat', 'B'], unit: 'Pt', values: [-4, 0, -4] },
      { key: ['Terephthalic acid', 'B'], unit: 'Pt', values: [10.95, 0, 10.95] },
    ],
  };
  const names = (rows: readonly ResultRow[]) => rows.map((r) => r.key[0]);

  it('pins the Total and orders by magnitude, credits included', () => {
    const v = contributionView(contribution, { column: 0, cutoff: 0.01 });
    expect(v.pinned?.key[0]).toBe('Total of all processes');
    expect(names(v.rows)).toEqual(['Terephthalic acid', 'Avoided heat', 'Granulate']);
    expect(v.rows.map((r) => r.values[0])).toEqual([109.5, -40, 30]);
    expect(v.pinned?.values[0]).toBe(100);
  });
  it('counts and sums the rows below the cut-off', () => {
    const v = contributionView(contribution, { column: 0, cutoff: 0.01 });
    expect(v.hidden).toBe(2);
    expect(v.hiddenSum).toBeCloseTo(0.05);
    expect(v.table.valueColumns).toEqual(['% of Total', 'Total', 'Bottle', 'Granulate']);
    expect(v.table.rows).toHaveLength(contribution.rows.length);
  });
  it('shows every row, zeros too, at a 0 % cut-off', () => {
    const v = contributionView(contribution, { column: 0, cutoff: 0 });
    expect(v.hidden).toBe(0);
    expect(names(v.rows)).toEqual([
      'Terephthalic acid',
      'Avoided heat',
      'Granulate',
      'Electricity',
      'Bottle',
    ]);
  });
  it('applies no cut-off and no shares when the column Total is 0', () => {
    const v = contributionView(contribution, { column: 1, cutoff: 0.5 });
    expect(v.total).toBe(0);
    expect(v.hidden).toBe(0);
    expect(v.rows).toHaveLength(5);
    expect(Number.isNaN(v.rows[0]?.values[0])).toBe(true);
    expect(v.table.valueColumns[0]).toBe('% of Bottle');
  });
  it('filters by text after the cut-off', () => {
    const v = contributionView(contribution, { column: 0, cutoff: 0.01, text: 'heat' });
    expect(names(v.rows)).toEqual(['Avoided heat']);
    expect(v.hidden).toBe(2);
  });
  // The Inventory tab's indicator views pin Remaining substances after the Total.
  it('sums the rows below the cut-off into a remaining row when asked', () => {
    const substances: ResultTable = {
      ...contribution,
      keyColumns: ['Substance', 'Compartment'],
      rows: contribution.rows.map((r, i) =>
        i === 0 ? { ...r, key: ['Total of all compartments', ''] } : r,
      ),
    };
    const v = contributionView(substances, {
      column: 0,
      cutoff: 0.01,
      totalKey: 'Total of all compartments',
      remainingKey: 'Remaining substances',
    });
    expect(v.pinned?.key[0]).toBe('Total of all compartments');
    expect(v.remaining?.key).toEqual(['Remaining substances', '']);
    expect(v.remaining?.values.slice(1)).toEqual([0.05, 0, 0.05]);
    expect(v.remaining?.values[0]).toBeCloseTo(0.5, 9);
    expect(names(v.pinnedRows)).toEqual(['Total of all compartments', 'Remaining substances']);
    // Nothing below the cut-off: no remaining row.
    const all = contributionView(substances, {
      column: 0,
      cutoff: 0,
      totalKey: 'Total of all compartments',
      remainingKey: 'Remaining substances',
    });
    expect(all.remaining).toBeUndefined();
    expect(all.pinnedRows).toHaveLength(1);
    // Without remainingKey (process contribution) there is never one.
    expect(contributionView(contribution, { column: 0, cutoff: 0.01 }).remaining).toBeUndefined();
  });
  it('contributionBars: the largest rows, then the remaining processes', () => {
    const v = contributionView(contribution, { column: 0, cutoff: 0.01 });
    expect(contributionBars(v, 0, 2)).toEqual([
      { name: 'Terephthalic acid', value: 10.95 },
      { name: 'Avoided heat', value: -4 },
      { name: 'Remaining processes', value: expect.closeTo(3.05, 9) as number },
    ]);
    // Every row shown and nothing hidden: no remaining bar.
    const all = contributionView(contribution, { column: 0, cutoff: 0 });
    expect(contributionBars(all, 0).map((b) => b.name)).not.toContain('Remaining processes');
  });
});

describe('contributionNote', () => {
  it('gives the cut-off, the filter and how many processes are not drawn', () => {
    expect(contributionNote({ cutoff: 0.01, text: ' ', shown: 15 })).toBe('Cut-off 1 %');
    expect(contributionNote({ cutoff: 0.001, text: 'steel ', shown: 40 })).toBe(
      'Cut-off 0.1 %, filter "steel", the largest 15 of 40 processes',
    );
  });
});

describe('hasPerImpactCategory', () => {
  it('offers the switch only for methods with damage categories', () => {
    expect(
      hasPerImpactCategory({
        tables: ['inventory', 'characterization', 'damage', 'weighting', 'contribution'],
      }),
    ).toBe(true);
    expect(
      hasPerImpactCategory({ tables: ['inventory', 'characterization', 'contribution'] }),
    ).toBe(false);
  });
});

describe('availableTabs', () => {
  const indicatorSteps: CalcSummary['indicatorSteps'] = [
    { step: 'Characterization', categories: [{ name: 'GW', unit: 'kg CO2 eq' }] },
  ];
  it('puts Checks last whenever there is a method', () => {
    expect(
      availableTabs({
        tables: ['inventory', 'characterization', 'weighting', 'contribution', 'checks'],
        singleScore: { unit: 'Pt', values: [1] },
        indicatorSteps,
      }),
    ).toEqual([
      'inventory',
      'characterization',
      'weighting',
      'score',
      'contribution',
      'tree',
      'network',
      'checks',
    ]);
    expect(availableTabs({ tables: ['inventory'], indicatorSteps: [] })).toEqual(['inventory']);
    // Materials without a waste type need no method.
    expect(availableTabs({ tables: ['inventory', 'wasteTypes'], indicatorSteps: [] })).toEqual([
      'inventory',
      'checks',
    ]);
  });
});

describe('the Indicator and Category lists', () => {
  const cats = (...names: string[]) => names.map((name) => ({ name, unit: 'u' }));
  const midpoint: CalcSummary['indicatorSteps'] = [
    { step: 'Characterization', categories: cats('GW', 'AP') },
  ];
  const steps: CalcSummary['indicatorSteps'] = [
    ...midpoint,
    { step: 'Damage assessment', categories: cats('HH', 'ED') },
    { step: 'Weighting', categories: cats('HH', 'ED') },
    { step: 'Single score', categories: [] },
  ];

  it('keeps the category for a step that has it, else takes the first', () => {
    const at = (step: Parameters<typeof indicatorChoice>[1]['step'], category?: string) =>
      indicatorChoice(steps, { step, ...(category !== undefined && { category }) });
    expect(at('Weighting', 'ED')).toEqual({ step: 'Weighting', category: 'ED' });
    expect(at('Damage assessment', 'AP')).toEqual({ step: 'Damage assessment', category: 'HH' });
    expect(at('Characterization')).toEqual({ step: 'Characterization', category: 'GW' });
    expect(at('Single score', 'ED')).toEqual({ step: 'Single score' });
    expect(at('')).toBeUndefined();
    expect(at('Normalization', 'ED')).toBeUndefined();
  });

  it('starts at the single score, else at the first impact category', () => {
    expect(indicatorChoice(steps, initialIndicator(steps))).toEqual({ step: 'Single score' });
    expect(indicatorChoice(midpoint, initialIndicator(midpoint))).toEqual({
      step: 'Characterization',
      category: 'GW',
    });
    expect(indicatorChoice([], initialIndicator([]))).toBeUndefined();
  });

  it('leaves out a blank unit', () => {
    expect(withUnit('1.08', '')).toBe('1.08');
    expect(withUnit('10.8', 'B25 e')).toBe('10.8 B25 e');
  });
});

describe('setup validation', () => {
  it('flags missing name, products and amounts', () => {
    const e = validateSetup(emptySetup());
    expect(e.name).toBeDefined();
    expect(e.products).toBeDefined();
    const s = {
      ...emptySetup(),
      name: 'A',
      products: [{ amount: 0, unit: 'p', product: 'W', project: 'P' }],
    };
    expect(validateSetup(s).lines[0]).toBeDefined();
    const ok = { ...s, products: [{ ...s.products[0]!, amount: 2 }] };
    expect(isValid(validateSetup(ok))).toBe(true);
  });
  it('moveItem', () => {
    expect(moveItem([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
    expect(moveItem([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
  });
});

describe('calculatedText', () => {
  const line = (product: string, amount = 1) => ({ amount, unit: 'kg', product, project: 'P' });
  it('names the products with their amounts, the first three of a long list', () => {
    expect(calculatedText({ calculation: 'analyze', products: [line('A', 0.25)] })).toBe(
      'Analyze 0.25 kg A',
    );
    expect(
      calculatedText({ calculation: 'compare', products: ['A', 'B', 'C'].map((n) => line(n)) }),
    ).toBe('Compare 1 kg A, 1 kg B, 1 kg C');
    expect(
      calculatedText({
        calculation: 'compare',
        products: ['A', 'B', 'C', 'D', 'E'].map((n) => line(n)),
      }),
    ).toBe('Compare 1 kg A, 1 kg B, 1 kg C and 2 more');
    const sets = { parameters: [], sets: ['a', 'b'].map((name) => ({ name, values: [] })) };
    expect(
      calculatedText({ calculation: 'analyze', products: [line('A')], parameterSets: sets }),
    ).toBe('Analyze 1 kg A with 2 parameter sets');
  });
});

describe('calculationLine', () => {
  const products = [{ amount: 1, unit: 'kg', product: 'A', project: 'P' }];
  const summary = { calculation: 'analyze' as const, products };
  it('says what was calculated, with which method, and what was left out', () => {
    const off = { excludeInfrastructure: false, excludeLongTerm: false };
    expect(calculationLine({ ...summary, ...off }, 'M / World')).toBe('Analyze 1 kg A · M / World');
    const on = { excludeInfrastructure: true, excludeLongTerm: true };
    expect(calculationLine({ ...summary, ...on }, 'No method')).toBe(
      'Analyze 1 kg A · No method · without infrastructure processes and long-term emissions',
    );
  });
});

describe('runStatus', () => {
  it('says that a finished result is no longer kept', () => {
    const done = { calcId: 'x', status: 'ok' } as const;
    expect(runStatus({ done })).toBe('Done');
    expect(runStatus({ done, dropped: true })).toBe('No longer kept');
    expect(runStatus({})).toBe('Queued');
  });
});
