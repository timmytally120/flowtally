import { expect, test, type Locator } from '@playwright/test';
import { buildDemoDatabase, DEMO } from '../test/helpers/demo-db';
import { TEST_IDS } from '../src/shared/testids';
import { launchApp, type LaunchedApp } from './helpers';

let ctx: LaunchedApp;

test.beforeAll(async () => {
  ctx = await launchApp((dbPath) => void buildDemoDatabase(dbPath));
});
test.afterAll(async () => ctx?.close());

const treeItem = (name: string): Locator =>
  ctx.page
    .getByTestId(TEST_IDS.treeItem)
    .filter({ has: ctx.page.locator('.exp-node-name', { hasText: new RegExp(`^${name}$`) }) });

test('the tree opens down to a process', async () => {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.navItem('explorer')).click();
  await expect(page.getByTestId(TEST_IDS.routeTitle)).toHaveText('Explorer');
  await expect(page.getByTestId(TEST_IDS.libraryFilter)).toBeVisible();

  await treeItem(DEMO.project).click();
  await treeItem('Processes').click();
  await treeItem('Material').click();
  await treeItem('Demo').click();
  await treeItem('Products').click();
  const widget = treeItem(DEMO.widget);
  await expect(widget).toBeVisible();
  await widget.click();
  await expect(page).toHaveURL(/#\/explorer\/process\/\d+$/);
});

test('search finds a process and opens it', async () => {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.navItem('explorer')).click();
  await page.getByTestId(TEST_IDS.explorerSearch).fill('widg');
  const hit = page.getByTestId(TEST_IDS.searchResult).filter({ hasText: DEMO.widget });
  await expect(hit).toBeVisible();
  await hit.click();
  await expect(page).toHaveURL(/#\/explorer\/process\/\d+$/);
});

test('search finds a product stage, with its type, and opens it', async () => {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.navItem('explorer')).click();
  await page.getByTestId(TEST_IDS.explorerSearch).fill('kit');
  const hit = page.getByTestId(TEST_IDS.searchResult).filter({ hasText: DEMO.stage });
  await expect(hit).toHaveAttribute('data-kind', 'stage');
  await expect(hit).toContainText('Assembly');
  await hit.click();
  await expect(page).toHaveURL(/#\/explorer\/stage\/\d+$/);
  await expect(page.getByTestId(TEST_IDS.stageEditor)).toBeVisible();
});

test('processes of a library cannot be deleted', async () => {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.explorerSearch).fill('steel');
  const hit = page.getByTestId(TEST_IDS.searchResult).filter({ hasText: DEMO.background });
  await expect(hit).toBeVisible();
  await hit.click();
  await expect(page.getByTestId(TEST_IDS.deleteItem)).toBeDisabled();
  await expect(page.getByTestId(TEST_IDS.copyItem)).toBeEnabled();

  await page.getByTestId(TEST_IDS.explorerSearch).fill('widg');
  await page.getByTestId(TEST_IDS.searchResult).filter({ hasText: DEMO.widget }).click();
  await expect(page.getByTestId(TEST_IDS.deleteItem)).toBeEnabled();
});

test('Used by lists what links to the open item, also in a read-only library', async () => {
  const { page } = ctx;
  // The widget is open; the kit uses it and setups name it.
  await page.getByTestId(TEST_IDS.usedBy).click();
  const list = page.getByTestId(TEST_IDS.usedByList);
  await expect(list).toContainText(`"${DEMO.widget}" is used by 1 product stage.`);
  await expect(list.getByRole('link', { name: DEMO.stage })).toBeVisible();
  await expect(list.getByTestId(TEST_IDS.deleteSetups)).toContainText(DEMO.analyzeSetup);
  await list.getByRole('button', { name: 'Close' }).click();
  await expect(list).toHaveCount(0);

  await page.getByTestId(TEST_IDS.explorerSearch).fill('steel');
  await page.getByTestId(TEST_IDS.searchResult).filter({ hasText: DEMO.background }).click();
  await page.getByTestId(TEST_IDS.usedBy).click();
  await list.getByRole('link', { name: DEMO.widget }).click();
  await expect(page.getByTestId(TEST_IDS.processName)).toHaveValue(DEMO.widget);
  await expect(list).toHaveCount(0);
  await page.getByTestId(TEST_IDS.explorerSearch).fill('widg');
});

