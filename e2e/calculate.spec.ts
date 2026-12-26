import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { TEST_IDS } from '../src/shared/testids';
import { buildDemoDatabase, DEMO } from '../test/helpers/demo-db';
import { launchApp, type LaunchedApp } from './helpers';

let ctx: LaunchedApp;

test.beforeAll(async () => {
  ctx = await launchApp((dbPath) => void buildDemoDatabase(dbPath));
});
test.afterAll(async () => ctx?.close());

const ALL_TABLES = [
  'inventory',
  'characterization',
  'damage',
  'normalization',
  'weighting',
  'contribution',
  'checks',
];

/** Exports through IPC to `out` (the Export buttons open a native save dialog). */
async function exportTo(out: string, extra: Record<string, unknown> = {}) {
  const { page } = ctx;
  const calcId = new URL(page.url().replace('#', '')).pathname.split('/').pop()!;
  await page.evaluate(
    async ({ calcId, out, extra }) => {
      const lca = (
        window as unknown as { lca: { invoke(c: string, a: unknown): Promise<unknown> } }
      ).lca;
      await lca.invoke('results:export', { calcId, format: 'xlsx', path: out, ...extra });
    },
    { calcId, out, extra },
  );
  expect(fs.existsSync(out)).toBe(true);
}

async function calculate(setupName: string) {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.navItem('calculations')).click();
  await page.getByTestId(TEST_IDS.setupItem).filter({ hasText: setupName }).click();
  await expect(page.getByTestId(TEST_IDS.setupEditor)).toBeVisible();
  await page.getByTestId(TEST_IDS.calculate).click();
  await expect(page.getByTestId(TEST_IDS.singleScore)).toBeVisible({ timeout: 60_000 });
}

test('Analyze: single score, damage chart, inventory filter, export', async () => {
  const { page } = ctx;
  await calculate(DEMO.analyzeSetup);
  await expect(page.getByTestId(TEST_IDS.singleScore)).toHaveText(/Pt$/);

  await page.getByTestId(TEST_IDS.resultTab('damage')).click();
  await expect(
    page.getByTestId(TEST_IDS.chart('damage')).getByTestId(TEST_IDS.chartCategory),
  ).toHaveCount(3);
  // Per impact category: the damage chart lists impact categories instead.
  const damageCategories = page
    .getByTestId(TEST_IDS.chart('damage'))
    .getByTestId(TEST_IDS.chartCategory);
  await expect(damageCategories.filter({ hasText: 'Human health' })).toHaveCount(1);
  await page.getByTestId(TEST_IDS.perImpactCategory).check();
  await expect(damageCategories.filter({ hasText: 'Climate change' })).toHaveCount(1);
  await expect(damageCategories.filter({ hasText: 'Human health' })).toHaveCount(0);
  await page.getByTestId(TEST_IDS.resultTab('characterization')).click();
  await expect(page.getByTestId(TEST_IDS.perImpactCategory)).toHaveCount(0);
  // One stacked bar per category from the columns that make up the Total (the Widget's
  // own column, Steel, Box, Electricity); the Total is no bar of its own. The share
  // charts draw no Total marker; the weighting chart, on one axis, keeps it.
  const characterization = page.getByTestId(TEST_IDS.chart('characterization'));
  await expect(characterization.getByTestId(TEST_IDS.chartBar)).toHaveCount(3 * 4);
  await expect(characterization.getByTestId(TEST_IDS.chartTotal)).toHaveCount(0);
  await page.getByTestId(TEST_IDS.resultTab('weighting')).click();
  const weighting = page.getByTestId(TEST_IDS.chart('weighting'));
  // A vertical SVG line has no width, so Playwright calls it hidden: count markers instead.
  await expect(weighting.getByTestId(TEST_IDS.chartCategory).first()).toBeVisible();
  const weightingCategories = await weighting.getByTestId(TEST_IDS.chartCategory).count();
  expect(weightingCategories).toBeGreaterThan(0);
  await expect(weighting.getByTestId(TEST_IDS.chartTotal)).toHaveCount(weightingCategories);
  await page.getByTestId(TEST_IDS.resultTab('characterization')).click();

  // The Total stays the first row whatever the sort, with each row's share of it.
  await page.getByTestId(TEST_IDS.resultTab('contribution')).click();
  const firstRow = page.getByTestId(TEST_IDS.resultRow).first();
  await expect(firstRow).toContainText('Total of all processes');
  await expect(firstRow).toContainText('100');
  await page.getByRole('columnheader', { name: /^Total/ }).click();
  await expect(firstRow).toContainText('Total of all processes');
  await page.getByTestId(TEST_IDS.contributionCutoff).fill('0');
  await expect(page.getByTestId(TEST_IDS.contributionHidden)).toContainText(
    'Every process is shown',
  );
  await page.getByTestId(TEST_IDS.contributionShowChart).check();
  await expect(page.getByTestId(TEST_IDS.chart('contribution'))).toBeVisible();
  await page.getByTestId(TEST_IDS.resultTab('characterization')).click();
  await exportTo(path.join(ctx.userData, 'per-category.xlsx'), {
    tables: ALL_TABLES,
    perImpactCategory: true,
  });

  await page.getByTestId(TEST_IDS.resultTab('inventory')).click();
  await expect(page.getByTestId(TEST_IDS.resultRow).first()).toBeVisible();
  const before = await page.getByTestId(TEST_IDS.resultRow).count();
  await page.getByLabel('Filter substances').fill('carbon dioxide');
  await expect.poll(async () => page.getByTestId(TEST_IDS.resultRow).count()).toBeLessThan(before);

  await exportTo(path.join(ctx.userData, 'inventory.xlsx'), { tables: ['inventory'] });

  // Checks: the demo method rates every substance in the result.
  await page.getByTestId(TEST_IDS.resultTab('checks')).click();
  await expect(page.getByTestId(TEST_IDS.checksTab)).toContainText(
    'Every substance in this result has a characterisation factor',
  );
});

