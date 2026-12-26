/**
 * Acceptance (mocked model): an unmatched flow → Suggest → the assistant's proposal is
 * shown → Accept → the rule is saved → importing the file again matches the flow by that rule.
 * Also the Settings screen, the assistant's search with links to the explorer, the activity log,
 * and that every AI control disappears without a key. The model is a scripted fake API on
 * loopback (`FLOWTALLY_AI_BASE_URL`, honoured only in unpackaged test runs).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { LINKS, TEST_IDS } from '../src/shared/testids';
import { buildDemoDatabase, DEMO } from '../test/helpers/demo-db';
import {
  FAKE_KEY,
  lastToolResults,
  startFakeAnthropic,
  suggestSources,
  text,
  toolUse,
  type FakeAnthropic,
  type Responder,
} from '../test/helpers/fake-anthropic';
import { MINI, writeMiniPackage } from '../test/helpers/mini-package';
import { launchApp, type LaunchedApp } from './helpers';

test.describe.configure({ mode: 'serial' });

let ctx: LaunchedApp;
let fake: FakeAnthropic;
let dir: string;
let pkg: string;

const RATIONALE = 'Same substance: fossil carbon dioxide emitted to air.';

/** Searches the method's flows for the unmatched flow, proposes `Carbon dioxide`, then ends. */
const suggestScript: Responder = (body) => {
  const results = lastToolResults(body);
  const first = results[0];
  if (!first) {
    return {
      content: [
        { type: 'thinking', thinking: '', signature: 'sig-1' },
        toolUse('tu_search', 'search_substances', { query: 'carbon dioxide', within: 'method' }),
      ],
    };
  }
  if (first.tool_use_id === 'tu_search') {
    const hits = JSON.parse(String(first.content)) as {
      list: string;
      name: string;
      context: string;
      unit: string;
      uuid?: string;
    }[];
    const hit = hits.find((h) => h.name === MINI.co2);
    const source = suggestSources(body).find((s) => s.name === MINI.unmatched);
    if (!hit || !source) return { content: [text('Nothing to propose.')] };
    return {
      content: [
        toolUse('tu_propose', 'propose_mapping', {
          proposals: [
            {
              source_key: source.key,
              target: {
                list: hit.list,
                name: hit.name,
                context: hit.context,
                unit: hit.unit,
                uuid: hit.uuid ?? null,
              },
              factor: null,
              condition: '=',
              confidence: 0.92,
              rationale: RATIONALE,
            },
          ],
        }),
      ],
    };
  }
  return { content: [text('Proposed a mapping for 1 flow.')] };
};

/** Searches processes and answers with a link to the first hit. */
const searchScript: Responder = (body) => {
  const first = lastToolResults(body)[0];
  if (!first) {
    return { content: [toolUse('tu_p', 'search_processes', { query: 'widget' })] };
  }
  const hits = JSON.parse(String(first.content)) as { id: number; name: string }[];
  const hit = hits[0];
  return {
    content: [text(hit ? `Best match:\n- [[process:${hit.id}]] makes widgets.` : 'No match.')],
  };
};

test.beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-e2e-ai-'));
  pkg = writeMiniPackage(path.join(dir, 'mini-db.zip'));
  fake = await startFakeAnthropic({ respond: suggestScript });
  ctx = await launchApp((dbPath) => void buildDemoDatabase(dbPath), {
    FLOWTALLY_AI_BASE_URL: fake.url,
  });
});
test.afterAll(async () => {
  await ctx?.close();
  await fake?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    window.location.hash = h;
  }, hash);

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
  await expect(page.getByTestId(TEST_IDS.mappingCount('matched'))).toHaveText(/\d/);
}

test('without a key the wizard offers no AI suggestions', async () => {
  const { page } = ctx;
  await previewAndReview(page);
  await page.getByTestId(TEST_IDS.mappingGroup('unmatched')).click();
  const row = page.getByTestId(TEST_IDS.mappingRow).filter({ hasText: MINI.unmatched });
  await expect(row).toBeVisible();
  await expect(row.getByTestId(TEST_IDS.mappingSuggest)).toHaveCount(0);
  await expect(page.getByTestId(TEST_IDS.mappingSuggestAll)).toHaveCount(0);
  await page.getByTestId(TEST_IDS.importCancel).click();

  await go(page, LINKS.assistant());
  await expect(page.getByTestId(TEST_IDS.assistantSetup)).toBeVisible();
});

test('the key is stored, tested and never shown again', async () => {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.settingsLink).click();
  await expect(page.getByTestId(TEST_IDS.settingsPage)).toBeVisible();
  await expect(page.getByTestId(TEST_IDS.aiKeyStatus)).toContainText('No key');
  await page.getByTestId(TEST_IDS.aiKeyInput).fill(FAKE_KEY);
  await page.getByTestId(TEST_IDS.aiKeySave).click();
  await expect(page.getByTestId(TEST_IDS.aiKeyStatus)).toContainText('stored');
  await expect(page.getByTestId(TEST_IDS.aiKeyInput)).toHaveValue('');

  await page.getByTestId(TEST_IDS.aiKeyTest).click();
  await expect(page.getByTestId(TEST_IDS.settingsPage)).toContainText('The key works');
  const model = page.getByTestId(TEST_IDS.aiModel);
  await expect(model.locator('option[value="claude-sonnet-5-5"]')).toHaveCount(1);
  await expect(model).toHaveValue('claude-opus-5-5');

  // The renderer can ask for the status but never gets the key.
  const status = await page.evaluate(() => window.lca.invoke('ai:status'));
  expect(JSON.stringify(status)).not.toContain(FAKE_KEY);
  expect(status.ready).toBe(true);
  // The key file holds no plain text.
  const keyFile = fs.readFileSync(path.join(ctx.userData, 'ai-keys.json'), 'utf8');
  expect(keyFile).not.toContain(FAKE_KEY);
});

