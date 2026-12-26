/** Copy chart and Save chart…, on the demo database. */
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

async function calculate(setupName: string) {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.navItem('calculations')).click();
  await page.getByTestId(TEST_IDS.setupItem).filter({ hasText: setupName }).click();
  await expect(page.getByTestId(TEST_IDS.setupName)).toHaveValue(setupName);
  await page.getByTestId(TEST_IDS.calculate).click();
  await expect(page.getByTestId(TEST_IDS.singleScore)).toBeVisible({ timeout: 60_000 });
}

/** Clicks Save chart… with the Save dialog answered by `file`; returns the name it suggested. */
async function save(chart: string, file: string): Promise<string> {
  const { app, page } = ctx;
  const out = path.join(ctx.userData, file);
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (...args: unknown[]) => {
      const o = args[args.length - 1] as { defaultPath?: string };
      (globalThis as { suggested?: string }).suggested = o.defaultPath;
      return Promise.resolve({ canceled: false, filePath });
    };
  }, out);
  await page.getByTestId(TEST_IDS.chart(chart)).getByTestId(TEST_IDS.chartSave).click();
  await expect(page.getByTestId(TEST_IDS.toast).filter({ hasText: file })).toBeVisible();
  return app.evaluate(() => (globalThis as { suggested?: string }).suggested ?? '');
}

const read = (file: string) => fs.readFileSync(path.join(ctx.userData, file), 'utf8');
/** The text a reader of the SVG sees, wrapped lines joined. */
const shownText = (svg: string) =>
  [...svg.matchAll(/>([^<>]+)</g)]
    .map((m) => m[1])
    .join(' ')
    .replace(/&amp;/g, '&');

function expectStandalone(svg: string) {
  expect(svg).toMatch(/^<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  for (const left of ['var(', 'class=', 'data-testid', '<title', '<style', 'style=', 'href']) {
    expect(svg).not.toContain(left);
  }
  expect(svg).toContain('font-family=');
}

test('Save chart… writes a picture that explains itself, the same in both themes', async () => {
  const { page } = ctx;
  await calculate(DEMO.analyzeSetup);
  await page.getByTestId(TEST_IDS.resultTab('weighting')).click();
  const chart = page.getByTestId(TEST_IDS.chart('weighting'));
  await expect(chart.getByTestId(TEST_IDS.chartBar).first()).toBeVisible();
  const legend = await chart.locator('.chart-legend li').allInnerTexts();
  expect(legend.at(-1)).toBe('Total');

  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  expect(await save('weighting', 'light.svg')).toBe(`${DEMO.analyzeSetup} Weighting.png`);
  const svg = read('light.svg');
  expectStandalone(svg);
  const text = shownText(svg);
  expect(text).toContain('Weighting');
  for (const name of legend) expect(text).toContain(name);
  const details = await page.getByTestId(TEST_IDS.resultDetails).locator('summary').innerText();
  const calculated = details.split(' · ').slice(0, 2).join(' · ');
  expect(calculated).toContain('Analyze 1 p Widget');
  expect(text).toContain(calculated);
  expect(svg).toContain('fill="rgb(42, 120, 214)"');
  expect(svg).toContain('fill="rgb(255, 255, 255)"');

  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await save('weighting', 'dark.svg');
  expect(read('dark.svg')).toBe(svg);
  await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));

  await save('weighting', 'chart.png');
  const png = fs.readFileSync(path.join(ctx.userData, 'chart.png'));
  expect(png.subarray(1, 4).toString()).toBe('PNG');
  // Twice the SVG's size, and drawn on: a picture of one colour would be far smaller.
  const [, width, height] = /^<svg [^>]*?width="(\d+)" height="(\d+)"/.exec(svg) ?? [];
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([
    Number(width) * 2,
    Number(height) * 2,
  ]);
  expect(png.length).toBeGreaterThan(10_000);
});