// Which processes are behind a damage category; Tree and Network keep the choice.
test('Process contribution, Tree and Network share a damage category', async () => {
  const { page } = ctx;
  await calculate(DEMO.analyzeSetup);
  const rows = page.getByTestId(TEST_IDS.resultRow);
  await page.getByTestId(TEST_IDS.resultTab('damage')).click();
  const cells = (text: string) => rows.filter({ hasText: text }).first().getByRole('cell');
  const total = await cells('Human health').nth(2).innerText();
  expect(Number(total.replace(/[,\s]/g, ''))).toBeGreaterThan(0);

  await page.getByTestId(TEST_IDS.resultTab('contribution')).click();
  const indicator = page.getByTestId(TEST_IDS.indicatorSelect);
  const category = page.getByTestId(TEST_IDS.indicatorCategory);
  await expect(indicator).toHaveValue('Single score');
  await expect(category).toHaveCount(0);
  await indicator.selectOption('Damage assessment');
  await expect(category).toHaveValue('Human health');
  await expect(rows.first()).toContainText('DALY');
  await expect(rows.first()).toContainText(total);

  await page.getByTestId(TEST_IDS.resultTab('tree')).click();
  await expect(indicator).toHaveValue('Damage assessment');
  await expect(category).toHaveValue('Human health');
  await expect(page.getByTestId(TEST_IDS.treeNode).first()).toContainText('DALY');
  // Resources stays chosen at the next step, which has it too. Normalised results have no unit.
  await category.selectOption('Resources');
  await indicator.selectOption('Normalization');
  await expect(category).toHaveValue('Resources');

  await page.getByTestId(TEST_IDS.resultTab('network')).click();
  await expect(indicator).toHaveValue('Normalization');
  await expect(category).toHaveValue('Resources');
  await expect(page.getByTestId(TEST_IDS.networkNode).first()).toBeVisible();
  await indicator.selectOption('Damage assessment');
  await category.selectOption('Human health');
  await expect(page.getByTestId(TEST_IDS.networkNode).first()).toContainText('DALY');
});

