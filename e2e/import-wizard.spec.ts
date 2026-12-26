/**
 * Acceptance: an unmatched flow is resolved by hand in the import wizard, the decision is
 * saved as a rule, and importing the same file again matches the flow by that rule. Also the
 * import history, library rename and delete, and the blank templates. Synthetic data (CI).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { detectImporter } from '../src/core/io/registry';
import { LINKS, TEST_IDS } from '../src/shared/testids';
import { buildDemoDatabase, DEMO } from '../test/helpers/demo-db';
import { MINI, writeMiniPackage } from '../test/helpers/mini-package';
import { launchApp, type LaunchedApp } from './helpers';

test.describe.configure({ mode: 'serial' });

let ctx: LaunchedApp;
let dir: string;
let pkg: string;

test.beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-e2e-import-'));
  pkg = writeMiniPackage(path.join(dir, 'mini-db.zip'));
  ctx = await launchApp((dbPath) => void buildDemoDatabase(dbPath));
});
test.afterAll(async () => {
  await ctx?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    window.location.hash = h;
  }, hash);

/** Opens the wizard on `pkg`, waits for the preview and moves on to the mapping step. */
async function previewAndReview(page: Page): Promise<void> {
  await go(page, LINKS.importWizard({ path: pkg }));
  const preview = page.getByTestId(TEST_IDS.importStep('preview'));
  await expect(preview.getByTestId(TEST_IDS.importCounts)).toContainText('Processes', {
    timeout: 20_000,
  });
  await page.getByTestId(TEST_IDS.importNext).click();
  const select = page.getByTestId(TEST_IDS.mappingMethod);
  await expect(select).toBeVisible();
  const value = await select
    .locator('option', { hasText: DEMO.method })
    .first()
    .getAttribute('value');
  await select.selectOption(value);
}

test('an unmatched flow is resolved by hand, saved as a rule, and matched on re-import', async () => {
  const { page } = ctx;
  await previewAndReview(page);
  await expect(page.getByTestId(TEST_IDS.mappingCount('matched'))).toHaveText('1');
  await expect(page.getByTestId(TEST_IDS.mappingCount('suggested'))).toHaveText('1');
  await expect(page.getByTestId(TEST_IDS.mappingCount('unmatched'))).toHaveText('1');

  await page.getByTestId(TEST_IDS.mappingGroup('unmatched')).click();
  const row = page.getByTestId(TEST_IDS.mappingRow).filter({ hasText: MINI.unmatched });
  await row.getByTestId(TEST_IDS.mappingChoose).click();
  await page.getByTestId(TEST_IDS.mappingTargetSearch).fill('carbon');
  await page
    .getByTestId(TEST_IDS.mappingTargetOption)
    .filter({ hasText: 'Carbon dioxide' })
    .first()
    .click();
  await expect(row).toContainText('Carbon dioxide');

  await page.getByTestId(TEST_IDS.importNext).click();
  await expect(page.getByTestId(TEST_IDS.destinationName)).toHaveValue('mini-db');
  await page.getByTestId(TEST_IDS.importConfirm).click();
  const done = page.getByTestId(TEST_IDS.importDone);
  await expect(done).toBeVisible({ timeout: 20_000 });

  await page.getByTestId(TEST_IDS.importOpenHistory).click();
  await expect(page.getByTestId(TEST_IDS.historyDetail)).toContainText('mini-db.zip');

  // The same file again: the saved rule now matches the flow, nothing is left to review.
  await previewAndReview(page);
  await expect(page.getByTestId(TEST_IDS.mappingCount('unmatched'))).toHaveText('0');
  await expect(page.getByTestId(TEST_IDS.mappingCount('matched'))).toHaveText('2');
  await page.getByTestId(TEST_IDS.mappingGroup('matched')).click();
  const matched = page.getByTestId(TEST_IDS.mappingRow).filter({ hasText: MINI.unmatched });
  await expect(matched.getByTestId(TEST_IDS.mappingRuleBadge)).toHaveText('rule · user');

  // The destination defaults to the existing mini-db, and the step says what the import
  // would replace there before anything is stored.
  await page.getByTestId(TEST_IDS.importNext).click();
  const notice = page.getByTestId(TEST_IDS.destinationWarning);
  await expect(notice).toContainText('Importing into mini-db replaces 2 items already there:');
  await expect(notice).toContainText('2 processes with the same identifier');
  await expect(notice).toContainText("An import can't be undone.");
  await page.getByTestId(TEST_IDS.importCancel).click();
});

