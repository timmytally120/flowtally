import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { ROUTES, TEST_IDS } from '../src/shared/testids';
import { DatabaseService } from '../src/main/services/database';
import { MIGRATIONS } from '../src/main/services/migrations';

const appDir = path.resolve(__dirname, '..');
let tmpDir: string;
let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-e2e-'));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  }
  env.FLOWTALLY_USER_DATA = tmpDir;
  app = await _electron.launch({ args: ['.'], cwd: appDir, env });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  for (let i = 0; i < 5; i++) {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
});

test('window title', async () => {
  await expect(page).toHaveTitle('Flowtally');
});

test('navigation shows all routes and switches', async () => {
  for (const r of ROUTES) {
    const item = page.getByTestId(TEST_IDS.navItem(r.path));
    await expect(item).toBeVisible();
    await expect(item).toHaveText(r.label);
  }
  await page.getByTestId(TEST_IDS.navItem('methods')).click();
  await expect(page.getByTestId(TEST_IDS.routeTitle)).toHaveText('Methods');
});

test('status bar shows database path and schema version', async () => {
  await expect(page.getByTestId(TEST_IDS.statusDbPath)).toHaveText(
    path.join(tmpDir, 'flowtally.db'),
  );
  const latest = MIGRATIONS[MIGRATIONS.length - 1]!.id;
  await expect(page.getByTestId(TEST_IDS.statusSchema)).toContainText(`v${latest}`);
});

test('renderer is sandboxed and exposes only the IPC bridge', async () => {
  const result = await page.evaluate(() => ({
    require: typeof require,
    process: typeof process,
    invoke: typeof (window as unknown as { lca?: { invoke?: unknown } }).lca?.invoke,
    on: typeof (window as unknown as { lca?: { on?: unknown } }).lca?.on,
  }));
  expect(result).toEqual({
    require: 'undefined',
    process: 'undefined',
    invoke: 'function',
    on: 'function',
  });
});

test('bridge rejects undeclared events and lists the open-database catalog', async () => {
  const result = await page.evaluate(async () => {
    const lca = (
      window as unknown as {
        lca: {
          on(e: string, l: () => void): () => void;
          invoke(c: string, ...a: unknown[]): Promise<unknown>;
        };
      }
    ).lca;
    let rejected = false;
    try {
      lca.on('not:declared', () => undefined);
    } catch {
      rejected = true;
    }
    const unsubscribe = lca.on('downloads:progress', () => undefined);
    const items = (await lca.invoke('catalog:list')) as {
      entry: { id: string };
      status: string;
    }[];
    return {
      rejected,
      unsubscribe: typeof unsubscribe,
      ids: items.map((i) => i.entry.id),
      statuses: [...new Set(items.map((i) => i.status))],
    };
  });
  expect(result.rejected).toBe(true);
  expect(result.unsubscribe).toBe('function');
  expect(result.ids).toEqual(
    expect.arrayContaining(['uslci', 'fedefl-mappings', 'fedefl-flowlist']),
  );
  expect(result.statuses).toEqual(['none']);
});

test('Open database refuses a moved recent file and a file that is not ours', async () => {
  const current = path.join(tmpDir, 'flowtally.db');
  const moved = path.join(tmpDir, 'moved-away.db');
  const notOurs = path.join(tmpDir, 'notes.db');
  fs.writeFileSync(notOurs, 'not a database');
  // As if `moved-away.db` had been opened before and then moved.
  const recentFile = path.join(tmpDir, 'recent-databases.json');
  fs.writeFileSync(recentFile, JSON.stringify([current, moved]));

  const result = await page.evaluate(
    async ({ moved, notOurs }) => {
      const lca = (
        window as unknown as { lca: { invoke(c: string, ...a: unknown[]): Promise<unknown> } }
      ).lca;
      const error = (p: Promise<unknown>) =>
        p.then(
          () => 'opened',
          (e: unknown) => (e as Error).message,
        );
      return {
        moved: await error(lca.invoke('db:open', { path: moved })),
        notOurs: await error(lca.invoke('db:open', { path: notOurs })),
        recent: (await lca.invoke('db:recent')) as string[],
        info: (await lca.invoke('app:getInfo')) as { dbPath: string },
      };
    },
    { moved, notOurs },
  );
  expect(result.moved).toMatch(/was not found\. It may have been moved or renamed/);
  expect(result.notOurs).toMatch(/is not a Flowtally database/);
  expect(result.recent).toEqual([current]);
  expect(result.info.dbPath).toBe(current);
  expect(fs.existsSync(moved)).toBe(false);
  expect(fs.readFileSync(notOurs, 'utf8')).toBe('not a database');
  await expect(page.getByTestId(TEST_IDS.statusDbPath)).toHaveText(current);
});

test('an older database is copied before it is upgraded, and the app says where', async () => {
  const old = path.join(tmpDir, 'old.db');
  DatabaseService.open(old, MIGRATIONS.slice(0, 4)).close();
  await app.evaluate(({ dialog }) => {
    const g = globalThis as { told?: { message?: string; detail?: string } };
    // Called as (window, options); the options are the argument with buttons.
    dialog.showMessageBox = ((...args: { message?: string; buttons?: unknown }[]) => {
      g.told = args.find((a) => a?.buttons !== undefined);
      return Promise.resolve({ response: 0, checkboxChecked: false });
    }) as typeof dialog.showMessageBox;
  });
  await page.evaluate(
    (p) =>
      (
        window as unknown as { lca: { invoke(c: string, ...a: unknown[]): Promise<unknown> } }
      ).lca.invoke('db:open', { path: p }),
    old,
  );
  await expect(page.getByTestId(TEST_IDS.statusDbPath)).toHaveText(old);
  const copies = fs.readdirSync(tmpDir).filter((f) => f.startsWith('old (before upgrade'));
  expect(copies).toHaveLength(1);
  const told = await app.evaluate(
    () => (globalThis as { told?: { message?: string; detail?: string } }).told,
  );
  expect(told?.message).toBe('old.db was upgraded for this version of Flowtally.');
  expect(told?.detail).toContain(path.join(tmpDir, copies[0]!));
});
