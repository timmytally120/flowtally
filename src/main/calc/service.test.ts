import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  calculate,
  checksTable,
  processContributionTable,
  resultTables,
  substanceContributionTable,
} from '../../core/engine';
import { listSheets, readXlsxRows } from '../../core/io/xlsx';
import type { CalculationSetup, ResultTable } from '../../core/model';
import type {
  CalcDone,
  CalcProgress,
  IndicatorStepName,
  NetworkDto,
  TreeDto,
} from '../../shared/dto';
import { DatabaseService } from '../services/database';
import { findMethod, findSetup, loadModel } from '../services/model-loader';
import { buildDemoDatabase, DEMO } from '../../../test/helpers/demo-db';
import { CalcJob, TABLE_TITLES, type CalcFailure } from './job';
import { CalcService } from './service';

let dir: string;
let dbPath: string;
let setup: CalculationSetup;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-calc-'));
  dbPath = path.join(dir, 'demo.db');
  buildDemoDatabase(dbPath);
  const svc = DatabaseService.open(dbPath);
  setup = findSetup(svc.db, DEMO.analyzeSetup)!.setup;
  svc.db
    .prepare(
      `INSERT INTO parameters (library_id, scope, kind, name, value, hidden, idx)
       SELECT library_id, scope, kind, 'unused_width', 2, hidden, idx + 1 FROM parameters
       WHERE name = 'steel_mass'`,
    )
    .run();
  svc.close();
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function expected(s: CalculationSetup) {
  const svc = DatabaseService.open(dbPath);
  try {
    const model = loadModel(svc.db, [DEMO.project, DEMO.background]);
    return calculate(model, s, findMethod(svc.db, DEMO.method));
  } finally {
    svc.close();
  }
}

async function sheet(file: string, sheetName: string): Promise<string[][]> {
  const out: string[][] = [];
  for await (const r of readXlsxRows(file, { sheetName })) out.push(r);
  return out;
}

// `npm run demo-db` prints this score, and the packaged app's --self-test can be run against it.
it('the demo database has a known single score', () => {
  expect(expected(setup).columns[0]!.impacts!.singleScore!).toBeCloseTo(0.259336, 6);
});

