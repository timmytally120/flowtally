import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KeyStore, type KeyCrypto } from './key-store';

function xorCrypto(available = true): KeyCrypto {
  const x = (b: Buffer) => Buffer.from(b.map((v) => v ^ 0x5a));
  return {
    isEncryptionAvailable: () => available,
    encryptString: (p) => x(Buffer.from(p, 'utf8')),
    decryptString: (e) => x(e).toString('utf8'),
  };
}

const KEY = 'test-key-1234567890-abcdef';
let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keystore-'));
  file = path.join(dir, 'nested', 'keys.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('KeyStore', () => {
  it('round-trips and never writes the plain key', () => {
    const s = new KeyStore(file, xorCrypto());
    expect(s.has('anthropic')).toBe(false);
    s.set('anthropic', `  ${KEY}\n`);
    expect(fs.readFileSync(file, 'utf8')).not.toContain(KEY);
    expect((JSON.parse(fs.readFileSync(file, 'utf8')) as { version: number }).version).toBe(1);
    const again = new KeyStore(file, xorCrypto());
    expect(again.has('anthropic')).toBe(true);
    expect(again.get('anthropic')).toBe(KEY);
    expect(fs.readdirSync(path.dirname(file))).toEqual(['keys.json']);
  });

  it('clears', () => {
    const s = new KeyStore(file, xorCrypto());
    s.set('anthropic', KEY);
    s.clear('anthropic');
    expect(s.has('anthropic')).toBe(false);
    expect(new KeyStore(file, xorCrypto()).get('anthropic')).toBeUndefined();
  });

  it('treats corrupt or undecryptable files as no key', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{not json');
    expect(new KeyStore(file, xorCrypto()).get('anthropic')).toBeUndefined();
    fs.writeFileSync(file, JSON.stringify({ version: 1, keys: { anthropic: 'AAAA' } }));
    const broken: KeyCrypto = {
      ...xorCrypto(),
      decryptString: () => {
        throw new Error('nope');
      },
    };
    expect(new KeyStore(file, broken).get('anthropic')).toBeUndefined();
    // A good set recovers from a corrupt file.
    fs.writeFileSync(file, 'garbage');
    const s = new KeyStore(file, xorCrypto());
    s.set('anthropic', KEY);
    expect(s.get('anthropic')).toBe(KEY);
  });

  it('refuses to store when encryption is unavailable', () => {
    const s = new KeyStore(file, xorCrypto(false));
    expect(s.encryptionAvailable()).toBe(false);
    expect(() => s.set('anthropic', KEY)).toThrow("can't encrypt");
    expect(fs.existsSync(file)).toBe(false);
  });

  it('keeps the key in memory only with the fallback', () => {
    const s = new KeyStore(file, xorCrypto(false), { memoryOnlyFallback: true });
    s.set('anthropic', KEY);
    expect(s.get('anthropic')).toBe(KEY);
    expect(fs.existsSync(file)).toBe(false);
    expect(new KeyStore(file, xorCrypto(false)).has('anthropic')).toBe(false);
  });

  it('validates keys', () => {
    const s = new KeyStore(file, xorCrypto());
    for (const bad of [
      '',
      '   ',
      'short',
      'has space inside-key',
      'tab\tinside-key-1',
      'x'.repeat(401),
      'café-key-123456',
      'ctrl\u0001-key-123456',
    ]) {
      expect(() => s.set('anthropic', bad), JSON.stringify(bad)).toThrow(
        "That doesn't look like an API key.",
      );
    }
    expect(fs.existsSync(file)).toBe(false);
  });
});
