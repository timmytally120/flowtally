import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chartFileName, checkPng, checkSvg, writeChart } from './chart-image';

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';

describe('checks on a chart picture from the renderer', () => {
  it('accepts a PNG and an SVG', () => {
    expect([...checkPng(png)]).toEqual([...png]);
    expect(checkSvg(svg)).toBe(svg);
  });

  it('keeps only the bytes of a view into a larger buffer', () => {
    const larger = new Uint8Array([9, 9, ...png, 9]);
    expect([...checkPng(larger.subarray(2, 2 + png.length))]).toEqual([...png]);
  });

  it('refuses anything else', () => {
    for (const v of [undefined, 'x', [...png], new Uint8Array(0), Uint8Array.from([1, 2, 3])]) {
      expect(() => checkPng(v)).toThrow('Invalid request');
    }
    for (const v of [undefined, png, '', '<html>', `<!-- x -->${svg}`]) {
      expect(() => checkSvg(v)).toThrow('Invalid request');
    }
  });

  it('refuses a picture that is too large', () => {
    const big = new Uint8Array(128 * 1024 * 1024 + 1);
    big.set(png);
    expect(() => checkPng(big)).toThrow('Invalid request');
    expect(() => checkSvg(`<svg ${' '.repeat(32 * 1024 * 1024)}`)).toThrow('Invalid request');
  });
});

describe('chartFileName', () => {
  it('replaces what a file name cannot hold', () => {
    expect(chartFileName('A/B: "1 kg" <x>\u0007 Damage')).toBe('A_B_ _1 kg_ _x__ Damage.png');
  });

  it('is never empty or overlong', () => {
    expect(chartFileName('')).toBe('Chart.png');
    expect(chartFileName(undefined)).toBe('Chart.png');
    expect(chartFileName('x'.repeat(500))).toHaveLength(124);
  });
});

describe('writeChart', () => {
  let dir = '';
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-chart-'));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  const chart = { png: Buffer.from(png), svg };

  it('writes the kind the file name says', () => {
    writeChart(path.join(dir, 'a.PNG'), chart);
    expect([...fs.readFileSync(path.join(dir, 'a.PNG'))]).toEqual([...png]);
    writeChart(path.join(dir, 'a.svg'), chart);
    expect(fs.readFileSync(path.join(dir, 'a.svg'), 'utf8')).toBe(svg);
  });

  it('refuses another ending and writes nothing', () => {
    expect(() => writeChart(path.join(dir, 'a.jpg'), chart)).toThrow('.png or .svg');
    expect(() => writeChart(path.join(dir, 'a'), chart)).toThrow('.png or .svg');
    expect(fs.readdirSync(dir).sort()).toEqual(['a.PNG', 'a.svg']);
  });
});
