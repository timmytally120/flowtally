import { expect, test, type Page } from '@playwright/test';
import { buildDemoDatabase, DEMO } from '../test/helpers/demo-db';
import { TEST_IDS } from '../src/shared/testids';
import { launchApp, type LaunchedApp } from './helpers';

// Unsaved work: new-object drafts survive navigation, the new-process form starts calm, stored
// stages keep their edits, and closing the window asks first. Drafts of objects
// changed elsewhere come back with a banner, those of deleted objects go with a notice,
// and the top bar's Undo says what it undoes.

let ctx: LaunchedApp;

test.beforeAll(async () => {
  ctx = await launchApp((dbPath) => void buildDemoDatabase(dbPath));
});
test.afterAll(async () => ctx?.close());

const section = (page: Page, key: string) => page.getByTestId(TEST_IDS.section(key));
const nav = (page: Page, route: 'explorer' | 'methods') =>
  page.getByTestId(TEST_IDS.navItem(route)).click();

async function newProcess(page: Page): Promise<void> {
  await nav(page, 'explorer');
  await page.getByLabel('Target project').selectOption({ label: DEMO.project });
  await page.getByTestId(TEST_IDS.newProcess).click();
  await expect(page.getByTestId(TEST_IDS.processEditor)).toBeVisible();
}

async function idOf(page: Page, channel: string, text: string): Promise<number> {
  return page.evaluate(
    async ({ c, t }) => {
      type Lca = { invoke(c: string, ...a: unknown[]): Promise<unknown> };
      const lca = (window as unknown as { lca: Lca }).lca;
      const hits = (await lca.invoke(c, { text: t })) as { id: number }[];
      if (!hits[0]) throw new Error(`Nothing matches "${t}"`);
      return hits[0].id;
    },
    { c: channel, t: text },
  );
}

async function call<T>(page: Page, channel: string, args?: unknown): Promise<T> {
  return page.evaluate(
    async ({ c, a }) => {
      type Lca = { invoke(c: string, ...a: unknown[]): Promise<unknown> };
      return (window as unknown as { lca: Lca }).lca.invoke(c, ...(a === undefined ? [] : [a]));
    },
    { c: channel, a: args },
  ) as Promise<T>;
}

/** Whether closing the window would ask about unsaved changes (the renderer's unload guard). */
const closeWouldAsk = (page: Page) =>
  page.evaluate(() => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });

const openProcess = async (page: Page, id: number) => {
  await page.evaluate((i) => {
    location.hash = `#/explorer/process/${i}`;
  }, id);
  await expect(page.getByTestId(TEST_IDS.processEditor)).toBeVisible();
};
const electricity = (page: Page) =>
  section(page, 'electricityHeat')
    .getByTestId(TEST_IDS.exchangeRow)
    .first()
    .getByTestId(TEST_IDS.exchangeAmount);

// The next three run first, while nothing is left unsaved.
test("the top bar's Undo names the open draft's unsaved edit, which a click undoes", async () => {
  const { page } = ctx;
  const undo = page.getByTestId(TEST_IDS.undo);
  await newProcess(page);
  await expect(undo).toBeDisabled();
  await expect(undo).toHaveAttribute('title', 'Undo (Ctrl+Z)');

  await page.getByTestId(TEST_IDS.processName).fill('Typed');
  await expect(undo).toBeEnabled();
  await expect(undo).toHaveAttribute('title', 'Undo unsaved edit (Ctrl+Z)');
  const redo = page.getByTestId(TEST_IDS.redo);
  await expect(redo).toBeDisabled();

  await undo.click();
  await expect(page.getByTestId(TEST_IDS.processName)).toHaveValue('');
  await expect(undo).toBeDisabled();
  await expect(redo).toBeEnabled();
  await expect(redo).toHaveAttribute('title', 'Redo unsaved edit (Ctrl+Y)');
  await nav(page, 'methods');
  expect(await closeWouldAsk(page)).toBe(false);
});

