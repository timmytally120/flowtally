import { expect, test, type Page } from '@playwright/test';
import { buildDemoDatabase, DEMO } from '../test/helpers/demo-db';
import { TEST_IDS } from '../src/shared/testids';
import { launchApp, type LaunchedApp } from './helpers';

let ctx: LaunchedApp;

test.beforeAll(async () => {
  ctx = await launchApp((dbPath) => void buildDemoDatabase(dbPath));
});
test.afterAll(async () => ctx?.close());

/** The id of the first process whose name matches `text`. */
async function processId(page: Page, text: string): Promise<number> {
  return page.evaluate(async (t) => {
    const lca = (
      window as unknown as {
        lca: { invoke(c: string, a: unknown): Promise<{ id: number; name: string }[]> };
      }
    ).lca;
    const hits = await lca.invoke('search:processes', { text: t });
    const hit = hits.find((h) => h.name.startsWith(t)) ?? hits[0];
    if (!hit) throw new Error(`No process matches "${t}"`);
    return hit.id;
  }, text);
}

async function openProcess(page: Page, text: string): Promise<void> {
  const id = await processId(page, text);
  await page.evaluate((i) => {
    location.hash = `#/explorer/process/${i}`;
  }, id);
  await expect(page.getByTestId(TEST_IDS.processEditor)).toBeVisible();
  await expect(page.getByTestId(TEST_IDS.processName)).toHaveValue(new RegExp(`^${text}`));
}

const section = (page: Page, key: string) => page.getByTestId(TEST_IDS.section(key));

test('edit an amount, save with Ctrl+S, and see it after a reload', async () => {
  const { page } = ctx;
  await openProcess(page, 'Widget');
  const amount = section(page, 'electricityHeat')
    .getByTestId(TEST_IDS.exchangeRow)
    .getByTestId(TEST_IDS.exchangeAmount);
  await expect(amount).toHaveValue('2');
  await amount.fill('3');
  await expect(page.getByText('Unsaved changes')).toBeVisible();
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId(TEST_IDS.toast).filter({ hasText: 'Saved' })).toBeVisible();
  await expect(page.getByText('Unsaved changes')).toBeHidden();

  await page.reload();
  await expect(page.getByTestId(TEST_IDS.processEditor)).toBeVisible();
  await expect(
    section(page, 'electricityHeat')
      .getByTestId(TEST_IDS.exchangeRow)
      .getByTestId(TEST_IDS.exchangeAmount),
  ).toHaveValue('3');
});

test('an invalid expression blocks saving with an error toast', async () => {
  const { page } = ctx;
  await openProcess(page, 'Widget');
  const steel = section(page, 'materialsFuels')
    .getByTestId(TEST_IDS.exchangeRow)
    .first()
    .getByTestId(TEST_IDS.exchangeAmount);
  await expect(steel).toHaveValue('steel_mass');
  await steel.fill('steel_mass*');
  await expect(page.getByTestId(TEST_IDS.fieldError).first()).toBeVisible();
  await page.getByTestId(TEST_IDS.saveProcess).click();
  await expect(page.getByTestId(TEST_IDS.toastError)).toContainText('Fix 1 error before saving');
  await expect(steel).toBeFocused();

  // An unknown parameter is refused too, and a known one is accepted.
  await steel.fill('nope*2');
  await expect(page.getByTestId(TEST_IDS.fieldError).first()).toContainText('Unknown parameter');
  await steel.fill('steel_mass*2');
  await expect(page.getByTestId(TEST_IDS.fieldError)).toHaveCount(0);

  await page.getByTestId(TEST_IDS.revert).click();
  await expect(steel).toHaveValue('steel_mass');
});

test('an allocation that is not 100 % is an error of the section, not of the first product', async () => {
  const { page } = ctx;
  await openProcess(page, 'Widget');
  const products = section(page, 'products');
  const share = products.getByTestId(TEST_IDS.exchangeRow).first().getByLabel('Allocation');
  await expect(share).toHaveValue('100');
  await share.fill('60');
  const total = page.getByTestId(TEST_IDS.allocationSum);
  await expect(total).toHaveText('Allocation adds up to 60 %, not 100 %');
  await expect(share).not.toHaveClass(/input-invalid/);
  await page.getByTestId(TEST_IDS.saveProcess).click();
  await expect(total).toBeFocused();

  await page.getByTestId(TEST_IDS.revert).click();
  await expect(total).toHaveText('Allocation total 100 %');
});