test('a library can be renamed and deleted; its import stays in the history', async () => {
  const { page } = ctx;
  await go(page, LINKS.libraries());
  const row = page.getByTestId(TEST_IDS.libraryRow).filter({ hasText: 'mini-db' });
  await row.getByTestId(TEST_IDS.libraryRename).click();
  await page.getByTestId(TEST_IDS.libraryRenameInput).fill('Mini renamed');
  await page.getByTestId(TEST_IDS.libraryRenameSave).click();
  const renamed = page.getByTestId(TEST_IDS.libraryRow).filter({ hasText: 'Mini renamed' });
  await expect(renamed).toBeVisible();

  await page.getByTestId(TEST_IDS.navItem('explorer')).click();
  await expect(
    page.getByTestId(TEST_IDS.treeItem).filter({ hasText: 'Mini renamed' }),
  ).toBeVisible();

  await go(page, LINKS.libraries());
  await renamed.getByTestId(TEST_IDS.libraryDelete).click();
  await page.getByTestId(TEST_IDS.deleteConfirm).click();
  await expect(
    page.getByTestId(TEST_IDS.libraryRow).filter({ hasText: 'Mini renamed' }),
  ).toHaveCount(0);

  await go(page, LINKS.importHistory());
  await expect(
    page.getByTestId(TEST_IDS.historyItem).filter({ hasText: 'mini-db.zip' }),
  ).toHaveCount(1);
});

test('a database parameter that exists is skipped or replaced, as chosen', async () => {
  const { page } = ctx;
  /** Imports a package that sets the database parameter `grid`, up to the destination step. */
  const toDestination = async (name: string, grid: number) => {
    const file = writeMiniPackage(path.join(dir, `${name}.zip`), { grid });
    await go(page, LINKS.importWizard({ path: file }));
    await expect(page.getByTestId(TEST_IDS.importCounts)).toContainText('Parameters', {
      timeout: 20_000,
    });
    await page.getByTestId(TEST_IDS.importNext).click();
    await expect(page.getByTestId(TEST_IDS.mappingMethod)).toBeVisible();
    await page.getByTestId(TEST_IDS.importNext).click();
    await expect(page.getByTestId(TEST_IDS.destinationName)).toHaveValue(name);
  };
  const finish = async () => {
    await page.getByTestId(TEST_IDS.importConfirm).click();
    await expect(page.getByTestId(TEST_IDS.importDone)).toBeVisible({ timeout: 20_000 });
  };
  const expectGrid = async (value: string) => {
    await go(page, LINKS.databaseParameters());
    await expect(
      page.getByTestId(TEST_IDS.databaseParametersEditor).getByTestId(TEST_IDS.exchangeAmount),
    ).toHaveValue(value);
  };
  const asked = page.getByTestId(TEST_IDS.importParameters);

  await toDestination('grid-one', 2);
  await expect(page.getByTestId(TEST_IDS.importConfirm)).toBeEnabled();
  await expect(asked).toHaveCount(0);
  await finish();
  await expectGrid('2');

  // Into another, new library: the name exists all the same. Skip is preset.
  await toDestination('grid-two', 5);
  await expect(asked.getByRole('row').filter({ hasText: 'grid' }).getByRole('cell')).toHaveText([
    '2',
    '5',
    /Skip.*Replace/,
  ]);
  await expect(asked.getByRole('radio', { name: 'Skip grid' })).toBeChecked();
  await finish();
  await expect(page.getByTestId(TEST_IDS.importParametersKept)).toBeVisible();
  await page.getByTestId(TEST_IDS.importOpenHistory).click();
  await expect(page.getByTestId(TEST_IDS.historyDetail)).toContainText(
    `Database parameter "grid" stays 2; the file's 5 was skipped`,
  );
  await expectGrid('2');

  await toDestination('grid-three', 5);
  await asked.getByRole('radio', { name: 'Replace grid' }).check();
  await finish();
  await expect(page.getByTestId(TEST_IDS.importParametersKept)).toHaveCount(0);
  await expectGrid('5');
});

test('blank templates are saved and import as their formats', async () => {
  const { page } = ctx;
  for (const [kind, format] of [
    ['process', 'process-template'],
    ['cf', 'cf-template'],
  ] as const) {
    const out = path.join(dir, `${kind}.xlsx`);
    const saved = await page.evaluate(
      ([k, p]) => window.lca.invoke('templates:save', { kind: k, path: p }),
      [kind, out] as const,
    );
    expect(saved).toBe(out);
    expect((await detectImporter(out))?.importer.format).toBe(format);
  }
});
