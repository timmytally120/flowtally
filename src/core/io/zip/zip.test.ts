import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildZip, openZip, readZipEntries } from './index';

const dir = mkdtempSync(join(tmpdir(), 'lca-zip-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function writeZip(name: string, buf: Buffer): string {
  const p = join(dir, name);
  writeFileSync(p, buf);
  return p;
}

describe('zip reader and writer', () => {
  it('round-trips deflated and stored entries with random access', async () => {
    const big = 'x'.repeat(100_000);
    for (const stored of [false, true]) {
      const p = writeZip(
        `a-${stored}.zip`,
        buildZip(
          [
            { name: 'openlca.json', data: '{"schemaVersion":5}' },
            { name: 'processes/', data: '' },
            { name: 'processes/P1.json', data: '﻿{"name":"Ünïcode"}' },
            { name: 'big.txt', data: big },
          ],
          { stored },
        ),
      );
      const zip = await openZip(p, { verifyCrc: true });
      try {
        expect(zip.entry('OPENLCA.JSON')?.name).toBe('openlca.json');
        expect(zip.list('processes/').map((e) => e.name)).toEqual(['processes/P1.json']);
        expect(await zip.json('openlca.json')).toEqual({ schemaVersion: 5 });
        expect(await zip.json('processes/p1.json')).toEqual({ name: 'Ünïcode' });
        expect(await zip.text('big.txt')).toBe(big);
        expect(zip.entry('big.txt')?.uncompressedSize).toBe(100_000);
        await expect(zip.read('missing')).rejects.toThrow(/No entry/);
      } finally {
        await zip.close();
      }
    }
  });

  it('writes the same bytes for the same input', () => {
    const items = [{ name: 'a.txt', data: 'hello' }];
    expect(buildZip(items).equals(buildZip(items))).toBe(true);
  });

  it('detects a CRC mismatch when asked to', async () => {
    const buf = buildZip([{ name: 'a.txt', data: 'hello world' }], { stored: true });
    const at = buf.indexOf('hello world');
    buf.write('HELLO', at);
    const p = writeZip('crc.zip', buf);
    const lax = await openZip(p);
    expect(await lax.text('a.txt')).toBe('HELLO world');
    await lax.close();
    const strict = await openZip(p, { verifyCrc: true });
    await expect(strict.read('a.txt')).rejects.toThrow(/CRC/);
    await strict.close();
  });

  it('rejects non-zip input', async () => {
    const p = join(dir, 'not.zip');
    writeFileSync(p, 'just text, long enough to have no end record at all.....');
    await expect(readZipEntries(p)).rejects.toThrow(/Not a zip/);
  });
});
