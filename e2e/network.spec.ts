import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { CalculationSetup, Method, Process, Unit } from '../src/core/model';
import { DatabaseService } from '../src/main/services/database';
import {
  saveMethod,
  saveProcess,
  saveUnits,
  upsertLibrary,
} from '../src/main/services/repositories';
import { TEST_IDS as T } from '../src/shared/testids';
import { buildDemoDatabase, DEMO } from '../test/helpers/demo-db';
import { appDir, launchApp, type LaunchedApp } from './helpers';

const off = {
  perSubCompartment: false,
  excludeInfrastructure: false,
  excludeLongTerm: false,
  chartOptions: {},
};

/** Calculates a setup through the app's own bridge and opens its result. */
async function openResult(ctx: LaunchedApp, setup: CalculationSetup): Promise<void> {
  const calcId = await ctx.page.evaluate(async (s) => {
    type Lca = {
      invoke(c: string, ...a: unknown[]): Promise<unknown>;
      on(e: string, l: (p: unknown) => void): () => void;
    };
    const lca = (window as unknown as { lca: Lca }).lca;
    const done = new Promise<void>((resolve) => lca.on('calc:done', () => resolve()));
    const { calcId } = (await lca.invoke('calc:run', { setup: s })) as { calcId: string };
    await done;
    return calcId;
  }, setup);
  await ctx.page.evaluate((id) => {
    window.location.hash = `#/results/${id}`;
  }, calcId);
}

test.describe('demo database', () => {
  let ctx: LaunchedApp;
  test.beforeAll(async () => {
    ctx = await launchApp((dbPath) => void buildDemoDatabase(dbPath));
  });
  test.afterAll(async () => ctx?.close());

  const line = (product: string) => ({ amount: 1, unit: 'p', product, project: DEMO.project });

  test('contribution tree and process network of Widget analysis', async () => {
    await openResult(ctx, {
      name: DEMO.analyzeSetup,
      calculation: 'analyze',
      method: { method: DEMO.method, nwSet: DEMO.nwSet },
      products: [line('Widget')],
      ...off,
    });
    await ctx.page.getByTestId(T.resultTab('tree')).click();
    await expect(ctx.page.getByTestId(T.contributionTree)).toBeVisible();
    await expect(ctx.page.getByTestId(T.treeNode).first()).toContainText('Widget');

    await ctx.page.getByTestId(T.resultTab('network')).click();
    await expect(ctx.page.getByTestId(T.networkGraph)).toBeVisible();
    await expect(ctx.page.getByTestId(T.networkNode)).toHaveCount(4);
  });

  // The second product's tree stopped with "No root activity".
  test('each product of a Compare has its own tree and network', async () => {
    await openResult(ctx, {
      name: DEMO.compareSetup,
      calculation: 'compare',
      method: { method: DEMO.method, nwSet: DEMO.nwSet },
      products: [line('Widget'), line('Box')],
      ...off,
    });
    await ctx.page.getByTestId(T.resultTab('tree')).click();
    const top = ctx.page.getByTestId(T.treeNode).first();
    for (const product of ['Box', 'Widget']) {
      await ctx.page.getByLabel('Result column').selectOption({ label: product });
      await expect(top).toContainText(product);
      await expect(top).toContainText('100');
    }
    await ctx.page.getByLabel('Result column').selectOption({ label: 'Box' });
    await ctx.page.getByTestId(T.resultTab('network')).click();
    await expect(ctx.page.locator('.net-node-root')).toContainText('Box');
  });
});

// The model and method of fixture B26 (all made up).
test.describe('a process linked only through processes below the cut-off', () => {
  let ctx: LaunchedApp;
  test.beforeAll(async () => {
    const read = (f: string): unknown =>
      JSON.parse(
        fs.readFileSync(path.join(appDir, 'test/fixtures/golden-synthetic/b26', f), 'utf8'),
      );
    const model = read('model.json') as { units: Unit[]; libraries: { processes: Process[] }[] };
    const { method } = read('method.json') as { method: Method };
    ctx = await launchApp((dbPath) => {
      const svc = DatabaseService.open(dbPath);
      try {
        saveUnits(svc.db, model.units);
        const project = upsertLibrary(svc.db, { name: 'EXAMPLE', kind: 'project' });
        for (const p of model.libraries[0]!.processes) saveProcess(svc.db, project, p);
        saveMethod(svc.db, project, method);
      } finally {
        svc.close();
      }
    });
  });
  test.afterAll(async () => ctx?.close());

  test('stays linked through a dashed box, and the note says what is hidden', async () => {
    await openResult(ctx, {
      name: 'B26',
      calculation: 'analyze',
      method: { method: 'B26-M' },
      products: [{ amount: 1, unit: 'kg', product: 'B26-R', project: 'EXAMPLE' }],
      ...off,
    });
    await ctx.page.getByTestId(T.resultTab('network')).click();
    const nodes = ctx.page.getByTestId(T.networkNode);
    await expect(nodes).toHaveCount(5);
    await expect(ctx.page.getByTestId(T.networkHidden)).toHaveCount(0);

    await ctx.page.getByLabel('Cut-off %').fill('50');
    await expect(nodes).toHaveCount(3);
    await expect(ctx.page.locator('.net-node-connector')).toHaveCount(1);
    await expect(ctx.page.locator('.net-node-connector')).toContainText('B26-A');
    await expect(ctx.page.locator('.net-edge')).toHaveCount(2);
    await expect(ctx.page.getByTestId(T.networkHidden)).toContainText(
      '2 processes hidden by the cut-off. 1 process with a dashed outline',
    );
    await ctx.page.screenshot({ path: test.info().outputPath('b26-cut50.png') });
  });
});