test('Suggest → proposal → Accept → rule saved → re-import matches it', async () => {
  const { page } = ctx;
  fake.setResponder(suggestScript);
  await previewAndReview(page);
  await expect(page.getByTestId(TEST_IDS.mappingCount('unmatched'))).toHaveText('1');
  await page.getByTestId(TEST_IDS.mappingGroup('unmatched')).click();
  const row = page.getByTestId(TEST_IDS.mappingRow).filter({ hasText: MINI.unmatched });
  await row.getByTestId(TEST_IDS.mappingSuggest).click();

  await expect(page.getByTestId(TEST_IDS.mappingCount('unmatched'))).toHaveText('0', {
    timeout: 20_000,
  });
  await expect(page.getByTestId(TEST_IDS.mappingCount('suggested'))).toHaveText('2');
  await expect(page.getByTestId(TEST_IDS.mappingAiUsage)).toBeVisible();
  await page.getByTestId(TEST_IDS.mappingGroup('suggested')).click();
  const suggested = page.getByTestId(TEST_IDS.mappingRow).filter({ hasText: MINI.unmatched });
  await expect(suggested.getByTestId(TEST_IDS.mappingAiBadge)).toBeVisible();
  await expect(suggested).toContainText(MINI.co2);
  await expect(suggested.getByTestId(TEST_IDS.mappingAiRationale)).toContainText('fossil');
  await suggested.getByTestId(TEST_IDS.mappingAccept).click();

  // The model saw only the suggest tools, and its thinking turn came back unchanged.
  const calls = fake.requests.filter((r) => r.path === '/v1/messages' && r.body);
  const firstCall = calls[calls.length - 3]!.body!;
  expect(firstCall.tools?.map((t) => t.name)).toEqual(['search_substances', 'propose_mapping']);
  const second = calls[calls.length - 2]!.body!;
  expect(JSON.stringify(second.messages[1])).toContain('sig-1');

  await page.getByTestId(TEST_IDS.importNext).click();
  await page.getByTestId(TEST_IDS.importConfirm).click();
  await expect(page.getByTestId(TEST_IDS.importDone)).toBeVisible({ timeout: 20_000 });
  await page.getByTestId(TEST_IDS.importOpenHistory).click();
  await expect(page.getByTestId(TEST_IDS.historyDetail)).toContainText('mini-db.zip');

  await previewAndReview(page);
  await expect(page.getByTestId(TEST_IDS.mappingCount('unmatched'))).toHaveText('0');
  await expect(page.getByTestId(TEST_IDS.mappingCount('matched'))).toHaveText('2');
  await page.getByTestId(TEST_IDS.mappingGroup('matched')).click();
  const matched = page.getByTestId(TEST_IDS.mappingRow).filter({ hasText: MINI.unmatched });
  await expect(matched.getByTestId(TEST_IDS.mappingRuleBadge)).toHaveText('rule · ai');
  await page.getByTestId(TEST_IDS.importCancel).click();
});

test('the activity log records the run and the accepted proposal', async () => {
  const { page } = ctx;
  await go(page, LINKS.assistant({ tab: 'activity' }));
  const item = page.getByTestId(TEST_IDS.activityItem).first();
  await expect(item).toContainText('claude-opus-5-5');
  await item.getByRole('button', { name: /show 1 proposal/i }).click();
  await expect(item).toContainText(RATIONALE);
  await expect(item).toContainText(/accepted/i);
});

test('assistant search links its answer to the explorer', async () => {
  const { page } = ctx;
  fake.setResponder(searchScript);
  await go(page, LINKS.assistant({ tab: 'search' }));
  await page.getByTestId(TEST_IDS.assistantQuery).fill('a widget');
  await page.getByTestId(TEST_IDS.assistantAsk).click();
  const link = page.getByTestId(TEST_IDS.assistantProcessLink).first();
  await expect(link).toContainText(DEMO.widget, { timeout: 20_000 });
  await expect(page.getByTestId(TEST_IDS.assistantUsage)).toBeVisible();
  await link.click();
  await expect(page.getByTestId(TEST_IDS.routeTitle)).toBeVisible();
  expect(await page.evaluate(() => window.location.hash)).toMatch(/#\/explorer\/process\/\d+/);
});

test('clearing the key hides the AI controls; imports still work', async () => {
  const { page } = ctx;
  await page.getByTestId(TEST_IDS.settingsLink).click();
  page.once('dialog', (d) => void d.accept());
  await page.getByTestId(TEST_IDS.aiKeyClear).click();
  await expect(page.getByTestId(TEST_IDS.aiKeyStatus)).toContainText('No key');

  await previewAndReview(page);
  await expect(page.getByTestId(TEST_IDS.mappingSuggestAll)).toHaveCount(0);
  await page.getByTestId(TEST_IDS.importNext).click();
  await page.getByTestId(TEST_IDS.importConfirm).click();
  await expect(page.getByTestId(TEST_IDS.importDone)).toBeVisible({ timeout: 20_000 });
});
