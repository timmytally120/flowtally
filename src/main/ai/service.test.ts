import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AiProgress, AiStatus, DataChanged } from '../../shared/dto';
import { buildDemoDatabase, DEMO } from '../../../test/helpers/demo-db';
import {
  FAKE_KEY,
  lastToolResults,
  startFakeAnthropic,
  text,
  toolUse,
  type FakeAnthropic,
} from '../../../test/helpers/fake-anthropic';
import { MINI, writeMiniPackage } from '../../../test/helpers/mini-package';
import { ImportService } from '../import/service';
import { DatabaseService } from '../services/database';
import { importIntoDatabase } from '../services/import-service';
import { findMethodId } from '../services/model-loader';
import { getProposal, loadRules } from '../services/repositories';
import { WriteGate } from '../services/write-gate';
import { KeyStore, type KeyCrypto } from './key-store';
import { AiService } from './service';
import { SettingsStore } from './settings-store';

/** Reversible stand-in for safeStorage. */
const crypto: KeyCrypto = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a)),
  decryptString: (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8'),
};

const tsx = pathToFileURL(createRequire(__filename).resolve('tsx')).href;

let dir: string;
let pkg: string;
let fake: FakeAnthropic;
beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-ai-service-'));
  pkg = writeMiniPackage(path.join(dir, 'mini-db.zip'));
  fake = await startFakeAnthropic();
});
afterAll(async () => {
  await fake.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

interface Ctx {
  ai: AiService;
  svc: DatabaseService;
  imports: ImportService;
  gate: WriteGate;
  statuses: AiStatus[];
  progress: AiProgress[];
  changes: DataChanged[];
}

let n = 0;
let ctx: Ctx;
beforeEach(async () => {
  const sub = path.join(dir, `case-${++n}`);
  fs.mkdirSync(sub);
  const dbPath = path.join(sub, 'db.db');
  buildDemoDatabase(dbPath);
  const svc = DatabaseService.open(dbPath);
  // The mini package's odd flow is a gap of the demo method.
  await importIntoDatabase(svc.db, pkg);
  const gate = new WriteGate();
  const imports = new ImportService({
    workerPath: path.resolve(__dirname, '../import-worker.ts'),
    execArgv: ['--import', tsx],
    dbPath: () => dbPath,
    gate,
    onProgress: () => undefined,
    onDone: () => undefined,
  });
  const statuses: AiStatus[] = [];
  const progress: AiProgress[] = [];
  const changes: DataChanged[] = [];
  const ai = new AiService({
    keys: new KeyStore(path.join(sub, 'ai-keys.json'), crypto),
    settings: new SettingsStore(path.join(sub, 'ai-settings.json')),
    db: () => svc.db,
    imports,
    gate,
    onStatus: (s) => statuses.push(s),
    onProgress: (p) => progress.push(p),
    onDataChanged: (d) => changes.push(d),
    baseURL: fake.url,
  });
  ctx = { ai, svc, imports, gate, statuses, progress, changes };
});
afterEach(() => {
  ctx.ai.dispose();
  ctx.imports.shutdown();
  ctx.svc.close();
});

describe('AiService', () => {
  it('is not ready without a key, and never reports the key', async () => {
    const { ai } = ctx;
    expect(ai.status()).toMatchObject({ ready: false, keyStored: false, model: 'claude-opus-5-5' });
    await expect(ai.ask({ feature: 'search', text: 'steel' })).rejects.toThrow(/Settings/);
    const s = ai.setKey('anthropic', FAKE_KEY);
    expect(s.ready).toBe(true);
    expect(ctx.statuses.at(-1)).toEqual(s);
    expect(JSON.stringify(s)).not.toContain(FAKE_KEY);
    expect(ai.updateSettings({ enabled: false }).ready).toBe(false);
  });

  it('tests the key and lists live models; a refused key says so without echoing it', async () => {
    const { ai } = ctx;
    ai.setKey('anthropic', FAKE_KEY);
    const ok = await ai.testKey('anthropic');
    expect(ok.ok).toBe(true);
    expect(ok.models?.[0]).toMatchObject({ id: 'claude-opus-5-5', inputPrice: 4 });
    ai.setKey('anthropic', 'wrong-key-0123456789');
    const bad = await ai.testKey('anthropic');
    expect(bad.ok).toBe(false);
    expect(bad.message).not.toContain('wrong-key-0123456789');
  });

  it('answers a search with links only to processes the tools returned, and logs the run', async () => {
    const { ai, svc } = ctx;
    ai.setKey('anthropic', FAKE_KEY);
    fake.setResponder((body) => {
      const r = lastToolResults(body)[0];
      if (!r) return { content: [toolUse('t1', 'search_processes', { query: 'widget' })] };
      const hits = JSON.parse(String(r.content)) as { id: number }[];
      return { content: [text(`Use [[process:${hits[0]!.id}]], not [[process:999999]].`)] };
    });
    const answer = await ai.ask({ feature: 'search', text: 'widget' });
    expect(answer.status).toBe('ok');
    expect(answer.processes.map((p) => p.name)).toEqual([DEMO.widget]);
    expect(answer.segments.some((s) => s.type === 'text' && s.text.includes('unlisted'))).toBe(
      true,
    );
    expect(answer.costUsd).toBeGreaterThan(0);
    expect(ctx.progress.length).toBeGreaterThan(0);
    const activity = ai.activity({});
    expect(activity.items[0]).toMatchObject({ feature: 'search', status: 'ok', prompt: 'widget' });
    expect(ai.usage().runs).toBe(1);
    // Nothing but the audit log was written.
    expect(loadRules(svc.db, { originPrefix: 'ai' })).toHaveLength(0);
  });

  it('maps a method gap; nothing is saved until the user accepts, then a rule with origin ai', async () => {
    const { ai, svc } = ctx;
    ai.setKey('anthropic', FAKE_KEY);
    fake.setResponder((body) => {
      const r = lastToolResults(body)[0];
      if (!r) return { content: [toolUse('c', 'get_method_coverage', {})] };
      if (r.tool_use_id === 'c') {
        const cov = JSON.parse(String(r.content)) as { uncovered: { key: string; name: string }[] };
        const gap = cov.uncovered.find((u) => u.name === MINI.unmatched)!;
        return {
          content: [
            toolUse('p', 'propose_mapping', {
              proposals: [
                {
                  source_key: gap.key,
                  target: {
                    list: null,
                    name: 'Carbon dioxide',
                    context: 'Air/(unspecified)',
                    unit: 'kg',
                    uuid: null,
                  },
                  factor: null,
                  condition: '=',
                  confidence: 0.9,
                  rationale: 'Same substance.',
                },
              ],
            }),
          ],
        };
      }
      return { content: [text('One gap mapped.')] };
    });
    const mid = findMethodId(svc.db, DEMO.method)!;
    const answer = await ai.ask({ feature: 'map-gaps', methodId: mid });
    expect(answer.status).toBe('ok');
    expect(answer.proposals).toHaveLength(1);
    const p = answer.proposals[0]!;
    expect(p.source.name).toBe(MINI.unmatched);
    expect(loadRules(svc.db, { originPrefix: 'ai' })).toHaveLength(0);

    const decided = ai.decide({ proposalId: p.id, action: 'accept' });
    expect(decided.decision).toBe('accepted');
    const rules = loadRules(svc.db, { originPrefix: 'ai' });
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({
      status: 'accepted',
      verifier: 'user',
      mapper: 'flowtally assistant',
      model: 'claude-opus-5-5',
      rationale: 'Same substance.',
    });
    expect(getProposal(svc.db, p.id)).toMatchObject({ decision: 'accepted', ruleId: rules[0]!.id });
    expect(ctx.changes).toEqual([{ reason: 'rules' }]);
    expect(() => ai.decide({ proposalId: p.id, action: 'reject' })).toThrow(/already decided/);
  }, 60_000);

  it('refuses a decision while an import holds the database', async () => {
    const { ai, svc, gate } = ctx;
    ai.setKey('anthropic', FAKE_KEY);
    fake.setResponder((body) => {
      const r = lastToolResults(body)[0];
      if (!r) return { content: [toolUse('c', 'get_method_coverage', {})] };
      if (r.tool_use_id !== 'c') return { content: [text('Done.')] };
      const cov = JSON.parse(String(r.content)) as { uncovered: { key: string; name: string }[] };
      const gap = cov.uncovered.find((u) => u.name === MINI.unmatched)!;
      return {
        content: [
          toolUse('p', 'propose_mapping', {
            proposals: [
              {
                source_key: gap.key,
                target: {
                  list: null,
                  name: 'Carbon dioxide',
                  context: 'Air/(unspecified)',
                  unit: 'kg',
                  uuid: null,
                },
                factor: null,
                condition: '=',
                confidence: 0.9,
                rationale: 'Same substance.',
              },
            ],
          }),
        ],
      };
    });
    const answer = await ai.ask({
      feature: 'map-gaps',
      methodId: findMethodId(svc.db, DEMO.method)!,
    });
    gate.close('An import is being saved.');
    expect(() => ai.decide({ proposalId: answer.proposals[0]!.id, action: 'accept' })).toThrow(
      /import is being saved/,
    );
    gate.open();
  }, 60_000);

  it('cancels a run; one run per feature', async () => {
    const { ai } = ctx;
    ai.setKey('anthropic', FAKE_KEY);
    fake.setResponder(() => ({ content: [toolUse('t', 'search_processes', { query: 'x' })] }));
    const first = ai.ask({ feature: 'search', text: 'x' });
    await expect(ai.ask({ feature: 'search', text: 'y' })).rejects.toThrow(/already working/);
    ai.cancel('search');
    const out = await first;
    expect(out.status).toBe('cancelled');
  });
});