// A result says what was calculated, amounts and switches included.
test('A result names its products, amounts and switches', async () => {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.navItem('calculations')).click();
  await page.getByTestId(TEST_IDS.setupItem).filter({ hasText: DEMO.analyzeSetup }).click();
  await expect(page.getByTestId(TEST_IDS.setupName)).toHaveValue(DEMO.analyzeSetup);
  await page.getByRole('group', { name: 'Product 1' }).getByLabel('Amount').fill('2.5');
  await page.getByLabel('Exclude long-term emissions').check();
  await page.getByTestId(TEST_IDS.calculate).click();
  const details = page.getByTestId(TEST_IDS.resultDetails);
  await expect(details).toContainText('Analyze 2.5 p Widget', { timeout: 60_000 });
  await expect(details).toContainText('without long-term emissions');
});

test('Compare: one single-score line per product', async () => {
  const { page } = ctx;
  await calculate(DEMO.compareSetup);
  await expect(page.getByTestId(TEST_IDS.singleScore)).toContainText('1 p Box');
  await expect(page.getByTestId(TEST_IDS.singleScore).locator('li')).toHaveCount(2);
  await expect(page.getByTestId(TEST_IDS.singleScore)).toContainText('Pt');
});

// Libraries and flow mapping count for one calculation of one setup.
test('A setup opens with its own libraries and flow mapping, whatever another one was given', async () => {
  const { page } = ctx;
  const open = async (name: string) => {
    await page.getByTestId(TEST_IDS.setupItem).filter({ hasText: name }).click();
    await expect(page.getByTestId(TEST_IDS.setupName)).toHaveValue(name);
  };
  // The list's own row: a library taken out moves to the "Add library…" choices next to it.
  const background = page
    .getByTestId(TEST_IDS.libraryOrder)
    .getByRole('button', { name: `Remove ${DEMO.background}`, exact: true });
  const mapping = page.getByTestId(TEST_IDS.flowMapping);
  await calculate(DEMO.analyzeSetup);
  const score = await page.getByTestId(TEST_IDS.singleScore).innerText();

  await page.getByTestId(TEST_IDS.navItem('calculations')).click();
  await open(DEMO.compareSetup);
  await background.click();
  await expect(background).toHaveCount(0);
  await mapping.selectOption('off');

  await open(DEMO.analyzeSetup);
  await expect(background).toHaveCount(1);
  await expect(mapping).toHaveValue('accepted');
  await page.getByTestId(TEST_IDS.calculate).click();
  await expect(page.getByTestId(TEST_IDS.singleScore)).toHaveText(score, { timeout: 60_000 });
});

// Until the next setup is loaded, the one before is neither shown nor calculated.
test('A setup that is still loading does not leave the one before to be calculated', async () => {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.navItem('calculations')).click();
  await page.getByTestId(TEST_IDS.setupItem).filter({ hasText: DEMO.compareSetup }).click();
  await expect(page.getByTestId(TEST_IDS.setupName)).toHaveValue(DEMO.compareSetup);
  // Two clicks in one go, faster than any database answers.
  const offered = await page.evaluate(
    ({ item, button, name }) => {
      const byId = (id: string) => [
        ...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
      ];
      byId(item)
        .find((e) => e.textContent.includes(name))!
        .click();
      return new Promise<boolean>((done) => {
        setTimeout(() => done(location.hash.includes('setup') && byId(button).length > 0), 0);
      });
    },
    { item: TEST_IDS.setupItem, button: TEST_IDS.calculate, name: DEMO.analyzeSetup },
  );
  expect(offered).toBe(false);
  await expect(page.getByTestId(TEST_IDS.setupName)).toHaveValue(DEMO.analyzeSetup);
  await expect(page.getByTestId(TEST_IDS.calculate)).toBeEnabled();
});

