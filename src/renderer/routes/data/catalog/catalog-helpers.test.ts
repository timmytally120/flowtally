import { describe, expect, it } from 'vitest';
import type { CatalogEntry, CatalogItem } from '../../../../shared/catalog';
import {
  accessLabel,
  actionsFor,
  aggregateProgress,
  applyProgress,
  formatBytes,
  formatLabel,
  isTerminal,
  needsLicenceDialog,
  sizeLabel,
  statusLabel,
} from './catalog-helpers';

const entry = (over: Partial<CatalogEntry> = {}): CatalogEntry => ({
  id: 'x',
  name: 'X',
  publisher: 'P',
  version: '1',
  format: 'olca-jsonld',
  access: 'direct',
  landingUrl: 'https://example.org',
  files: [
    { name: 'a.zip', url: 'https://example.org/a', size: 1000 },
    { name: 'b.zip', url: 'https://example.org/b', size: 3000 },
  ],
  licence: { name: 'L', url: 'https://example.org/l', summary: 's', requiresAcceptance: true },
  ...over,
});
const item = (over: Partial<CatalogItem> = {}): CatalogItem => ({
  entry: entry(),
  status: 'none',
  files: [],
  ...over,
});

describe('labels', () => {
  it('maps statuses, formats and access', () => {
    expect(statusLabel('none')).toBe('Not downloaded');
    expect(statusLabel('complete')).toBe('Downloaded');
    expect(formatLabel('ecospold2')).toBe('EcoSpold 2');
    expect(accessLabel('login')).toBe('Needs an account at the publisher');
  });
  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(sizeLabel(item())).toBe('3.9 KB');
    expect(sizeLabel(item({ entry: entry({ files: [{ name: 'a' }] }) }))).toBe('size unknown');
  });
});

describe('aggregateProgress', () => {
  it('sums files and computes percent', () => {
    const p = aggregateProgress(
      item({
        files: [
          { file: 'a.zip', status: 'complete', bytes: 1000, totalBytes: 1000 },
          { file: 'b.zip', status: 'downloading', bytes: 1000 },
        ],
      }),
    );
    expect(p).toEqual({ bytes: 2000, total: 4000, percent: 50 });
  });
  it('has no total when a size is unknown', () => {
    const p = aggregateProgress(item({ entry: entry({ files: [{ name: 'a' }] }) }));
    expect(p.total).toBeUndefined();
  });
});

describe('actionsFor', () => {
  it('offers download, retry, resume and cancel', () => {
    expect(actionsFor(item())).toEqual(['download']);
    expect(actionsFor(item({ status: 'failed' }))).toEqual(['retry']);
    expect(actionsFor(item({ status: 'paused' }))).toEqual(['resume']);
    expect(actionsFor(item({ status: 'cancelled' }))).toEqual(['resume']);
    expect(actionsFor(item({ status: 'downloading' }))).toEqual(['cancel']);
  });
  it('depends on format when complete', () => {
    const files = [{ file: 'a.zip', status: 'complete' as const, bytes: 1, path: 'C:/a.zip' }];
    expect(actionsFor(item({ status: 'complete', files }))).toEqual(['import', 'reveal']);
    const rules = item({ status: 'complete', files, entry: entry({ format: 'fedefl-csv' }) });
    expect(actionsFor(rules)).toEqual(['loadRules', 'reveal']);
    const other = item({ status: 'complete', files, entry: entry({ format: 'other' }) });
    expect(actionsFor(other)).toEqual(['noImporter', 'reveal']);
  });
  it('non-direct entries open the page or import a file', () => {
    expect(actionsFor(item({ entry: entry({ access: 'manual' }) }))).toEqual([
      'openPage',
      'importFile',
    ]);
  });
  it('asks for the licence until accepted once', () => {
    expect(needsLicenceDialog(item())).toBe(true);
    expect(needsLicenceDialog(item({ licenceAcceptedAt: '2026-01-01' }))).toBe(false);
  });
});

describe('applyProgress', () => {
  it('updates the matching file and item status', () => {
    const items = [item(), item({ entry: entry({ id: 'y' }) })];
    const out = applyProgress(items, {
      id: 'x',
      file: 'a.zip',
      bytes: 10,
      total: 1000,
      status: 'downloading',
    });
    expect(out[0]?.status).toBe('downloading');
    expect(out[0]?.files[0]).toMatchObject({ file: 'a.zip', bytes: 10, totalBytes: 1000 });
    expect(out[1]).toBe(items[1]);
    const out2 = applyProgress(out, { id: 'x', file: 'a.zip', bytes: 1000, status: 'complete' });
    expect(out2[0]?.files).toHaveLength(1);
    expect(out2[0]?.status).toBe('complete');
  });
  it('stays downloading while another file downloads', () => {
    const base = item({
      status: 'downloading',
      files: [{ file: 'b.zip', status: 'downloading', bytes: 5 }],
    });
    const out = applyProgress([base], { id: 'x', file: 'a.zip', bytes: 1, status: 'complete' });
    expect(out[0]?.status).toBe('downloading');
  });
  it('knows terminal states', () => {
    expect(isTerminal('failed')).toBe(true);
    expect(isTerminal('downloading')).toBe(false);
  });
});