test('a process of a read-only library offers Copy to project', async () => {
  const { page } = ctx;
  await openProcess(page, 'Steel, demo');
  await expect(page.getByTestId(TEST_IDS.readOnlyBanner)).toBeVisible();
  await expect(page.getByTestId(TEST_IDS.processName)).toBeDisabled();
  await expect(page.getByTestId(TEST_IDS.saveProcess)).toBeDisabled();

  await page.getByTestId(TEST_IDS.copyToProject).click();
  await expect(page.getByTestId(TEST_IDS.readOnlyBanner)).toHaveCount(0);
  await expect(page.getByTestId(TEST_IDS.processName)).toBeEnabled();
  await expect(page.getByTestId(TEST_IDS.processEditor).getByText(DEMO.project)).toBeVisible();
});

test('a product name the project already has is refused at its field', async () => {
  const { page } = ctx;
  await openProcess(page, DEMO.widget);
  await page.getByTestId(TEST_IDS.copyItem).click();
  await expect(page.getByTestId(TEST_IDS.processName)).toHaveValue(`${DEMO.widget} (copy)`);
  const product = section(page, 'products').getByTestId(TEST_IDS.exchangeName).first();
  await expect(product).toHaveValue('Widget (copy)');

  await product.fill('widget');
  // Shown while typing, before any save.
  const error = section(page, 'products').getByTestId(TEST_IDS.fieldError);
  await expect(error).toContainText(`"widget" is already used by the process "${DEMO.widget}"`);
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId(TEST_IDS.toastError)).toContainText('Fix 1 error before saving');
  await product.fill('Widget, variant');
  await expect(error).toHaveCount(0);
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId(TEST_IDS.toast).filter({ hasText: 'Saved' })).toBeVisible();
});

test('the parameters editor lists the project parameters', async () => {
  const { page } = ctx;
  const libraryId = await page.evaluate(async (name) => {
    const lca = (
      window as unknown as {
        lca: { invoke(c: string): Promise<{ id: number; name: string }[]> };
      }
    ).lca;
    return (await lca.invoke('library:list')).find((l) => l.name === name)?.id;
  }, DEMO.project);
  await page.evaluate((i) => {
    location.hash = `#/explorer/parameters/${i}`;
  }, libraryId);
  await expect(page.getByTestId(TEST_IDS.parametersEditor)).toBeVisible();
  await expect(section(page, 'parameters-project').getByTestId(TEST_IDS.exchangeName)).toHaveValue(
    'steel_mass',
  );
});

