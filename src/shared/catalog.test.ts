import { describe, expect, it } from 'vitest';
import catalogJson from '../../resources/catalog/catalog.json';
import { parseCatalog } from './catalog';
import { EVENTS, isChannel, isEvent } from './ipc';

describe('shipped catalog', () => {
  const catalog = parseCatalog(catalogJson);

  it('has unique ids and https URLs', () => {
    const ids = catalog.entries.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const e of catalog.entries) {
      for (const u of [e.landingUrl, e.licence.url, ...e.files.map((f) => f.url ?? e.landingUrl)]) {
        expect(u.startsWith('https://')).toBe(true);
      }
    }
  });

  it('gives every direct entry file URLs, and all entries a licence to accept', () => {
    for (const e of catalog.entries) {
      expect(e.licence.requiresAcceptance).toBe(true);
      if (e.access === 'direct') {
        expect(e.files.length).toBeGreaterThan(0);
        expect(e.files.every((f) => f.url)).toBe(true);
      }
    }
  });

  it('contains the planned entries', () => {
    const ids = catalog.entries.map((e) => e.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'uslci',
        'useeio',
        'agribalyse-3',
        'elcd-3.2',
        'ef-3.1',
        'openlca-lcia-methods',
        'exiobase-3',
        'fedefl-flowlist',
        'fedefl-mappings',
      ]),
    );
  });
});

describe('parseCatalog', () => {
  const good = {
    checkedOn: '2026-10-13',
    entries: [
      {
        id: 'x',
        name: 'X',
        publisher: 'P',
        version: '1',
        format: 'other',
        access: 'direct',
        landingUrl: 'https://example.org/',
        files: [{ name: 'a.csv', url: 'https://example.org/a.csv', size: 3 }],
        licence: {
          name: 'L',
          url: 'https://example.org/l',
          summary: 's',
          requiresAcceptance: true,
        },
      },
    ],
  };
  const clone = (): typeof good => JSON.parse(JSON.stringify(good)) as typeof good;

  it('accepts a valid catalog', () => {
    expect(parseCatalog(good).entries[0]!.id).toBe('x');
  });

  it('names the offending field', () => {
    const dup = clone();
    dup.entries.push(clone().entries[0]!);
    expect(() => parseCatalog(dup)).toThrow(/duplicate id "x"/);

    const http = clone();
    http.entries[0]!.landingUrl = 'http://example.org/';
    expect(() => parseCatalog(http)).toThrow(/entries\[0\]\.landingUrl.*https/);

    const noUrl = clone();
    noUrl.entries[0]!.files = [{ name: 'a.csv' } as never];
    expect(() => parseCatalog(noUrl)).toThrow(/"direct" entry needs/);

    const badAccess = clone();
    (badAccess.entries[0] as { access: string }).access = 'ftp';
    expect(() => parseCatalog(badAccess)).toThrow(/access.*"ftp"/);

    const traversal = clone();
    traversal.entries[0]!.files = [{ name: '../a.csv', url: 'https://example.org/a', size: 1 }];
    expect(() => parseCatalog(traversal)).toThrow(/path separators/);

    expect(() => parseCatalog(null)).toThrow(/expected an object/);
  });

  it('accepts loopback http file URLs only for test catalogs', () => {
    const local = clone();
    local.entries[0]!.files = [{ name: 'a.zip', url: 'http://127.0.0.1:4567/file', size: 1 }];
    expect(() => parseCatalog(local)).toThrow(/expected an https URL/);
    expect(parseCatalog(local, { allowLoopbackHttp: true }).entries[0]!.files[0]!.url).toBe(
      'http://127.0.0.1:4567/file',
    );
    const remote = clone();
    remote.entries[0]!.files = [{ name: 'a.zip', url: 'http://example.org/a.zip', size: 1 }];
    expect(() => parseCatalog(remote, { allowLoopbackHttp: true })).toThrow(/https/);
    const landing = clone();
    landing.entries[0]!.landingUrl = 'http://127.0.0.1/';
    expect(() => parseCatalog(landing, { allowLoopbackHttp: true })).toThrow(/landingUrl/);
  });
});

describe('IPC event names', () => {
  it('accepts declared events only, and keeps events and channels apart', () => {
    expect(EVENTS).toContain('downloads:progress');
    expect(isEvent('downloads:progress')).toBe(true);
    expect(isEvent('app:getInfo')).toBe(false);
    expect(isEvent('toString')).toBe(false);
    expect(isEvent(42)).toBe(false);
    expect(isChannel('downloads:progress')).toBe(false);
    expect(isChannel('downloads:start')).toBe(true);
  });
});
