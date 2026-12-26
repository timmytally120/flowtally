/** Settings → About & support, the issue report, and renderer error forwarding. */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { openZip } from '../src/core/io/zip/read';
import { TEST_IDS } from '../src/shared/testids';
import { launchApp, type LaunchedApp } from './helpers';

test.describe.configure({ mode: 'serial' });

let ctx: LaunchedApp;

test.beforeAll(async () => {
  ctx = await launchApp();
});
test.afterAll(async () => {
  await ctx.close();
});

test('About & support shows the name, version and folders', async () => {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.settingsLink).click();
  await expect(page.getByTestId(TEST_IDS.aboutSection)).toBeVisible();
  const version = (
    JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')) as {
      version: string;
    }
  ).version;
  await expect(page.getByTestId(TEST_IDS.aboutVersion)).toHaveText(`Flowtally ${version}`);
  const logs = (await page.getByTestId(TEST_IDS.aboutLogsDir).textContent()) ?? '';
  expect(
    path.resolve(logs).toLowerCase().startsWith(path.resolve(ctx.userData).toLowerCase()),
  ).toBe(true);
  await expect(page.getByTestId(TEST_IDS.supportOpenLogs)).toBeEnabled();
  await expect(page.getByTestId(TEST_IDS.supportSaveReport)).toBeEnabled();
});

test('the issue report holds logs and system info, never a database', async () => {
  const { page, userData } = ctx;
  expect(fs.existsSync(ctx.dbPath)).toBe(true);
  const out = path.join(userData, 'report-test.zip');
  const result = await page.evaluate(
    (p) => window.lca.invoke('support:saveReport', { path: p }),
    out,
  );
  expect(result).toBeTruthy();
  const files = result?.files ?? [];
  expect(files).toContain('README.txt');
  expect(files).toContain('system.json');
  expect(files.some((f) => /\.(db|sqlite)$/i.test(f))).toBe(false);
  const zip = await openZip(out);
  try {
    expect(zip.list().some((e) => e.name.toLowerCase().endsWith('.db'))).toBe(false);
  } finally {
    await zip.close();
  }
});

test('an uncaught renderer error reaches main.log', async () => {
  const { page, userData } = ctx;
  await page.evaluate(() =>
    setTimeout(() => {
      throw new Error('e2e renderer boom');
    }),
  );
  const log = path.join(userData, 'logs', 'main.log');
  await expect
    .poll(() => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''), { timeout: 8000 })
    .toContain('e2e renderer boom');
});
