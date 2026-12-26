import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_ANTHROPIC_MODEL } from './providers/anthropic-models';
import { SettingsStore } from './settings-store';

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aisettings-'));
  file = path.join(dir, 'sub', 'settings.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('SettingsStore', () => {
  it('returns defaults, then persists updates', () => {
    const s = new SettingsStore(file);
    expect(s.get()).toEqual({
      enabled: true,
      provider: 'anthropic',
      model: DEFAULT_ANTHROPIC_MODEL,
    });
    expect(s.update({ model: 'claude-haiku-5-5' }).model).toBe('claude-haiku-5-5');
    expect(s.update({ enabled: false })).toEqual({
      enabled: false,
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
    });
    expect(new SettingsStore(file).get().enabled).toBe(false);
  });

  it('validates patches and leaves the file alone on failure', () => {
    const s = new SettingsStore(file);
    s.update({ enabled: true });
    const before = fs.readFileSync(file, 'utf8');
    expect(() => s.update({ provider: 'openai' as never })).toThrow();
    expect(() => s.update({ model: '' })).toThrow();
    expect(() => s.update({ model: 'bad model' })).toThrow();
    expect(() => s.update({ model: 'a'.repeat(101) })).toThrow();
    expect(() => s.update({ enabled: 'yes' as never })).toThrow();
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('falls back to defaults on a corrupt file', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '<<<');
    expect(new SettingsStore(file).get().model).toBe(DEFAULT_ANTHROPIC_MODEL);
    fs.writeFileSync(file, JSON.stringify({ model: 'bad model', enabled: 3 }));
    expect(new SettingsStore(file).get()).toEqual({
      enabled: true,
      provider: 'anthropic',
      model: DEFAULT_ANTHROPIC_MODEL,
    });
  });
});
