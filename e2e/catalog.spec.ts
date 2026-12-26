/**
 * Acceptance: download an open database from the catalog, import it, see it in the
 * explorer. ELCD itself is login-only, so a small test catalog entry is served from a local
 * server instead (`FLOWTALLY_CATALOG`, honoured only in unpackaged test runs).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { startTestServer, type TestServer } from '../src/main/services/downloads/test-server';
import { TEST_IDS } from '../src/shared/testids';
import { buildDemoDatabase } from '../test/helpers/demo-db';
import { MINI, miniCatalog, miniPackageZip } from '../test/helpers/mini-package';
import { launchApp, type LaunchedApp } from './helpers';

const body = miniPackageZip();
let server: TestServer;
let dir: string;
let catalogFile: string;

test.beforeAll(async () => {
  server = await startTestServer({ body, etag: '"mini-1"', chunkSize: 256 });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-e2e-catalog-'));
  catalogFile = path.join(dir, 'catalog.json');
  fs.writeFileSync(catalogFile, JSON.stringify(miniCatalog(server.url, body.length)));
});
test.afterAll(async () => {
  await server?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const launch = (): Promise<LaunchedApp> =>
  launchApp((dbPath) => void buildDemoDatabase(dbPath), { FLOWTALLY_CATALOG: catalogFile });

const card = (page: Page, id: string): Locator =>
  page.locator(`[data-testid="${TEST_IDS.catalogCard}"][data-catalog-id="${id}"]`);

async function openCatalog(page: Page): Promise<void> {
  await page.getByTestId(TEST_IDS.navItem('data')).click();
  await page.getByTestId(TEST_IDS.dataTab('catalog')).click();
  await expect(card(page, 'mini-db')).toBeVisible();
}

async function acceptLicence(page: Page): Promise<void> {
  const dialog = page.getByTestId(TEST_IDS.licenceDialog);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Test data licence');
  await expect(page.getByTestId(TEST_IDS.licenceConfirm)).toBeDisabled();
  await page.getByTestId(TEST_IDS.licenceAccept).check();
  await page.getByTestId(TEST_IDS.licenceConfirm).click();
}

test('download → licence → import → the library is in the explorer', async () => {
  const ctx = await launch();
  try {
    const { page } = ctx;
    await openCatalog(page);
    const mini = card(page, 'mini-db');
    await expect(mini.getByTestId(TEST_IDS.catalogStatus)).toHaveText('Not downloaded');
    await mini.getByTestId(TEST_IDS.catalogDownload).click();
    await acceptLicence(page);
    await expect(mini.getByTestId(TEST_IDS.catalogStatus)).toHaveText('Downloaded', {
      timeout: 20_000,
    });

    await mini.getByTestId(TEST_IDS.catalogImport).click();
    await expect(page).toHaveURL(/#\/data\/import\?/);
    const preview = page.getByTestId(TEST_IDS.importStep('preview'));
    await expect(preview.getByTestId(TEST_IDS.importCounts)).toContainText('Processes', {
      timeout: 20_000,
    });
    await expect(preview.getByTestId(TEST_IDS.importFormat)).toContainText('JSON-LD');
    await page.getByTestId(TEST_IDS.importNext).click();
    await page.getByTestId(TEST_IDS.mappingSkip).click();

    const destination = page.getByTestId(TEST_IDS.importStep('destination'));
    await expect(destination.getByTestId(TEST_IDS.destinationName)).toHaveValue(
      'Mini open database',
    );
    await page.getByTestId(TEST_IDS.importConfirm).click();
    await expect(page.getByTestId(TEST_IDS.importDone)).toBeVisible({ timeout: 20_000 });

    await page.getByTestId(TEST_IDS.importOpenLibrary).click();
    await expect(page.getByTestId(TEST_IDS.routeTitle)).toHaveText('Explorer');
    await expect(
      page.getByTestId(TEST_IDS.treeItem).filter({ hasText: 'Mini open database' }),
    ).toBeVisible();
    await page.getByTestId(TEST_IDS.explorerSearch).fill('mini steel');
    await expect(
      page.getByTestId(TEST_IDS.searchResult).filter({ hasText: MINI.steel }),
    ).toBeVisible();
  } finally {
    await ctx.close();
  }
});

test('a stalled download can be cancelled and resumed', async () => {
  server.set({ stallAfter: 1024 });
  const ctx = await launch();
  try {
    const { page } = ctx;
    await openCatalog(page);
    const mini = card(page, 'mini-db');
    await mini.getByTestId(TEST_IDS.catalogDownload).click();
    await acceptLicence(page);
    await expect(mini.getByTestId(TEST_IDS.catalogStatus)).toHaveText('Downloading');
    await mini.getByTestId(TEST_IDS.catalogCancel).click();
    await expect(mini.getByTestId(TEST_IDS.catalogStatus)).toHaveText('Cancelled');

    server.set({ stallAfter: undefined });
    await mini.getByTestId(TEST_IDS.catalogRetry).click();
    // Accepted before: no second licence dialog.
    await expect(mini.getByTestId(TEST_IDS.catalogStatus)).toHaveText('Downloaded', {
      timeout: 20_000,
    });
    await expect(page.getByTestId(TEST_IDS.licenceDialog)).toHaveCount(0);
    // The second request resumed from where the first stopped.
    expect(server.requests.some((r) => r.range?.startsWith('bytes=1024-'))).toBe(true);
  } finally {
    server.set({ stallAfter: undefined });
    await ctx.close();
  }
});

test('a login-only entry offers its page and the import of a downloaded file', async () => {
  const ctx = await launch();
  try {
    const { page } = ctx;
    await openCatalog(page);
    const login = card(page, 'mini-login');
    await expect(login.getByTestId(TEST_IDS.catalogOpenPage)).toBeVisible();
    await expect(login.getByTestId(TEST_IDS.catalogDownload)).toHaveCount(0);
    await login.getByTestId(TEST_IDS.catalogImportFile).click();
    const dialog = page.getByTestId(TEST_IDS.licenceDialog);
    await expect(dialog).toContainText('Test terms');
    await page.getByTestId(TEST_IDS.licenceAccept).check();
    await page.getByTestId(TEST_IDS.licenceConfirm).click();
    await expect(page).toHaveURL(/#\/data\/import\?catalog=mini-login$/);
    await expect(page.getByTestId(TEST_IDS.importStep('file'))).toContainText(
      'Mini login-only database',
    );
  } finally {
    await ctx.close();
  }
});