test('what is in use cannot be deleted; what only a setup names can, and Undo restores it', async () => {
  const { page } = ctx;
  // The widget is open; the kit uses it.
  await page.getByTestId(TEST_IDS.deleteItem).click();
  const refused = page.getByTestId(TEST_IDS.deleteRefused);
  await expect(refused).toContainText(
    `"${DEMO.widget}" can't be deleted: 1 product stage uses it.`,
  );
  await expect(page.getByTestId(TEST_IDS.deleteConfirm)).toHaveCount(0);
  await refused.getByRole('link', { name: DEMO.stage }).click();
  await expect(page).toHaveURL(/#\/explorer\/stage\/\d+$/);
  await expect(refused).toHaveCount(0);

  // Nothing uses the kit; without it, only setups name the widget.
  await page.getByTestId(TEST_IDS.deleteItem).click();
  await page.getByTestId(TEST_IDS.deleteConfirm).click();
  await expect(page).toHaveURL(/#\/explorer$/);
  await page.getByTestId(TEST_IDS.searchResult).filter({ hasText: DEMO.widget }).click();
  await page.getByTestId(TEST_IDS.deleteItem).click();
  await expect(page.getByTestId(TEST_IDS.deleteSetups)).toContainText(DEMO.analyzeSetup);
  await page.getByTestId(TEST_IDS.deleteConfirm).click();
  await expect(
    page.getByTestId(TEST_IDS.searchResult).filter({ hasText: DEMO.widget }),
  ).toHaveCount(0);
  await page.getByTestId(TEST_IDS.undo).click();
  await page.getByTestId(TEST_IDS.undo).click();
  await expect(
    page.getByTestId(TEST_IDS.searchResult).filter({ hasText: DEMO.widget }),
  ).toHaveCount(1);
});

test('methods list and detail', async () => {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.navItem('methods')).click();
  await expect(page.getByTestId(TEST_IDS.routeTitle)).toHaveText('Methods');
  const item = page.getByTestId(TEST_IDS.methodItem).filter({ hasText: DEMO.method });
  await expect(item).toBeVisible();
  await item.click();
  await expect(page.getByTestId('method-damage-category')).toHaveCount(3);
  await expect(page.getByTestId('method-nw-set')).toContainText(DEMO.nwSet);

  // The read-only factor view: damage factors, NW values, one category's CFs.
  await expect(
    page.getByTestId('method-damage-category').filter({ hasText: 'Resources' }),
  ).toContainText('0.5');
  await expect(
    page.getByTestId('method-nw-set').getByRole('row', { name: 'Ecosystems 1000 400' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Factors of Climate change' }).click();
  const rows = page.getByTestId('method-factors').getByTestId('method-factor-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: 'Methane' })).toContainText('28');
  await page.getByLabel('Filter factors').fill('dioxide');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Carbon dioxide');
});

// Ctrl+click and Shift+click in the tree select without opening; folders can't be selected.
test('the tree selects several items for Compare, and Clear selection empties it', async () => {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.navItem('explorer')).click();
  await page.getByTestId(TEST_IDS.explorerSearch).fill('');
  const compare = page.getByTestId(TEST_IDS.compareSelected);
  // The tree keeps its open folders from the first test (Demo project > … > Products).
  const widget = treeItem(DEMO.widget);
  if (!(await widget.isVisible())) {
    await treeItem(DEMO.project).click();
    await treeItem('Processes').click();
    await treeItem('Material').click();
    await treeItem('Demo').click();
    await treeItem('Products').click();
  }
  await widget.click();
  await expect(page).toHaveURL(/#\/explorer\/process\/\d+$/);
  const opened = page.url();
  await expect(page.getByTestId(TEST_IDS.explorerTree)).toHaveAttribute(
    'aria-multiselectable',
    'true',
  );

  // A folder: Ctrl+click toggles it as before and selects nothing. The folder and the process
  // in it are both named Packaging (the folder comes first).
  const folder = treeItem('Packaging').first();
  await folder.click({ modifiers: ['ControlOrMeta'] });
  await expect(folder).toHaveAttribute('aria-expanded', 'true');
  await expect(folder).toHaveAttribute('aria-selected', 'false');
  const box = treeItem(DEMO.box).last();
  await box.click({ modifiers: ['ControlOrMeta'] });
  expect(page.url()).toBe(opened);
  await expect(box).toHaveAttribute('aria-selected', 'true');
  await expect(widget).toHaveAttribute('aria-selected', 'true');
  await expect(compare).toHaveText('Compare (2)');

  await page.getByTestId(TEST_IDS.clearSelection).click();
  await expect(page.getByTestId(TEST_IDS.clearSelection)).toHaveCount(0);
  // Nothing picked: the open item alone counts again.
  await expect(box).toHaveAttribute('aria-selected', 'false');
  await expect(widget).toHaveAttribute('aria-selected', 'true');
  await expect(compare).toBeDisabled();

  // Shift+click selects the range from the open item; Ctrl+A every visible item.
  await box.click({ modifiers: ['Shift'] });
  await expect(box).toHaveAttribute('aria-selected', 'true');
  expect(page.url()).toBe(opened);
  await box.focus();
  await page.keyboard.press('ControlOrMeta+a');
  await expect(compare).toHaveText(/^Compare \(\d+\)$/);
  await page.getByTestId(TEST_IDS.clearSelection).click();
});