test('a waste scenario destination is picked from the waste treatments, and unknown names are hinted', async () => {
  const { page } = ctx;
  // A waste treatment and a waste scenario whose destination links to nothing yet.
  await page.evaluate(async () => {
    const lca = (window as unknown as { lca: { invoke(c: string, a?: unknown): Promise<unknown> } })
      .lca;
    const libs = (await lca.invoke('library:list')) as { id: number; kind: string }[];
    const libraryId = libs.find((l) => l.kind === 'project')!.id;
    const base = {
      kind: 'unit',
      infrastructure: false,
      metadata: {},
      externalDocuments: [],
      literatureReferences: [],
      products: [],
      technosphere: [],
      elementary: [],
      parameters: [],
    };
    const output = (kind: string, name: string) => ({
      kind,
      name,
      amount: 1,
      unit: 'kg',
      wasteType: 'All waste types',
      category: 'E2E',
    });
    await lca.invoke('process:create', {
      libraryId,
      process: {
        ...base,
        name: 'Landfill of widgets, e2e',
        categoryType: 'Waste treatment',
        wasteOutput: output('treatment', 'Landfill of widgets, e2e'),
        wasteFractions: [],
      },
    });
    await lca.invoke('process:create', {
      libraryId,
      process: {
        ...base,
        name: 'Widget waste scenario, e2e',
        categoryType: 'Waste scenario',
        wasteOutput: output('scenario', 'Widget waste, e2e'),
        wasteFractions: [
          { section: 'remainingWaste', destination: 'Nowhere landfill', percentage: 100 },
        ],
      },
    });
  });
  await openProcess(page, 'Widget waste scenario, e2e');
  const row = section(page, 'remainingWaste').getByTestId(TEST_IDS.exchangeRow);
  await expect(row.getByTestId(TEST_IDS.fieldHint)).toContainText(
    'No process, waste treatment or product stage named "Nowhere landfill"',
  );

  const destination = row.getByTestId(TEST_IDS.exchangeName);
  await destination.fill('landfill wid');
  const option = page.getByRole('option').filter({ hasText: 'Landfill of widgets, e2e' });
  await expect(option).toContainText('waste treatment');
  await option.click();
  await expect(destination).toHaveValue('Landfill of widgets, e2e');
  await expect(row.getByTestId(TEST_IDS.fieldHint)).toHaveCount(0);
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId(TEST_IDS.toast).filter({ hasText: 'Saved' })).toBeVisible();

  // A separated row needs a waste type or a material, and says when the name is neither.
  const separated = section(page, 'separatedWaste');
  await separated.getByTestId(TEST_IDS.addRow).click();
  const line = separated.getByTestId(TEST_IDS.exchangeRow);
  await line.getByTestId(TEST_IDS.exchangeName).fill('Landfill of widgets, e2e');
  await line.getByLabel('Percentage').fill('50');
  await page.keyboard.press('Control+s');
  await expect(line.getByTestId(TEST_IDS.fieldError)).toHaveText(/Waste type or material/);
  const type = line.getByRole('combobox', { name: 'Waste type or material' });
  await type.fill('Alumnium');
  await expect(line.getByTestId(TEST_IDS.fieldHint)).toContainText(
    '"Alumnium" is neither a known waste type nor a material',
  );
  // A waste treatment's name isn't a material's.
  await type.fill('Landfill of widgets, e2e');
  await expect(line.getByTestId(TEST_IDS.fieldHint)).toContainText('"Landfill of widgets, e2e" is');
  // The keyboard's choice stays when the search results arrive.
  await type.fill('all');
  await type.press('ArrowDown');
  await page.waitForTimeout(400);
  await type.press('Enter');
  await expect(type).toHaveValue('All waste types');
  // A click lists the types, whatever the field holds; typing searches the materials too.
  await type.blur();
  await type.click();
  await expect(page.getByRole('option').filter({ hasText: 'All waste types' })).toBeVisible();
  await type.fill('widg');
  await page.getByRole('option').filter({ hasText: 'Widget' }).first().click();
  await expect(type).toHaveValue('Widget');
  await expect(line.getByTestId(TEST_IDS.fieldHint)).toHaveCount(0);
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Unsaved changes')).toBeHidden();
});

test('a database parameter made on its own page can be used in every project', async () => {
  const { page } = ctx;
  await page
    .getByTestId(TEST_IDS.treeItem)
    .filter({ has: page.locator('.exp-node-name', { hasText: /^Database parameters$/ }) })
    .click();
  const database = section(page, 'parameters-database');
  await database.getByRole('button', { name: 'Input parameter' }).click();
  await database.getByTestId(TEST_IDS.exchangeName).fill('spare_steel');
  await database.getByTestId(TEST_IDS.exchangeAmount).fill('0.25');
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Unsaved changes')).toBeHidden();

  await openProcess(page, 'Widget');
  const steel = section(page, 'materialsFuels')
    .getByTestId(TEST_IDS.exchangeRow)
    .first()
    .getByTestId(TEST_IDS.exchangeAmount);
  await steel.fill('steel_mass + spare_steel');
  await expect(page.getByTestId(TEST_IDS.fieldError)).toHaveCount(0);
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Unsaved changes')).toBeHidden();
  await page.reload();
  await expect(steel).toHaveValue('steel_mass + spare_steel');

  // The project's own page lists it read-only and links to its page.
  await page.evaluate(async (name) => {
    const libs = await window.lca.invoke('library:list');
    location.hash = `#/explorer/parameters/${libs.find((l) => l.name === name)!.id}`;
  }, DEMO.project);
  await expect(section(page, 'parameters-project')).toBeVisible();
  await expect(database.getByRole('row').filter({ hasText: 'spare_steel' })).toContainText('0.25');
  await page.getByTestId(TEST_IDS.editDatabaseParameters).click();
  await expect(page.getByTestId(TEST_IDS.databaseParametersEditor)).toBeVisible();
});
