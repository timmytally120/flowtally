/**
 * Projects: on an empty database, New project… makes a project that New process
 * can use; the project's goal and scope saves, survives navigation and undoes.
 */
import { expect, test, type Locator } from '@playwright/test';
import { TEST_IDS } from '../src/shared/testids';
import { launchApp, type LaunchedApp } from './helpers';

let ctx: LaunchedApp;

test.beforeAll(async () => {
  ctx = await launchApp();
});
test.afterAll(async () => ctx?.close());

const treeItem = (name: string): Locator =>
  ctx.page
    .getByTestId(TEST_IDS.treeItem)
    .filter({ has: ctx.page.locator('.exp-node-name', { hasText: new RegExp(`^${name}$`) }) });

test('an empty database offers New project, which enables New process', async () => {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.navItem('explorer')).click();
  await expect(page.getByTestId(TEST_IDS.emptyState)).toContainText('This database is empty');
  await expect(page.getByTestId(TEST_IDS.newProcess)).toBeDisabled();

  // The actions pane: a blank name can't be created; a valid one becomes the target project.
  const pane = page.getByRole('group', { name: 'Actions' });
  await pane.getByTestId(TEST_IDS.newProject).click();
  await expect(pane.getByTestId(TEST_IDS.newProjectCreate)).toBeDisabled();
  await pane.getByTestId(TEST_IDS.newProjectName).fill('E2E study');
  await pane.getByTestId(TEST_IDS.newProjectCreate).click();
  await expect(
    page.getByTestId(TEST_IDS.toast).filter({ hasText: 'Created project' }),
  ).toBeVisible();
  await expect(page.getByLabel('Target project')).toHaveValue(/\d+/);
  await expect(page.getByLabel('Target project').locator('option:checked')).toHaveText('E2E study');
  await expect(page.getByTestId(TEST_IDS.newProcess)).toBeEnabled();

  // A clashing name (ignoring case) is refused under the field.
  await pane.getByTestId(TEST_IDS.newProject).click();
  await pane.getByTestId(TEST_IDS.newProjectName).fill('e2e STUDY');
  await pane.getByTestId(TEST_IDS.newProjectCreate).click();
  await expect(pane.getByTestId(TEST_IDS.fieldError)).toContainText('already exists');
  await pane.getByTestId(TEST_IDS.newProjectName).press('Escape');
  await expect(pane.getByTestId(TEST_IDS.newProjectName)).toHaveCount(0);
});

test('goal and scope saves, keeps unsaved text over navigation, and undoes', async () => {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.navItem('explorer')).click();
  await treeItem('E2E study').click();
  await treeItem('Goal and scope').click();
  await expect(page.getByTestId(TEST_IDS.goalScopeEditor)).toBeVisible();

  const fu = page.getByLabel('Functional unit', { exact: true });
  await fu.fill('1 kg of made-up product');
  await page.getByLabel('Date', { exact: true }).fill('2026-11-07');
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId(TEST_IDS.toast).filter({ hasText: 'Saved' })).toBeVisible();

  // Unsaved text survives leaving the page and coming back.
  await page.getByLabel('Limitations', { exact: true }).fill('Made-up data only');
  await page.getByTestId(TEST_IDS.navItem('methods')).click();
  await page.getByTestId(TEST_IDS.navItem('explorer')).click();
  await treeItem('E2E study').click();
  await treeItem('Goal and scope').click();
  await expect(page.getByLabel('Limitations', { exact: true })).toHaveValue('Made-up data only');
  await expect(page.getByTestId(TEST_IDS.restoredDraft)).toBeVisible();
  await page.getByTestId(TEST_IDS.discardDraft).click();
  await expect(page.getByLabel('Limitations', { exact: true })).toHaveValue('');

  // A second save, then the app-level undo brings the first text back.
  await fu.fill('2 kg of made-up product');
  await page.getByTestId(TEST_IDS.saveGoalScope).click();
  await expect(page.getByTestId(TEST_IDS.undo)).toBeEnabled();
  await page.getByTestId(TEST_IDS.undo).click();
  await expect(fu).toHaveValue('1 kg of made-up product');
  await expect(page.getByLabel('Date', { exact: true })).toHaveValue('2026-11-07');
});

test('the interpretation saves, keeps unsaved text over navigation, and undoes', async () => {
  const { page } = ctx;
  // The project is still open in the tree, from the test before.
  await treeItem('Interpretation').click();
  await expect(page.getByTestId(TEST_IDS.interpretationEditor)).toBeVisible();
  const summary = page.getByLabel('Summary of results', { exact: true });
  // Its texts are its own: the goal and scope's Limitations is another field.
  await summary.fill('The made-up product wins');
  await page.getByLabel('Limitations', { exact: true }).fill('Interpretation only');
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Unsaved changes')).toHaveCount(0);

  await summary.fill('The made-up product loses');
  await treeItem('Goal and scope').click();
  await expect(page.getByLabel('Limitations', { exact: true })).toHaveValue('');
  await treeItem('Interpretation').click();
  await expect(summary).toHaveValue('The made-up product loses');
  await page.getByTestId(TEST_IDS.saveInterpretation).click();
  await expect(page.getByText('Unsaved changes')).toHaveCount(0);
  await page.getByTestId(TEST_IDS.undo).click();
  await expect(summary).toHaveValue('The made-up product wins');
});
