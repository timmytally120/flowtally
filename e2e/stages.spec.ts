import { expect, test } from '@playwright/test';
import { buildDemoDatabase, DEMO } from '../test/helpers/demo-db';
import { TEST_IDS } from '../src/shared/testids';
import { launchApp, type LaunchedApp } from './helpers';

let ctx: LaunchedApp;

test.beforeAll(async () => {
  ctx = await launchApp((dbPath) => void buildDemoDatabase(dbPath));
});
test.afterAll(async () => ctx?.close());

async function openStage(name: string): Promise<void> {
  const ids = await ctx.page.evaluate(async (text) => {
    type Lca = { invoke(c: string, ...a: unknown[]): Promise<unknown> };
    const lca = (window as unknown as { lca: Lca }).lca;
    return (await lca.invoke('stage:list', { text })) as { id: number }[];
  }, name);
  expect(ids.length).toBeGreaterThan(0);
  await ctx.page.evaluate((id) => {
    location.hash = `#/explorer/stage/${id}`;
  }, ids[0]!.id);
  await expect(ctx.page.getByTestId(TEST_IDS.stageEditor)).toBeVisible();
}

test('edit a line amount, save with Ctrl+S, reload', async () => {
  const { page } = ctx;
  await openStage(DEMO.stage);
  const section = page.getByTestId(TEST_IDS.section('materialsAssemblies'));
  const row = section.getByTestId(TEST_IDS.exchangeRow).first();
  await expect(row.getByTestId(TEST_IDS.exchangeName)).toHaveValue('Widget');
  const amount = row.getByTestId(TEST_IDS.exchangeAmount);
  await expect(amount).toHaveValue('2');

  await amount.fill('3');
  await expect(page.getByText('Unsaved changes')).toBeVisible();
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Unsaved changes')).toBeHidden();

  await page.reload();
  const again = page
    .getByTestId(TEST_IDS.section('materialsAssemblies'))
    .getByTestId(TEST_IDS.exchangeRow)
    .first()
    .getByTestId(TEST_IDS.exchangeAmount);
  await expect(again).toHaveValue('3');
});

test('a line amount can use a parameter of the stage; an unknown name stops the save', async () => {
  const { page } = ctx;
  await openStage(DEMO.stage);
  const section = page.getByTestId(TEST_IDS.section('materialsAssemblies'));
  const amount = section.getByTestId(TEST_IDS.exchangeAmount).first();
  await amount.fill('n * 2');
  await expect(section.getByTestId(TEST_IDS.fieldError)).toHaveText("Unknown parameter 'n'");
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Cannot save yet')).toBeVisible();
  await expect(page.getByText('Unsaved changes')).toBeVisible();
  await expect(amount).toBeFocused();
  // The message stays until closed, and can lie over the button below.
  await page.getByRole('button', { name: 'Dismiss' }).last().click();
  await expect(page.getByText('Cannot save yet')).toBeHidden();

  const parameters = page.getByTestId(TEST_IDS.section('parameters'));
  await parameters.getByRole('button', { name: 'Input parameter' }).click();
  await parameters.getByTestId(TEST_IDS.exchangeName).fill('n');
  await parameters.getByTestId(TEST_IDS.exchangeAmount).fill('2');
  await expect(page.getByTestId(TEST_IDS.fieldError)).toHaveCount(0);
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Unsaved changes')).toBeHidden();

  await page.reload();
  await expect(amount).toHaveValue('n * 2');
  await expect(parameters.getByTestId(TEST_IDS.exchangeName)).toHaveValue('n');
  await expect(parameters.getByTestId(TEST_IDS.exchangeAmount)).toHaveValue('2');

  // An uncertainty error is shown even when the Uncertainty fields were hidden.
  const uncertainty = parameters.getByRole('checkbox', { name: 'Uncertainty' });
  await uncertainty.check();
  await parameters.getByLabel('Distribution').selectOption('uniform');
  await uncertainty.uncheck();
  await page.keyboard.press('Control+s');
  await expect(uncertainty).toBeChecked();
  await expect(parameters.getByText('Enter a minimum')).toBeVisible();
  await page.getByTestId(TEST_IDS.revert).click();
  await page.getByRole('button', { name: 'Dismiss' }).last().click();

  // A blank row can't be saved; the save opens the closed section and goes to its name.
  await parameters.getByRole('button', { name: 'Calculated parameter' }).click();
  await parameters.getByRole('button', { name: 'Parameters', exact: false }).first().click();
  await page.keyboard.press('Control+s');
  await expect(parameters.getByText('Name is required')).toBeVisible();
  await expect(parameters.getByTestId(TEST_IDS.exchangeName).last()).toBeFocused();
  await page.getByTestId(TEST_IDS.revert).click();
  await expect(parameters.getByTestId(TEST_IDS.exchangeName)).toHaveCount(1);
});

test('Copy gives a product stage a free name, and the original’s name is refused', async () => {
  const { page } = ctx;
  await openStage(DEMO.stage);
  await page.getByTestId(TEST_IDS.copyItem).click();
  await expect(page.getByTestId(TEST_IDS.routeTitle)).toHaveText(`${DEMO.stage} (copy)`);
  const name = page.getByRole('group', { name: 'Product' }).getByLabel('Name', { exact: true });
  await expect(name).toHaveValue(`${DEMO.stage} (copy)`);

  await name.fill(DEMO.stage);
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId(TEST_IDS.fieldError)).toContainText('is already used by');
  await expect(name).toBeFocused();
  await expect(page.getByText('Unsaved changes')).toBeVisible();

  await name.fill('Widget kit, variant');
  await expect(page.getByTestId(TEST_IDS.fieldError)).toHaveCount(0);
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Unsaved changes')).toBeHidden();
});

test('a new disposal scenario shows the percentage sum warning', async () => {
  const { page } = ctx;
  const libraryId = await page.evaluate(async (project) => {
    type Lca = { invoke(c: string, ...a: unknown[]): Promise<unknown> };
    const lca = (window as unknown as { lca: Lca }).lca;
    const list = (await lca.invoke('stage:list', { text: 'Widget kit' })) as {
      libraryId: number;
      library: string;
    }[];
    return list.find((s) => s.library === project)?.libraryId ?? list[0]!.libraryId;
  }, DEMO.project);
  await page.evaluate((id) => {
    location.hash = `#/explorer/stage/new?library=${id}&type=${encodeURIComponent('disposal scenario')}`;
  }, libraryId);
  await expect(page.getByTestId(TEST_IDS.stageEditor)).toBeVisible();

  await page.getByTestId(TEST_IDS.section('wasteScenarios')).getByTestId(TEST_IDS.addRow).click();
  await page.getByTestId(TEST_IDS.section('reuses')).getByTestId(TEST_IDS.addRow).click();
  const first = page
    .getByTestId(TEST_IDS.section('wasteScenarios'))
    .getByTestId(TEST_IDS.exchangeAmount);
  const second = page.getByTestId(TEST_IDS.section('reuses')).getByTestId(TEST_IDS.exchangeAmount);
  await first.fill('60');
  await second.fill('30');

  const sum = page.getByTestId(TEST_IDS.percentSum);
  await expect(sum).toContainText('90');
  await expect(sum).toContainText('should be 100');
  await second.fill('40');
  await expect(sum).not.toContainText('should be 100');
});