test('unsaved edits of a deleted process are dropped with a notice, and closing no longer asks', async () => {
  const { page } = ctx;
  const libs = await call<{ id: number; name: string }[]>(page, 'library:list');
  const project = libs.find((l) => l.name === DEMO.project)!;
  const widget = await call<{ process: { products: object[] } }>(page, 'process:get', {
    id: await idOf(page, 'search:processes', DEMO.widget),
  });
  const created = await call<{ id: number }>(page, 'process:create', {
    libraryId: project.id,
    process: {
      ...widget.process,
      name: 'Doomed process',
      products: widget.process.products.map((p) => ({ ...p, name: 'Doomed product' })),
    },
  });

  await openProcess(page, created.id);
  await electricity(page).fill('9');
  await expect(page.getByText('Unsaved changes')).toBeVisible();
  await nav(page, 'methods');
  expect(await closeWouldAsk(page)).toBe(true);

  await call(page, 'process:delete', { id: created.id });
  await expect(page.getByTestId(TEST_IDS.toast)).toContainText(
    'Dropped your unsaved edits to process "Doomed process": it no longer exists.',
  );
  expect(await closeWouldAsk(page)).toBe(false);
});

test('unsaved edits made before an Undo elsewhere come back on the new stored value, with a banner', async () => {
  const { page } = ctx;
  const id = await idOf(page, 'search:processes', DEMO.widget);
  await openProcess(page, id);
  const before = await electricity(page).inputValue();
  await electricity(page).fill('7');
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Unsaved changes')).toBeHidden();
  await electricity(page).fill('8');

  // Undo the save from another screen: the stored process goes back under the parked draft.
  await nav(page, 'methods');
  const undo = page.getByTestId(TEST_IDS.undo);
  await expect(undo).toHaveAttribute('title', /^Undo: Edit process/);
  await undo.click();
  await expect(page.getByTestId(TEST_IDS.redo)).toHaveAttribute('title', /^Redo: Edit process/);

  await openProcess(page, id);
  await expect(electricity(page)).toHaveValue('8');
  await expect(page.getByText('Unsaved changes')).toBeVisible();
  await expect(page.getByTestId(TEST_IDS.staleDraft)).toContainText('changed elsewhere');
  await page.getByTestId(TEST_IDS.discardDraft).click();
  await expect(electricity(page)).toHaveValue(before);
  await expect(page.getByTestId(TEST_IDS.staleDraft)).toHaveCount(0);
  await expect(page.getByText('Unsaved changes')).toBeHidden();
});

test('a new process keeps its unsaved draft when you leave and come back, until discarded', async () => {
  const { page } = ctx;
  await newProcess(page);
  await expect(page.getByTestId(TEST_IDS.restoredDraft)).toHaveCount(0);
  await page.getByTestId(TEST_IDS.processName).fill('Half-entered process');
  const materials = section(page, 'materialsFuels');
  await materials.getByTestId(TEST_IDS.addRow).click();
  await materials
    .getByTestId(TEST_IDS.exchangeRow)
    .last()
    .getByTestId(TEST_IDS.exchangeName)
    .fill('Steel');

  await nav(page, 'methods');
  await newProcess(page);
  await expect(page.getByTestId(TEST_IDS.processName)).toHaveValue('Half-entered process');
  await expect(materials.getByTestId(TEST_IDS.exchangeRow)).toHaveCount(1);
  await expect(page.getByTestId(TEST_IDS.restoredDraft)).toBeVisible();
  await expect(page.getByText('Unsaved changes')).toBeVisible();

  await page.getByTestId(TEST_IDS.discardDraft).click();
  await expect(page.getByTestId(TEST_IDS.processName)).toHaveValue('');
  await expect(page.getByTestId(TEST_IDS.restoredDraft)).toHaveCount(0);
  await expect(page.getByText('Unsaved changes')).toBeHidden();

  // Discarded means gone: the next new process starts blank.
  await nav(page, 'methods');
  await newProcess(page);
  await expect(page.getByTestId(TEST_IDS.processName)).toHaveValue('');
  await expect(page.getByTestId(TEST_IDS.restoredDraft)).toHaveCount(0);
});

test('a new process opens without errors; they show for edited fields and on save', async () => {
  const { page } = ctx;
  await newProcess(page);
  await expect(page.getByTestId(TEST_IDS.fieldError)).toHaveCount(0);

  // An edited field shows its error straight away.
  const name = page.getByTestId(TEST_IDS.processName);
  await name.fill('x');
  await name.fill('');
  await expect(page.getByTestId(TEST_IDS.fieldError)).toHaveCount(1);
  await expect(page.getByTestId(TEST_IDS.fieldError)).toContainText('required');

  // Saving shows the rest (the blank product name) too.
  await page.getByTestId(TEST_IDS.saveProcess).click();
  await expect(page.getByTestId(TEST_IDS.toastError)).toContainText('before saving');
  await expect(page.getByTestId(TEST_IDS.fieldError)).toHaveCount(2);
});