describe('CalcJob', () => {
  it('matches a direct engine calculation and answers table, network and tree queries', () => {
    const stages: string[] = [];
    const job = CalcJob.run({ calcId: 'x', dbPath, request: { setup } }, (s) => stages.push(s));
    expect(stages).toEqual(['loading', 'building', 'solving', 'impacts']);
    const r = expected(setup);
    const s = job.summary;
    expect(s.libraries).toEqual([DEMO.project, DEMO.background]);
    expect(s.mapping).toBe('off');
    expect(s.columns).toEqual(r.columns.map((c) => c.name));
    expect(s.tables).toEqual([
      'inventory',
      'characterization',
      'damage',
      'normalization',
      'weighting',
      'contribution',
      'checks',
    ]);
    expect(job.table('checks')).toEqual(checksTable(r));
    expect(s.indicatorSteps.at(-1)).toEqual({ step: 'Single score', categories: [] });
    expect(s.singleScore?.values[0]).toBeCloseTo(r.columns[0]!.impacts!.singleScore!, 12);
    expect(s.singleScore!.values[0]).toBeGreaterThan(0);

    const damage = job.query({ kind: 'table', query: { calcId: 'x', table: 'damage' } });
    expect(damage).toEqual(resultTables(r).damage);

    const net = job.query({ kind: 'network', query: { calcId: 'x' } }) as {
      nodes: { product: string; share: number }[];
      root?: number;
    };
    expect(net.nodes[0]!.product).toBe('Widget');
    expect(net.nodes[0]!.share).toBeCloseTo(1, 12);
    expect(net.nodes.map((n) => n.product).sort()).toEqual(
      ['Box', 'Electricity, demo grid', 'Steel, demo', 'Widget'].sort(),
    );

    const tree = job.query({ kind: 'tree', query: { calcId: 'x', maxDepth: 5 } }) as {
      root: { product: string; children: { product: string; children: unknown[] }[] };
    };
    expect(tree.root.product).toBe('Widget');
    const box = tree.root.children.find((c) => c.product === 'Box');
    expect(box?.children).toHaveLength(1);
  });

  // Every column, not just the first, has a network and a tree, at 100 % of its own result.
  it.each([DEMO.analyzeSetup, DEMO.compareSetup])(
    '%s: the network and tree of each column start at its single score',
    (name) => {
      const svc = DatabaseService.open(dbPath);
      const stored = findSetup(svc.db, name)!.setup;
      svc.close();
      const job = CalcJob.run({ calcId: 'c', dbPath, request: { setup: stored } });
      const s = job.summary;
      expect(s.columns.length).toBeGreaterThan(1);
      const tops = s.columns.map((_, column) => {
        const net = job.query({ kind: 'network', query: { calcId: 'c', column } }) as NetworkDto;
        const tree = job.query({ kind: 'tree', query: { calcId: 'c', column } }) as TreeDto;
        const want = s.singleScore!.values[column]!;
        expect(net.nodes[0]!.activity).toBe(net.root);
        expect(net.nodes[0]!.cumulative).toBeCloseTo(want, 12);
        expect(net.nodes[0]!.share).toBeCloseTo(1, 12);
        expect(tree.root.value).toBeCloseTo(want, 12);
        expect(tree.root.share).toBeCloseTo(1, 12);
        return tree.root.product;
      });
      expect(tops).toEqual(
        s.columns.map((c, i) => (i === 0 && stored.calculation === 'analyze' ? 'Widget' : c)),
      );
    },
  );

  // A method used without an NW set has no single score; export must still work.
  it('exports every table of a calculation without a single score', async () => {
    const noSet: CalculationSetup = { ...setup, method: { method: DEMO.method } };
    const job = CalcJob.run({ calcId: 'n', dbPath, request: { setup: noSet } });
    const r = expected(noSet);
    const s = job.summary;
    expect(s.tables).toContain('contribution');
    expect(s.tables).not.toContain('weighting');
    expect(s.singleScore).toBeUndefined();
    // No single score: the views start at the first impact category.
    expect(s.indicatorSteps.map((x) => x.step)).not.toContain('Single score');
    const first = { step: 'Characterization', category: 'Climate change' } as const;
    expect(job.table('contribution')).toEqual(processContributionTable(r, first));
    const net = job.query({ kind: 'network', query: { calcId: 'n' } }) as NetworkDto;
    expect(net.indicator).toEqual({ name: 'Climate change', unit: 'kg CO2 eq' });

    const xlsx = path.join(dir, 'no-set.xlsx');
    job.query({
      kind: 'export',
      query: { calcId: 'n', tables: s.tables, format: 'xlsx', path: xlsx },
    });
    expect((await listSheets(xlsx)).map((x) => x.name)).toEqual(
      s.tables.map((t) => TABLE_TITLES[t]),
    );
    // Checks is written even when it has no rows.
    const checks = await sheet(xlsx, 'Checks');
    expect(checks.at(-1)?.slice(0, 4)).toEqual([
      'Substance',
      'Compartment',
      'Subcompartment',
      'Unit',
    ]);
    const contribution = await sheet(xlsx, 'Process contribution');
    expect(contribution).toContainEqual(['Indicator', 'Characterization']);
    expect(contribution).toContainEqual(['Category', 'Climate change']);
    // The method's library, though the setup names the method alone, and the switches.
    expect(contribution).toContainEqual(['Method library', DEMO.methods]);
    expect(contribution).toContainEqual(['Exclude infrastructure processes', 'No']);
    expect(contribution).toContainEqual(['Exclude long-term emissions', 'No']);

    const csv = path.join(dir, 'no-set.csv');
    const out = job.query({
      kind: 'export',
      query: { calcId: 'n', tables: s.tables, format: 'csv', path: csv },
    }) as { files: string[] };
    expect(out.files).toHaveLength(s.tables.length + 1); // and the Info file
  });

  it('exports the process contribution for the indicator asked for', async () => {
    const job = CalcJob.run({ calcId: 'i', dbPath, request: { setup } });
    const file = path.join(dir, 'indicator.xlsx');
    job.query({
      kind: 'export',
      query: {
        calcId: 'i',
        tables: ['contribution'],
        format: 'xlsx',
        indicator: { step: 'Damage assessment', category: 'Human health' },
        path: file,
      },
    });
    const rows = await sheet(file, 'Process contribution');
    expect(rows).toContainEqual(['Indicator', 'Damage assessment']);
    expect(rows).toContainEqual(['Category', 'Human health']);
    expect(rows.find((x) => x[0] === 'Total of all processes')?.[2]).toBe('DALY');
  });

  // "Human health" is a category of three steps, so a view is kept per step and column.
  it('gives the network and tree the indicator asked for, whatever was shown before', () => {
    const job = CalcJob.run({ calcId: 'h', dbPath, request: { setup } });
    const steps = expected(setup).columns.map((c) => c.impacts!);
    const top = (step: IndicatorStepName, column: number, category?: string) => {
      const query = {
        calcId: 'h',
        column,
        indicator: { step, ...(category !== undefined && { category }) },
      };
      const net = job.query({ kind: 'network', query }) as NetworkDto;
      const tree = job.query({ kind: 'tree', query }) as TreeDto;
      expect(tree.indicator).toEqual(net.indicator);
      expect(tree.root.value).toBeCloseTo(net.nodes[0]!.cumulative, 12);
      return { ...net.indicator, value: tree.root.value };
    };
    // Twice over more views than are kept, so views are dropped and built again.
    for (let round = 0; round < 2; round++) {
      steps.forEach((s, column) => {
        const near = (x: number) => expect.closeTo(x, 12) as number;
        expect(top('Damage assessment', column, 'Human health')).toEqual({
          name: 'Human health',
          unit: 'DALY',
          value: near(s.damage![0]!),
        });
        expect(top('Normalization', column, 'Human health')).toEqual({
          name: 'Human health',
          unit: '',
          value: near(s.normalization![0]!),
        });
        expect(top('Weighting', column, 'Human health')).toEqual({
          name: 'Human health',
          unit: 'Pt',
          value: near(s.weighting![0]!),
        });
        expect(top('Single score', column)).toEqual({
          name: 'Single score',
          unit: 'Pt',
          value: near(s.singleScore!),
        });
      });
    }
    expect(() => top('Damage assessment', 0, 'Climate change')).toThrow(
      /Unknown damage assessment category "Climate change"/,
    );
  });

  // Damage, normalisation and weighting per impact category, on screen and in the export.
  it('answers and exports tables per impact category', async () => {
    const job = CalcJob.run({ calcId: 'p', dbPath, request: { setup } });
    const r = expected(setup);
    const weighting = job.query({
      kind: 'table',
      query: { calcId: 'p', table: 'weighting', perImpactCategory: true },
    }) as ResultTable;
    expect(weighting).toEqual(resultTables(r, { perImpactCategory: true }).weighting);
    expect(weighting.rows.map((x) => x.key[0])).toEqual([
      'Total',
      'Climate change',
      'Acidification',
      'Fossil depletion',
    ]);

    const file = path.join(dir, 'per-category.xlsx');
    job.query({
      kind: 'export',
      query: {
        calcId: 'p',
        tables: job.summary.tables,
        format: 'xlsx',
        perImpactCategory: true,
        path: file,
      },
    });
    const damage = await sheet(file, 'Damage assessment');
    expect(damage).toContainEqual(['Per impact category', 'Yes']);
    expect(damage.map((x) => x[0])).toEqual(
      expect.arrayContaining(['Climate change', 'Acidification', 'Fossil depletion']),
    );
    expect(damage.map((x) => x[0])).not.toContain('Human health');
  });

  // The Inventory tab's indicator views, on screen and in the export.
  it('lists the inventory indicator views and answers and exports them', async () => {
    const job = CalcJob.run({ calcId: 's', dbPath, request: { setup } });
    const r = expected(setup);
    const steps = job.summary.indicatorSteps;
    expect(steps.map((x) => x.step)).toEqual([
      'Characterization',
      'Damage assessment',
      'Normalization',
      'Weighting',
      'Single score',
    ]);
    expect(steps[0]!.categories.map((c) => c.name)).toEqual(
      r.method!.impactCategories.map((c) => c.name),
    );
    expect(steps.at(-1)!.categories).toEqual([]);
    const inventoryIndicator = { step: 'Characterization', category: 'Acidification' } as const;
    const table = job.query({
      kind: 'table',
      query: { calcId: 's', table: 'inventory', inventoryIndicator },
    }) as ResultTable;
    expect(table).toEqual(substanceContributionTable(r, inventoryIndicator));
    expect(table.rows[0]!.key[0]).toBe('Total of all compartments');
    expect(table.rows[0]!.values[0]).toBeCloseTo(r.columns[0]!.impacts!.characterization[1]!, 9);

    const file = path.join(dir, 'inventory-indicator.xlsx');
    job.query({
      kind: 'export',
      query: {
        calcId: 's',
        tables: ['inventory'],
        format: 'xlsx',
        perSubCompartment: true,
        inventoryIndicator: { step: 'Single score', cutoff: 0.2 },
        path: file,
      },
    });
    const rows = await sheet(file, 'Inventory');
    expect(rows).toContainEqual(['Indicator', 'Single score']);
    expect(rows).toContainEqual(['Cut-off', '20 %']);
    expect(rows.map((x) => x[0])).toContain('Remaining substances');
    expect(rows.find((x) => x[0] === 'Substance')).toEqual(
      expect.arrayContaining(['Substance', 'Compartment', 'Subcompartment']),
    );
  });

  // One calculation per set, side by side.
  it('calculates every parameter set, with its own network, and exports the sets’ values', async () => {
    const steel = { level: 'project', library: DEMO.project, name: 'steel_mass' } as const;
    // A parameter per cell: a cell of a sheet holds 32,767 characters at most.
    const width = { ...steel, name: 'unused_width' };
    const box = { ...setup, products: [{ ...setup.products[0]!, product: 'Box' }] };
    const parameterSets = {
      parameters: [steel, width],
      sets: [
        { name: 'Stored', values: [0.4, 2] },
        { name: 'No steel', values: [0, 3] },
      ],
    };
    const progress: [string, number, unknown][] = [];
    const request = { setup: { ...setup, parameterSets } };
    const job = CalcJob.run({ calcId: 'sets', dbPath, request }, (...p) =>
      progress.push([p[0], p[1], p[2]]),
    );
    const s = job.summary;
    expect(s.columns).toEqual(['Stored', 'No steel']);
    expect(s.parameterSets).toEqual(parameterSets);
    expect(s.tables).toContain('contribution');
    const plain = expected(setup).columns[0]!.impacts!.singleScore!;
    expect(s.singleScore!.values[0]).toBeCloseTo(plain, 12);
    // 0.05 kg of steel is left, in the box.
    expect(s.singleScore!.values[1]).toBeLessThan(plain);
    s.columns.forEach((_, column) => {
      const net = job.query({ kind: 'network', query: { calcId: 'sets', column } }) as NetworkDto;
      const tree = job.query({ kind: 'tree', query: { calcId: 'sets', column } }) as TreeDto;
      expect(net.nodes[0]!.cumulative).toBeCloseTo(s.singleScore!.values[column]!, 12);
      expect(tree.root.value).toBeCloseTo(s.singleScore!.values[column]!, 12);
    });
    const fractions = progress.map((p) => p[1]);
    expect([...fractions].sort((a, b) => a - b)).toEqual(fractions);
    expect(progress.map((p) => p[2])).toEqual([
      undefined,
      ...[1, 1, 1, 2, 2, 2].map((number) => ({ number, of: 2 })),
    ]);
    expect(fractions.at(-1)).toBeLessThan(1);
    expect(
      CalcJob.run({ calcId: 'b', dbPath, request: { setup: box } }).summary,
    ).not.toHaveProperty('parameterSets');

    const file = path.join(dir, 'sets.xlsx');
    const query = { calcId: 'sets', tables: s.tables } as const;
    job.query({ kind: 'export', query: { ...query, format: 'xlsx', path: file } });
    const rows = await sheet(file, 'Weighting');
    expect(rows).toContainEqual([
      'Parameter set',
      'Stored',
      'steel_mass (project Demo project) = 0.4',
      'unused_width (project Demo project) = 2',
    ]);
    expect(rows).toContainEqual([
      'Parameter set',
      'No steel',
      'steel_mass (project Demo project) = 0',
      'unused_width (project Demo project) = 3',
    ]);
    expect(rows).toContainEqual(['Damage category', 'Unit', 'Stored', 'No steel']);
    const csv = path.join(dir, 'sets.csv');
    job.query({ kind: 'export', query: { ...query, format: 'csv', path: csv } });
    expect(fs.readFileSync(path.join(dir, 'sets Info.csv'), 'utf8')).toContain(
      'Parameter set,No steel,steel_mass (project Demo project) = 0,unused_width (project Demo project) = 3\r\n',
    );
  });

  it('says which parameter a set can’t change', () => {
    const parameterSets = {
      parameters: [{ level: 'project', library: DEMO.project, name: 'gone' }],
      sets: [{ name: 'A', values: [1] }],
    } as const;
    try {
      CalcJob.run({ calcId: 'g', dbPath, request: { setup: { ...setup, parameterSets } } });
      expect.unreachable();
    } catch (e) {
      expect((e as CalcFailure).message).toBe('The parameter sets need attention');
      expect((e as CalcFailure).diagnostics[0]!.message).toMatch(
        /^Parameter gone \(project Demo project\) doesn't exist any more/,
      );
    }
  });

  it('reports a missing method as a failure with a diagnostic', () => {
    expect(() =>
      CalcJob.run({
        calcId: 'y',
        dbPath,
        request: { setup: { ...setup, method: { method: 'Nope' } } },
      }),
    ).toThrow(/Nope/);
  });
});

