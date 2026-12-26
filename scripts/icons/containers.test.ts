import { describe, expect, it } from 'vitest';
import { buildIcns, buildIco, ICNS_ENTRIES, ICO_SIZES } from './containers';

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024];

function fakePng(size: number): Buffer {
  const ihdr = Buffer.alloc(8);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  return Buffer.concat([SIG, ihdr, Buffer.alloc(size % 7)]);
}
const images = SIZES.map((size) => ({ size, png: fakePng(size) }));

describe('buildIco', () => {
  const ico = buildIco(images);
  it('has a valid directory', () => {
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(ICO_SIZES.length);
  });
  it('points every entry at its PNG payload', () => {
    ICO_SIZES.forEach((size, i) => {
      const p = 6 + 16 * i;
      expect(ico.readUInt8(p)).toBe(size === 256 ? 0 : size);
      expect(ico.readUInt8(p + 1)).toBe(size === 256 ? 0 : size);
      const len = ico.readUInt32LE(p + 8);
      const off = ico.readUInt32LE(p + 12);
      expect(len).toBe(fakePng(size).length);
      expect(ico.subarray(off, off + 8).equals(SIG)).toBe(true);
      expect(ico.subarray(off, off + len).equals(fakePng(size))).toBe(true);
    });
  });
  it('rejects a missing size', () => {
    expect(() => buildIco(images.filter((i) => i.size !== 48))).toThrow(/48/);
  });
});

describe('buildIcns', () => {
  const icns = buildIcns(images);
  it('has the icns header and total length', () => {
    expect(icns.toString('ascii', 0, 4)).toBe('icns');
    expect(icns.readUInt32BE(4)).toBe(icns.length);
  });
  it('walks all entries with PNG payloads', () => {
    let pos = 8;
    const seen: [string, number][] = [];
    while (pos < icns.length) {
      const type = icns.toString('ascii', pos, pos + 4);
      const len = icns.readUInt32BE(pos + 4);
      expect(icns.subarray(pos + 8, pos + 16).equals(SIG)).toBe(true);
      seen.push([type, icns.readUInt32BE(pos + 16)]);
      pos += len;
    }
    expect(pos).toBe(icns.length);
    expect(seen).toEqual(ICNS_ENTRIES.map((e) => [e.type, e.size]));
  });
});