// Without an NW set the method has no single score; every table must still export.
test('Analyze without an NW set: export of all tables works', async () => {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.navItem('calculations')).click();
  await page.getByTestId(TEST_IDS.setupItem).filter({ hasText: DEMO.analyzeSetup }).click();
  await expect(page.getByTestId(TEST_IDS.setupEditor)).toBeVisible();
  const nwSet = page.getByTestId(TEST_IDS.setupNwSet);
  const stored = await nwSet.inputValue();
  await nwSet.selectOption('');
  await page.getByTestId(TEST_IDS.calculate).click();
  await expect(page.getByTestId(TEST_IDS.resultTab('characterization'))).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByTestId(TEST_IDS.singleScore)).toHaveCount(0);
  await expect(page.getByTestId(TEST_IDS.resultTab('weighting'))).toHaveCount(0);
  await exportTo(path.join(ctx.userData, 'no-set.xlsx'), { tables: ALL_TABLES });

  // The edit was never saved, so the setup keeps it for the next visit: put the set back.
  await page.getByTestId(TEST_IDS.navItem('calculations')).click();
  await page.getByTestId(TEST_IDS.setupItem).filter({ hasText: DEMO.analyzeSetup }).click();
  await expect(nwSet).toHaveValue('');
  await nwSet.selectOption(stored);
});

// Analyze from the editors, with the project's default method and NW set.
test('Analyze a process from its editor with the project default method', async () => {
  const { page } = ctx;
  // A new setup: picking the method selects its only NW set; make it the project's default.
  await page.getByTestId(TEST_IDS.navItem('calculations')).click();
  await page.getByRole('button', { name: 'New setup' }).click();
  await expect(page.getByTestId(TEST_IDS.setupEditor)).toBeVisible();
  await expect(page.getByTestId(TEST_IDS.setupMethod)).toHaveValue('');
  await expect(page.getByTestId(TEST_IDS.makeDefaultMethod)).toHaveCount(0);
  await page.getByTestId(TEST_IDS.setupMethod).selectOption(DEMO.method);
  await expect(page.getByTestId(TEST_IDS.setupNwSet)).toHaveValue(DEMO.nwSet);
  await page.getByTestId(TEST_IDS.makeDefaultMethod).click();
  await expect(page.getByTestId(TEST_IDS.defaultMethodNote)).toContainText(DEMO.project);

  // The process editor: Analyze opens a setup with 1 p of Widget and the default method.
  await page.getByTestId(TEST_IDS.navItem('explorer')).click();
  await page.getByTestId(TEST_IDS.explorerSearch).fill('widg');
  await page.getByTestId(TEST_IDS.searchResult).filter({ hasText: DEMO.widget }).click();
  await expect(page.getByTestId(TEST_IDS.processEditor)).toBeVisible();
  await page.getByTestId(TEST_IDS.analyze).click();
  await expect(page.getByTestId(TEST_IDS.setupEditor)).toBeVisible();
  await expect(page.getByTestId(TEST_IDS.setupName)).toHaveValue('Widget, analysis');
  const line = page.getByRole('group', { name: 'Product 1' });
  await expect(line.getByLabel('Product', { exact: true })).toHaveValue('Widget');
  await expect(line.getByLabel('Amount')).toHaveValue('1');
  await expect(line.getByLabel('Unit')).toHaveValue('p');
  // Options are methods by id; the selected one shows the method's name.
  await expect(page.getByTestId(TEST_IDS.setupMethod).locator('option:checked')).toHaveText(
    DEMO.method,
  );
  await expect(page.getByTestId(TEST_IDS.setupNwSet)).toHaveValue(DEMO.nwSet);
  await expect(page.getByTestId(TEST_IDS.calculate)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId(TEST_IDS.singleScore)).toHaveText(/Pt$/, { timeout: 60_000 });
});