describe('CalcService (worker thread)', () => {
  const tsx = pathToFileURL(createRequire(__filename).resolve('tsx')).href;
  const make = (
    events: (CalcProgress | CalcDone)[],
    dropped: string[] = [],
    kept: { keep?: number; keepCalculations?: number } = { keep: 1 },
  ) =>
    new CalcService({
      workerPath: path.resolve(__dirname, '../calc-worker.ts'),
      execArgv: ['--import', tsx],
      dbPath: () => dbPath,
      onProgress: (p) => events.push(p),
      onDone: (d) => events.push(d),
      onDropped: (id) => dropped.push(id),
      ...kept,
    });
  const doneIn = (events: (CalcProgress | CalcDone)[]) => (id: string) =>
    vi.waitFor(
      () => {
        const d = events.find((e): e is CalcDone => 'status' in e && e.calcId === id);
        if (!d) throw new Error('Not done yet');
        return d;
      },
      { timeout: 30_000, interval: 20 },
    );

  it('runs in a worker, reports monotonic progress, answers queries, and evicts old results', async () => {
    const events: (CalcProgress | CalcDone)[] = [];
    const dropped: string[] = [];
    const svc = make(events, dropped);
    try {
      const waitDone = doneIn(events);
      const id = svc.run({ setup });
      const done = await waitDone(id);
      expect(done.status).toBe('ok');
      const fractions = events
        .filter((e): e is CalcProgress => 'fraction' in e && e.calcId === id)
        .map((e) => e.fraction);
      expect(fractions[0]).toBe(0);
      expect(fractions.at(-1)).toBe(1);
      expect([...fractions].sort((a, b) => a - b)).toEqual(fractions);

      const table = await svc.query(id, {
        kind: 'table',
        query: { calcId: id, table: 'weighting' },
      });
      expect(table.rows[0]!.values[0]).toBeCloseTo(done.summary!.singleScore!.values[0]!, 12);

      // keep = 1: a second result drops the first.
      const id2 = svc.run({ setup });
      expect((await waitDone(id2)).status).toBe('ok');
      // The renderer is told, so it doesn't offer a result that can't be opened.
      expect(dropped).toEqual([id]);
      await expect(
        svc.query(id, { kind: 'table', query: { calcId: id, table: 'inventory' } }),
      ).rejects.toThrow(/no longer available/);
    } finally {
      svc.dispose();
    }
    // Closing the database isn't news about one result.
    expect(dropped).toHaveLength(1);
  }, 60_000);

  it('keeps fewer results when they hold many parameter sets', async () => {
    const events: (CalcProgress | CalcDone)[] = [];
    const dropped: string[] = [];
    const svc = make(events, dropped, { keepCalculations: 3 });
    const withSets = (n: number) =>
      ({
        ...setup,
        parameterSets: {
          parameters: [{ level: 'project', library: DEMO.project, name: 'steel_mass' }],
          sets: Array.from({ length: n }, (_, i) => ({ name: `S${i}`, values: [i] })),
        },
      }) as const;
    try {
      const run = async (n: number) => {
        const id = svc.run({ setup: n > 0 ? withSets(n) : setup });
        expect((await doneIn(events)(id)).status).toBe('ok');
        return id;
      };
      const plain = await run(0);
      const two = await run(2);
      expect(dropped).toEqual([]);
      const second = await run(2);
      expect(dropped).toEqual([plain, two]);
      // The newest one stays, however large.
      await run(4);
      expect(dropped).toEqual([plain, two, second]);
    } finally {
      svc.dispose();
    }
  }, 60_000);

  it('finds the parameters a setup uses, in a worker of its own', async () => {
    const svc = make([]);
    try {
      const older = svc.usedParameters({ setup });
      const newer = svc.usedParameters({ setup });
      await expect(older).rejects.toThrow(/newer search/);
      await expect(newer).resolves.toEqual([
        { ref: { level: 'project', library: DEMO.project, name: 'steel_mass' }, value: 0.4 },
      ]);
      expect(svc.running()).toBe(0);
      await expect(svc.usedParameters({ setup, libraries: ['Nope'] })).rejects.toThrow(/Nope/);
      const last = svc.usedParameters({ setup });
      svc.dispose();
      await expect(last).rejects.toThrow(/Another database/);
    } finally {
      svc.dispose();
    }
  }, 60_000);

  it('cancels a running calculation', () => {
    const events: (CalcProgress | CalcDone)[] = [];
    const svc = make(events);
    const id = svc.run({ setup });
    svc.cancel(id);
    const done = events.find((e): e is CalcDone => 'status' in e);
    expect(done).toEqual({ calcId: id, status: 'cancelled' });
    svc.dispose();
  });
});