test('a stored product stage keeps unsaved edits when you leave and come back', async () => {
  const { page } = ctx;
  const open = async () => {
    const id = await idOf(page, 'stage:list', DEMO.stage);
    await page.evaluate((i) => {
      location.hash = `#/explorer/stage/${i}`;
    }, id);
    await expect(page.getByTestId(TEST_IDS.stageEditor)).toBeVisible();
  };
  const amount = () =>
    section(page, 'materialsAssemblies')
      .getByTestId(TEST_IDS.exchangeRow)
      .first()
      .getByTestId(TEST_IDS.exchangeAmount);

  await open();
  await expect(amount()).toHaveValue('2');
  await amount().fill('5');
  await expect(page.getByText('Unsaved changes')).toBeVisible();
  await nav(page, 'methods');
  await open();
  await expect(amount()).toHaveValue('5');
  await expect(page.getByText('Unsaved changes')).toBeVisible();
  await page.getByTestId(TEST_IDS.revert).click();
  await expect(amount()).toHaveValue('2');
});

// Last: it closes the app.
test('a rendering error replaces only the screen, and the unsaved draft comes back', async () => {
  const { page } = ctx;
  await newProcess(page);
  await page.getByTestId(TEST_IDS.processName).fill('Process before the crash');

  // The probe throws only in test runs (`window.lca.testMode`), inside the screen's boundary.
  await page.evaluate(() => window.dispatchEvent(new Event('lca:test-render-error')));
  const fallback = page.getByTestId(TEST_IDS.screenError);
  await expect(fallback).toBeVisible();
  await expect(fallback).toContainText('This screen ran into a problem');
  await expect(fallback).toContainText('Test render error');
  await expect(page.getByTestId(TEST_IDS.processEditor)).toHaveCount(0);
  // The shell stays: the top bar and the nav bar still work.
  await expect(page.getByTestId(TEST_IDS.topBar)).toBeVisible();
  await expect(page.getByTestId(TEST_IDS.nav)).toBeVisible();

  await nav(page, 'methods');
  await expect(fallback).toHaveCount(0);
  await newProcess(page);
  await expect(page.getByTestId(TEST_IDS.processName)).toHaveValue('Process before the crash');
  await expect(page.getByTestId(TEST_IDS.restoredDraft)).toBeVisible();

  // Try again re-renders the same screen.
  await page.evaluate(() => window.dispatchEvent(new Event('lca:test-render-error')));
  await expect(fallback).toBeVisible();
  await fallback.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId(TEST_IDS.processName)).toHaveValue('Process before the crash');
  await page.getByTestId(TEST_IDS.discardDraft).click();
  await expect(page.getByText('Unsaved changes')).toBeHidden();
});

test('closing the window with unsaved changes asks first, and Cancel keeps it open', async () => {
  const { app, page } = ctx;
  const id = await idOf(page, 'search:processes', DEMO.widget);
  await page.evaluate((i) => {
    location.hash = `#/explorer/process/${i}`;
  }, id);
  const amount = section(page, 'electricityHeat')
    .getByTestId(TEST_IDS.exchangeRow)
    .first()
    .getByTestId(TEST_IDS.exchangeAmount);
  await amount.fill('9');
  await expect(page.getByText('Unsaved changes')).toBeVisible();

  const answer = (choice: number) =>
    app.evaluate(({ dialog }, c) => {
      const g = globalThis as { closeAsked?: number };
      g.closeAsked = 0;
      dialog.showMessageBoxSync = () => {
        g.closeAsked = (g.closeAsked ?? 0) + 1;
        return c;
      };
    }, choice);
  const asked = () => app.evaluate(() => (globalThis as { closeAsked?: number }).closeAsked);
  const closeWindow = () =>
    app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.close();
    });

  await answer(1); // Cancel
  await closeWindow();
  await expect.poll(asked).toBe(1);
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  await expect(amount).toHaveValue('9');

  await answer(0); // Close anyway
  const closed = app.waitForEvent('close');
  await closeWindow().catch(() => undefined);
  await closed;
});
