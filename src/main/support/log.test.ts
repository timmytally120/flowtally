import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileLog, formatDetail, installConsoleCapture, sanitizeRendererEntry } from './log';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lca-log-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const fixed = () => new Date('2026-10-14T12:34:56.789Z');
const fakeKey = 'sk-' + 'ant' + '-abcdefgh12345678';

describe('FileLog', () => {
  it('writes one line per entry, indenting extra lines', () => {
    const log = new FileLog({ dir: join(dir, 'sub'), now: fixed });
    log.error('boom', new Error('bad'));
    log.info('hello');
    const lines = readFileSync(log.file, 'utf8').split('\n');
    expect(lines[0]).toBe('2026-10-14T12:34:56.789Z ERROR boom Error: bad');
    expect(lines[1]?.startsWith('  ')).toBe(true);
    expect(lines[lines.length - 2]).toBe('2026-10-14T12:34:56.789Z INFO hello');
  });

  it('redacts key-shaped strings and custom secrets', () => {
    const log = new FileLog({ dir, now: fixed, secrets: () => ['hunter2-secret'] });
    log.warn(`key ${fakeKey}`, { pw: 'hunter2-secret' });
    const text = readFileSync(log.file, 'utf8');
    expect(text).not.toContain(fakeKey);
    expect(text).not.toContain('hunter2-secret');
    expect(text).toContain('[redacted]');
  });

  it('rotates to one old file', () => {
    const log = new FileLog({ dir, maxBytes: 200, now: fixed });
    for (let i = 0; i < 20; i++) log.info(`entry number ${i} `.padEnd(60, 'x'));
    expect(readdirSync(dir).sort()).toEqual(['main.log', 'main.old.log']);
    expect(log.oldFile.endsWith('main.old.log')).toBe(true);
    expect(readFileSync(log.file, 'utf8')).toContain('entry number 19');
    expect(readFileSync(log.oldFile, 'utf8').length).toBeLessThanOrEqual(200);
  });

  it('never throws when the file path is a directory', () => {
    mkdirSync(join(dir, 'main.log'));
    const log = new FileLog({ dir });
    expect(() => log.error('x')).not.toThrow();
  });

  it('never throws when the dir cannot be created', () => {
    mkdirSync(join(dir, 'main.log'));
    const log = new FileLog({ dir: join(dir, 'main.log', 'main.log', 'inner') });
    expect(() => log.info('x')).not.toThrow();
  });
});

describe('formatDetail', () => {
  it('handles strings, errors, cycles and long objects', () => {
    expect(formatDetail('a')).toBe('a');
    expect(formatDetail(new Error('m'))).toMatch(/^Error: m\n/);
    const a: Record<string, unknown> = { n: 1 };
    a.self = a;
    expect(formatDetail(a)).toContain('[circular]');
    expect(formatDetail({ s: 'x'.repeat(10000) }).length).toBeLessThan(4100);
  });
});

describe('installConsoleCapture', () => {
  it('forwards, logs and restores', () => {
    const seen: unknown[][] = [];
    const target = {
      error: (...a: unknown[]) => void seen.push(a),
      warn: (...a: unknown[]) => void seen.push(a),
    };
    const origError = target.error;
    const log = new FileLog({ dir, now: fixed });
    const restore = installConsoleCapture(log, target);
    target.error('bad', { a: 1 });
    target.warn('careful');
    expect(seen).toHaveLength(2);
    const text = readFileSync(log.file, 'utf8');
    expect(text).toContain('ERROR bad {"a":1}');
    expect(text).toContain('WARN careful');
    restore();
    expect(target.error).toBe(origError);
    target.error('after');
    expect(readFileSync(log.file, 'utf8')).not.toContain('after');
  });
});

describe('sanitizeRendererEntry', () => {
  it('accepts valid entries and caps lengths', () => {
    const e = sanitizeRendererEntry({
      level: 'error',
      message: 'm\u0000\u0007x\ny',
      stack: 's'.repeat(9000),
      source: 'r'.repeat(300),
    });
    expect(e?.message).toBe('mx\ny');
    expect(e?.stack).toHaveLength(8000);
    expect(e?.source).toHaveLength(200);
    const long = sanitizeRendererEntry({ level: 'warn', message: 'z'.repeat(5000) });
    expect(long?.message).toHaveLength(2000);
  });

  it('rejects anything else', () => {
    const bad = [null, 'x', 5, {}, { level: 'info', message: 'a' }, { level: 'error', message: 3 }];
    for (const v of bad) expect(sanitizeRendererEntry(v)).toBeUndefined();
    expect(sanitizeRendererEntry({ level: 'error', message: 'a', stack: 4 })).toEqual({
      level: 'error',
      message: 'a',
    });
  });
});