test('the contribution chart, a Compare chart and the network can be saved', async () => {
  const { page } = ctx;
  await calculate(DEMO.analyzeSetup);
  await page.getByTestId(TEST_IDS.resultTab('contribution')).click();
  await page.getByTestId(TEST_IDS.contributionCutoff).fill('0.5');
  await page.getByTestId(TEST_IDS.contributionShowChart).check();
  await page.waitForTimeout(400); // The cut-off follows the typing after 300 ms.
  const name = await save('contribution', 'contribution.svg');
  expect(name).toBe(`${DEMO.analyzeSetup} Process contribution.png`);
  expect(shownText(read('contribution.svg'))).toMatch(
    /Process contribution, Single score \(Pt\), Total .*Cut-off 0\.5 %/,
  );

  await page.getByTestId(TEST_IDS.resultTab('network')).click();
  await page.getByLabel('Max nodes').fill('9999');
  await page.waitForTimeout(400);
  const boxes = page.getByTestId(TEST_IDS.networkNode);
  await expect(boxes.first()).toBeVisible();
  expect(await save('network', 'network.svg')).toBe(`${DEMO.analyzeSetup} Network.png`);
  const network = read('network.svg');
  expectStandalone(network);
  expect(shownText(network)).toMatch(
    /Network, Single score \(Pt\), Total .*Cut-off 1 %, Max nodes 500/,
  );
  // The drawing is cut off at its edge, so no line can cross the text around it.
  expect(network).toMatch(/<svg x="16" y="\d+" width="\d+" height="\d+" overflow="hidden">/);
  // Lines between boxes are strokes without a fill, not black shapes.
  expect(network).toMatch(/<path [^>]*fill="none"/);

  await calculate(DEMO.compareSetup);
  await page.getByTestId(TEST_IDS.resultTab('characterization')).click();
  await save('characterization', 'compare.svg');
  expectStandalone(read('compare.svg'));
  expect(shownText(read('compare.svg'))).toContain('Compare 1 p');
});

test('Copy chart puts a PNG on the clipboard', async () => {
  const { app, page } = ctx;
  await calculate(DEMO.analyzeSetup);
  await page.getByTestId(TEST_IDS.resultTab('damage')).click();
  // A stand-in locally, so a test run never replaces what the developer has copied. The CI machine
  // uses its real clipboard.
  const real = process.env.CI !== undefined;
  await app.evaluate(({ clipboard }, useReal) => {
    const state = globalThis as { copied?: Electron.ClipboardItem[] };
    if (useReal) clipboard.clear();
    else {
      clipboard.write = (items) => {
        state.copied = items;
        return Promise.resolve();
      };
    }
  }, real);
  await page.getByTestId(TEST_IDS.chart('damage')).getByTestId(TEST_IDS.chartCopy).click();
  await expect(
    page.getByTestId(TEST_IDS.toast).filter({ hasText: 'Copied the chart' }),
  ).toBeVisible();
  const picture = await app.evaluate(async ({ clipboard, nativeImage }, useReal) => {
    const items = useReal
      ? await clipboard.read()
      : ((globalThis as { copied?: Electron.ClipboardItem[] }).copied ?? []);
    const item = items.find((i) => i.types.includes('image/png'));
    if (!item) return undefined;
    const blob = await item.getType('image/png');
    return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).getSize();
  }, real);
  expect(picture?.width).toBeGreaterThan(900);
  expect(picture?.height).toBeGreaterThan(200);
});

test('a cancelled dialog saves nothing, and another file type is refused', async () => {
  const { app, page } = ctx;
  await calculate(DEMO.analyzeSetup);
  await page.getByTestId(TEST_IDS.resultTab('damage')).click();
  const button = page.getByTestId(TEST_IDS.chart('damage')).getByTestId(TEST_IDS.chartSave);
  await app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: true, filePath: '' });
  });
  await button.click();
  await expect(button).toBeEnabled();
  await expect(page.getByTestId(TEST_IDS.toastError)).toHaveCount(0);

  const file = path.join(ctx.userData, 'chart.jpg');
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
  }, file);
  await button.click();
  await expect(page.getByTestId(TEST_IDS.toastError)).toContainText('.png or .svg');
  expect(fs.existsSync(file)).toBe(false);
});