test('Analyze a product stage; unsaved changes disable it', async () => {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.navItem('explorer')).click();
  await page.getByTestId(TEST_IDS.explorerSearch).fill('kit');
  await page.getByTestId(TEST_IDS.searchResult).filter({ hasText: DEMO.stage }).click();
  await expect(page.getByTestId(TEST_IDS.stageEditor)).toBeVisible();
  const analyze = page.getByTestId(TEST_IDS.analyze);
  await expect(analyze).toBeEnabled();
  const amount = page.getByTestId(TEST_IDS.exchangeAmount).first();
  await amount.fill('7');
  await expect(analyze).toBeDisabled();
  await expect(analyze).toHaveAttribute('title', 'Save first');
  await page.getByTestId(TEST_IDS.revert).click();
  await expect(analyze).toBeEnabled();
  await analyze.click();
  await expect(page.getByTestId(TEST_IDS.setupName)).toHaveValue(`${DEMO.stage}, analysis`);
  // Options are methods by id; the selected one shows the method's name.
  await expect(page.getByTestId(TEST_IDS.setupMethod).locator('option:checked')).toHaveText(
    DEMO.method,
  );
});

// Compare a selection from the Explorer; the selection carries across searches.
test('Compare items selected in the Explorer search', async () => {
  const { page } = ctx;
  const compare = page.getByTestId(TEST_IDS.compareSelected);
  const result = (name: string) =>
    page.getByTestId(TEST_IDS.searchResult).filter({ hasText: name });
  await page.getByTestId(TEST_IDS.navItem('explorer')).click();
  await page.getByTestId(TEST_IDS.explorerSearch).fill('widg');
  await result(DEMO.widget).click();
  await expect(page.getByTestId(TEST_IDS.processEditor)).toBeVisible();
  const widgetUrl = page.url();
  // One item (the open one) is selected: nothing to compare yet.
  await expect(result(DEMO.widget)).toHaveAttribute('aria-selected', 'true');
  await expect(compare).toBeDisabled();
  await expect(page.getByTestId(TEST_IDS.clearSelection)).toBeVisible();

  // Another search; Ctrl+click adds to the selection without opening the item.
  await page.getByTestId(TEST_IDS.explorerSearch).fill('pack');
  await result(DEMO.box).click({ modifiers: ['ControlOrMeta'] });
  await expect(result(DEMO.box)).toHaveAttribute('aria-selected', 'true');
  expect(page.url()).toBe(widgetUrl);
  await expect(compare).toHaveText('Compare (2)');
  await expect(compare).toBeEnabled();

  // Ctrl+click again removes it; Ctrl+Space adds the focused result back.
  await result(DEMO.box).click({ modifiers: ['ControlOrMeta'] });
  await expect(result(DEMO.box)).toHaveAttribute('aria-selected', 'false');
  await expect(compare).toBeDisabled();
  await result(DEMO.box).focus();
  await page.keyboard.press('ControlOrMeta+Space');
  await expect(compare).toHaveText('Compare (2)');

  await compare.click();
  await expect(page.getByTestId(TEST_IDS.setupEditor)).toBeVisible();
  await expect(page.getByTestId(TEST_IDS.setupName)).toHaveValue('Widget vs Box');
  await expect(page.getByRole('radio', { name: 'Compare' })).toBeChecked();
  for (const [i, product] of ['Widget', 'Box'].entries()) {
    const line = page.getByRole('group', { name: `Product ${i + 1}` });
    await expect(line.getByLabel('Product', { exact: true })).toHaveValue(product);
    await expect(line.getByLabel('Amount')).toHaveValue('1');
    await expect(line.getByLabel('Unit')).toHaveValue('p');
  }
  // The project's default method (set by the Analyze test above), else picked here.
  const method = page.getByTestId(TEST_IDS.setupMethod);
  if ((await method.inputValue()) === '') await method.selectOption(DEMO.method);
  await expect(page.getByTestId(TEST_IDS.setupNwSet)).toHaveValue(DEMO.nwSet);
  await page.getByTestId(TEST_IDS.calculate).click();
  await expect(page.getByTestId(TEST_IDS.singleScore).locator('li')).toHaveCount(2, {
    timeout: 60_000,
  });
});

