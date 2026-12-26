import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openZip } from '../../core/io/zip/read';
import { buildReport, collectReport, reportFileName, REPORT_README, withoutHome } from './report';

let root: string;
let logs: string;
let crash: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lca-report-'));
  logs = join(root, 'logs');
  crash = join(root, 'crash');
  mkdirSync(logs);
  mkdirSync(crash);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const fakeKey = 'sk-' + 'ant' + '-abcdefgh12345678';

describe('report', () => {
  it('includes only allow-listed logs and redacts them', async () => {
    writeFileSync(join(logs, 'main.log'), `line ${fakeKey} and my-custom-secret\n`);
    writeFileSync(join(logs, 'main.old.log'), 'old\n');
    writeFileSync(join(logs, 'notes.txt'), 'n\n');
    const private_ = [
      'flowtally.db',
      'flowtally.db-wal',
      'ai-keys.json',
      'ai-settings.json',
      'data.xlsx',
      'a.csv',
    ];
    for (const n of private_) writeFileSync(join(logs, n), 'secret');
    mkdirSync(join(logs, 'nested'));
    writeFileSync(join(logs, 'nested', 'x.log'), 'x');

    const r = buildReport({
      logsDir: logs,
      crashDumpsDir: crash,
      system: { appVersion: '1.0.0' },
      secrets: ['my-custom-secret'],
    });
    expect(r.files.slice(0, 2)).toEqual(['README.txt', 'system.json']);
    expect(new Set(r.files)).toEqual(
      new Set([
        'README.txt',
        'system.json',
        'logs/main.log',
        'logs/main.old.log',
        'logs/notes.txt',
      ]),
    );
    expect(r.skipped).toEqual(expect.arrayContaining([...private_, 'nested']));

    const zipPath = join(root, 'out.zip');
    writeFileSync(zipPath, r.zip);
    const zip = await openZip(zipPath);
    const log = await zip.text('logs/main.log');
    expect(log).not.toContain(fakeKey);
    expect(log).not.toContain('my-custom-secret');
    expect(await zip.text('README.txt')).toBe(REPORT_README);
    expect(await zip.json('system.json')).toEqual({ appVersion: '1.0.0' });
    await zip.close();
  });

  it('keeps the newest dumps within the cap', () => {
    mkdirSync(join(crash, 'sub'));
    const a = join(crash, 'old.dmp');
    const b = join(crash, 'sub', 'new.dmp');
    writeFileSync(a, Buffer.alloc(600));
    writeFileSync(b, Buffer.alloc(600));
    writeFileSync(join(crash, 'meta.json'), '{}');
    utimesSync(a, new Date(2020, 0, 1), new Date(2020, 0, 1));
    utimesSync(b, new Date(2026, 0, 1), new Date(2026, 0, 1));
    const c = collectReport({
      logsDir: logs,
      crashDumpsDir: crash,
      system: {},
      maxDumpBytes: 1000,
      includeCrashDumps: true,
    });
    expect(c.files).toContain('crash/new.dmp');
    expect(c.files).not.toContain('crash/old.dmp');
    expect(c.skipped).toEqual(expect.arrayContaining(['old.dmp', 'meta.json']));
    expect(c.files.some((f) => f.endsWith('.json') && f !== 'system.json')).toBe(false);
  });

  it('de-duplicates dump names and tolerates missing folders', () => {
    mkdirSync(join(crash, 'a'));
    writeFileSync(join(crash, 'a', 'x.dmp'), 'a');
    writeFileSync(join(crash, 'x.dmp'), 'b');
    const c = collectReport({
      logsDir: logs,
      crashDumpsDir: crash,
      system: {},
      includeCrashDumps: true,
    });
    expect(c.files.filter((f) => f.startsWith('crash/'))).toHaveLength(2);
    const none = collectReport({
      logsDir: join(root, 'no'),
      crashDumpsDir: join(root, 'no2'),
      system: {},
    });
    expect(none.files).toEqual(['README.txt', 'system.json']);
  });

  it('leaves crash dumps out unless asked', () => {
    writeFileSync(join(crash, 'a.dmp'), 'dump');
    const c = collectReport({ logsDir: logs, crashDumpsDir: crash, system: {} });
    expect(c.files.some((f) => f.startsWith('crash/'))).toBe(false);
  });

  it('shows the home folder as ~ only for whole folder names', () => {
    const home = join(root, 'al');
    const file = join(home, 'AppData', 'x.db');
    expect(withoutHome(file, home)).toBe(`~${file.slice(home.length)}`);
    expect(withoutHome(home, home)).toBe('~');
    expect(withoutHome(join(root, 'alice', 'x.db'), home)).toBe(join(root, 'alice', 'x.db'));
  });

  it('names the file in local time', () => {
    expect(reportFileName(new Date(2026, 9, 4, 7, 8, 9))).toBe(
      'flowtally-report-20261004-070809.zip',
    );
  });
});
