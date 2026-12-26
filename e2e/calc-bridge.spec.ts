import { expect, test } from '@playwright/test';
import { buildDemoDatabase, DEMO } from '../test/helpers/demo-db';
import { launchApp, type LaunchedApp } from './helpers';

let ctx: LaunchedApp;

test.beforeAll(async () => {
  ctx = await launchApp((dbPath) => void buildDemoDatabase(dbPath));
});
test.afterAll(async () => ctx?.close());

// The calculation worker loads inside Electron and answers over the bridge.
test('calc:run in a worker thread, then results:table', async () => {
  const result = await ctx.page.evaluate(async (demo) => {
    type Lca = {
      invoke(c: string, ...a: unknown[]): Promise<unknown>;
      on(e: string, l: (p: unknown) => void): () => void;
    };
    const lca = (window as unknown as { lca: Lca }).lca;
    const setup = {
      name: demo.analyzeSetup,
      calculation: 'analyze',
      method: { method: demo.method, nwSet: demo.nwSet },
      products: [{ amount: 1, unit: 'p', product: 'Widget', project: demo.project }],
      perSubCompartment: false,
      excludeInfrastructure: false,
      excludeLongTerm: false,
      chartOptions: {},
    };
    const stages: string[] = [];
    const done = new Promise<{ status: string; summary?: { singleScore?: { values: number[] } } }>(
      (resolve) => {
        lca.on('calc:progress', (p) => stages.push((p as { stage: string }).stage));
        lca.on('calc:done', (d) => resolve(d as never));
      },
    );
    const { calcId } = (await lca.invoke('calc:run', { setup })) as { calcId: string };
    const d = await done;
    const table = (await lca.invoke('results:table', { calcId, table: 'damage' })) as {
      rows: { key: string[] }[];
    };
    return {
      status: d.status,
      score: d.summary?.singleScore?.values[0],
      stages,
      damage: table.rows.map((r) => r.key[0]),
    };
  }, DEMO);
  expect(result.status).toBe('ok');
  expect(result.score).toBeGreaterThan(0);
  expect(result.stages.at(-1)).toBe('done');
  expect(result.damage).toEqual(['Human health', 'Ecosystems', 'Resources']);
});