// The life cycle must not calculate without its end of life, and says why at once.
test('A life cycle whose end of life names a missing scenario stops, with the reason in view', async () => {
  const { page } = ctx;
  const id = await page.evaluate(async (project) => {
    type Lca = { invoke(c: string, ...a: unknown[]): Promise<unknown> };
    const lca = (window as unknown as { lca: Lca }).lca;
    const stages = (await lca.invoke('stage:list', { text: 'kit' })) as {
      libraryId: number;
      library: string;
    }[];
    const libraryId = stages.find((s) => s.library === project)!.libraryId;
    const create = async (stageType: string, name: string, lines: unknown[]) =>
      (await lca.invoke('stage:create', {
        libraryId,
        stage: {
          stageType,
          products: [{ name, amount: 1, unit: 'p', category: '' }],
          lines,
          parameters: [],
          unverified: false,
        },
      })) as { id: number };
    // Its part is measured by mass, so there is something to send to the end of life.
    await create('assembly', 'Steel frame', [
      { section: 'materialsAssemblies', name: 'Steel, demo', amount: 2, unit: 'kg' },
    ]);
    const lifeCycle = await create('life cycle', 'Frame life', [
      { section: 'assembly', name: 'Steel frame', amount: 1, unit: 'p' },
      { section: 'wasteOrDisposalScenario', name: 'Frame waste', amount: 1, unit: 'p' },
    ]);
    return lifeCycle.id;
  }, DEMO.project);
  await page.evaluate((stageId) => {
    location.hash = `#/explorer/stage/${stageId}`;
  }, id);
  await expect(page.getByTestId(TEST_IDS.stageEditor)).toBeVisible();
  await page.getByTestId(TEST_IDS.analyze).click();
  await expect(page.getByTestId(TEST_IDS.setupName)).toHaveValue('Frame life, analysis');
  const method = page.getByTestId(TEST_IDS.setupMethod);
  if ((await method.inputValue()) === '') await method.selectOption(DEMO.method);
  await page.getByTestId(TEST_IDS.calculate).click();
  await expect(page.getByRole('alert')).toContainText('The model cannot be calculated', {
    timeout: 60_000,
  });
  await expect(
    page.getByText('No waste treatment or waste scenario provides "Frame waste"'),
  ).toBeVisible();
});

// The choices end with another setup, not with a save or an Undo of this one.
test('A setup keeps its chosen libraries through a save and an Undo', async () => {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.navItem('explorer')).click();
  await page.getByTestId(TEST_IDS.explorerSearch).fill('widg');
  await page.getByTestId(TEST_IDS.searchResult).filter({ hasText: DEMO.widget }).click();
  await page.getByTestId(TEST_IDS.analyze).click();
  const name = page.getByTestId(TEST_IDS.setupName);
  await expect(name).toHaveValue('Widget, analysis');
  // The list's own row: a library taken out moves to the "Add library…" choices next to it.
  const background = page
    .getByTestId(TEST_IDS.libraryOrder)
    .getByRole('button', { name: `Remove ${DEMO.background}`, exact: true });
  await background.click();
  await expect(background).toHaveCount(0);

  const save = page.getByTestId(TEST_IDS.saveSetup);
  await save.click();
  await expect(page).toHaveURL(/calculations\/setup\/\d+$/);
  await expect(background).toHaveCount(0);
  await name.fill('Widget, renamed');
  await save.click();
  await expect(save).toBeDisabled();
  await expect(background).toHaveCount(0);
  await page.evaluate(() =>
    (window as unknown as { lca: { invoke(c: string): Promise<unknown> } }).lca.invoke('edit:undo'),
  );
  await expect(name).toHaveValue('Widget, analysis');
  await expect(background).toHaveCount(0);
});

