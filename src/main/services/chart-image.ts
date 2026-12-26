/**
 * Chart pictures from the renderer (Electron-free): the checks before one goes to the
 * clipboard or a file, the suggested file name, and the write itself.
 */
import fs from 'node:fs';
import path from 'node:path';

const MAX_PNG_BYTES = 128 * 1024 * 1024;
const MAX_SVG_CHARS = 32 * 1024 * 1024;
const MAX_NAME = 120;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function fail(what: string): never {
  throw new Error(`Invalid request: ${what}`);
}

export function checkPng(v: unknown): Buffer {
  if (!(v instanceof Uint8Array) || v.length > MAX_PNG_BYTES) fail('chart picture');
  if (!PNG_SIGNATURE.every((b, i) => v[i] === b)) fail('chart picture');
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
}

export function checkSvg(v: unknown): string {
  if (typeof v !== 'string' || v.length > MAX_SVG_CHARS || !v.startsWith('<svg ')) {
    fail('chart drawing');
  }
  return v;
}

/** The name the Save dialog suggests: safe on Windows and macOS, PNG first. */
export function chartFileName(v: unknown): string {
  const safe = (typeof v === 'string' ? v : '')
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, '_')
    .slice(0, MAX_NAME)
    .replace(/\p{Cs}/gu, '')
    .trim();
  return `${safe || 'Chart'}.png`;
}

/** Writes the picture as its file name says; the Save dialog has asked about replacing a file. */
export function writeChart(filePath: string, chart: { png: Buffer; svg: string }): void {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') fs.writeFileSync(filePath, chart.png);
  else if (ext === '.svg') fs.writeFileSync(filePath, chart.svg, 'utf8');
  else throw new Error('Choose a file name that ends in .png or .svg');
}
