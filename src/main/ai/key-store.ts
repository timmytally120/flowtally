import fs from 'node:fs';
import path from 'node:path';
import type { AiProviderId } from '../../core/ai/types';

/** The shape of Electron's `safeStorage` (injected, so this file stays Electron-free). */
export interface KeyCrypto {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

interface KeyFile {
  version: 1;
  keys: Partial<Record<AiProviderId, string>>;
}

/** Write a file so a crash never leaves it half written. */
export function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * API keys, encrypted with the OS keystore and kept in one file. `get` is for the main process
 * only; keys never reach the renderer.
 */
export class KeyStore {
  private readonly memory = new Map<AiProviderId, string>();

  constructor(
    private readonly file: string,
    private readonly crypto: KeyCrypto,
    private readonly opts: { memoryOnlyFallback?: boolean } = {},
  ) {}

  encryptionAvailable(): boolean {
    try {
      return this.crypto.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  /** A key can be kept: encrypted, or in memory in a test run without a keychain. */
  canStore(): boolean {
    return this.encryptionAvailable() || this.opts.memoryOnlyFallback === true;
  }

  has(provider: AiProviderId): boolean {
    return this.get(provider) !== undefined;
  }

  get(provider: AiProviderId): string | undefined {
    const mem = this.memory.get(provider);
    if (mem !== undefined) return mem;
    const stored = this.read().keys[provider];
    if (typeof stored !== 'string' || stored === '') return undefined;
    try {
      if (!this.encryptionAvailable()) return undefined;
      const plain = this.crypto.decryptString(Buffer.from(stored, 'base64'));
      return plain === '' ? undefined : plain;
    } catch {
      return undefined;
    }
  }

  set(provider: AiProviderId, key: string): void {
    const k = key.trim();
    if (k.length < 10 || k.length > 400 || /\s/.test(k) || /[^\x21-\x7e]/.test(k)) {
      throw new Error("That doesn't look like an API key.");
    }
    if (!this.encryptionAvailable()) {
      if (!this.opts.memoryOnlyFallback) {
        throw new Error("This system can't encrypt the key, so it isn't stored.");
      }
      this.memory.set(provider, k);
      return;
    }
    const file = this.read();
    file.keys[provider] = this.crypto.encryptString(k).toString('base64');
    writeJsonAtomic(this.file, file);
    this.memory.delete(provider);
  }

  clear(provider: AiProviderId): void {
    this.memory.delete(provider);
    const file = this.read();
    if (file.keys[provider] === undefined) return;
    delete file.keys[provider];
    writeJsonAtomic(this.file, file);
  }

  private read(): KeyFile {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as unknown;
      if (raw && typeof raw === 'object') {
        const keys = (raw as { keys?: unknown }).keys;
        if (keys && typeof keys === 'object' && !Array.isArray(keys)) {
          return { version: 1, keys: { ...(keys as KeyFile['keys']) } };
        }
      }
    } catch {
      // Missing or corrupt: no keys.
    }
    return { version: 1, keys: {} };
  }
}