// The newest five results are kept; an older one says so and can be calculated again.
test('The sixth result replaces the oldest, which offers Calculate again', async () => {
  const { page } = ctx;
  await calculate(DEMO.analyzeSetup);
  const oldest = page.url();
  for (let i = 0; i < 5; i++) await calculate(DEMO.analyzeSetup);
  await page.getByTestId(TEST_IDS.navItem('results')).click();
  const runs = page.getByTestId(TEST_IDS.resultRun);
  await expect(runs.nth(4)).toContainText('Done');
  await expect(runs.nth(5)).toContainText('No longer kept');
  await expect(runs.nth(5)).toContainText(DEMO.method);

  await page.goto(oldest);
  const again = page.getByTestId(TEST_IDS.calculateAgain);
  await expect(page.getByTestId(TEST_IDS.resultView)).toContainText('no longer kept');
  await again.click();
  await expect(page.getByTestId(TEST_IDS.singleScore)).toHaveText(/Pt$/, { timeout: 60_000 });
  expect(page.url()).not.toBe(oldest);
});

test('Parameter sets: one result column per set, kept with the setup', async () => {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.navItem('calculations')).click();
  await page.getByTestId(TEST_IDS.setupItem).filter({ hasText: DEMO.analyzeSetup }).click();
  const sets = page.getByTestId(TEST_IDS.parameterSets);
  await expect(page.getByTestId(TEST_IDS.addParameterSet)).toBeDisabled();
  await page.getByTestId(TEST_IDS.addSetParameter).click();
  await page
    .getByTestId(TEST_IDS.parameterPicker)
    .getByRole('checkbox', { name: /^steel_mass/ })
    .check({ timeout: 60_000 });
  await page.getByTestId(TEST_IDS.addChosenParameters).click();
  await page.getByTestId(TEST_IDS.addParameterSet).click();
  await page.getByTestId(TEST_IDS.addParameterSet).click();
  await sets.getByLabel('Name of set 2').fill('No steel');
  const value = sets.getByLabel('steel_mass in No steel');
  await expect(value).toHaveValue('0.4');
  // An empty value stops both saving and calculating.
  await value.fill('');
  await page.keyboard.press('Control+s');
  await expect(sets.getByText('Enter a number')).toBeVisible();
  await value.fill('0');
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId(TEST_IDS.saveSetup)).toBeDisabled();

  // Stored: still there after another setup was open.
  await page.getByTestId(TEST_IDS.setupItem).filter({ hasText: DEMO.compareSetup }).click();
  await expect(page.getByTestId(TEST_IDS.parameterSetRow)).toHaveCount(0);
  await calculate(DEMO.analyzeSetup);
  const scores = page.getByTestId(TEST_IDS.singleScore).getByRole('listitem');
  await expect(scores).toHaveText([/^Baseline/, /^No steel/]);
  await page.getByTestId(TEST_IDS.resultTab('network')).click();
  await page.getByLabel('Result column').selectOption({ label: 'No steel' });
  await expect(page.getByTestId(TEST_IDS.resultDetails)).toContainText('with 2 parameter sets');

  // Undo brings the setup without sets back.
  await page.getByTestId(TEST_IDS.navItem('calculations')).click();
  await page.getByTestId(TEST_IDS.setupItem).filter({ hasText: DEMO.analyzeSetup }).click();
  await expect(page.getByTestId(TEST_IDS.parameterSetRow)).toHaveCount(1);
  await page.getByTestId(TEST_IDS.undo).click();
  await expect(page.getByTestId(TEST_IDS.parameterSetRow)).toHaveCount(0);
});
