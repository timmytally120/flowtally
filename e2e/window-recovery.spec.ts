import { expect, test } from '@playwright/test';
import { buildDemoDatabase } from '../test/helpers/demo-db';
import { TEST_IDS } from '../src/shared/testids';
import { launchApp, type LaunchedApp } from './helpers';

// A stopped window process (crash, out of memory, killed) offers Reload window / Quit instead of
// leaving a blank window. Its own launch: Playwright's page stays unusable after a crash,
// so the reloaded window is checked from the main process.

let ctx: LaunchedApp;

test.beforeAll(async () => {
  ctx = await launchApp((dbPath) => void buildDemoDatabase(dbPath));
});
test.afterAll(async () => ctx?.close());

test('a stopped window process offers Reload window, which brings the app back', async () => {
  const { app, page } = ctx;
  await expect(page.getByTestId(TEST_IDS.nav)).toBeVisible();
  await app.evaluate(({ dialog }) => {
    const g = globalThis as { goneAsked?: string };
    // Called as (window, options); the options are the argument with buttons.
    dialog.showMessageBox = ((...args: { message?: string; buttons?: unknown }[]) => {
      g.goneAsked = args.find((a) => a?.buttons !== undefined)?.message;
      return Promise.resolve({ response: 0, checkboxChecked: false }); // Reload window
    }) as typeof dialog.showMessageBox;
  });
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.webContents.forcefullyCrashRenderer();
  });

  await expect
    .poll(() => app.evaluate(() => (globalThis as { goneAsked?: string }).goneAsked))
    .toMatch(/^The window stopped working: /);
  // The reloaded window renders the app shell again.
  const navShown = (id: string) =>
    app.evaluate(async ({ BrowserWindow }, testId) => {
      const wc = BrowserWindow.getAllWindows()[0]?.webContents;
      if (!wc || wc.isCrashed() || wc.isLoading()) return false;
      return (await wc.executeJavaScript(
        `document.querySelector('[data-testid="${testId}"]') !== null`,
      )) as boolean;
    }, id);
  await expect.poll(() => navShown(TEST_IDS.nav), { timeout: 20_000 }).toBe(true);
});
