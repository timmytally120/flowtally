import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Catalog, CatalogEntry, DownloadProgress } from '../../../shared/catalog';
import { DatabaseService } from '../database';
import { getDownload, listDownloads } from '../repositories';
import { DownloadService } from './download-service';
import { makeBody, sha256, startTestServer, type TestServer } from './test-server';

let dir: string;
let db: DatabaseService;
let server: TestServer | undefined;
const body = makeBody(300 * 1024);

const licence = {
  name: 'Test licence',
  url: 'https://example.org/licence',
  summary: 'Test.',
  requiresAcceptance: true,
};

function entry(over: Partial<CatalogEntry> & Pick<CatalogEntry, 'id'>): CatalogEntry {
  return {
    name: `Entry ${over.id}`,
    publisher: 'Test',
    version: '1',
    format: 'other',
    access: 'direct',
    landingUrl: 'https://example.org/',
    files: [],
    licence,
    ...over,
  };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-dls-'));
  db = DatabaseService.open(path.join(dir, 'test.db'));
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function makeService(
  files: { name: string; url: string; sha256?: string }[],
  events: DownloadProgress[] = [],
) {
  const catalog: Catalog = {
    checkedOn: '2026-10-13',
    entries: [
      entry({ id: 'open', files }),
      entry({ id: 'needs-login', access: 'login' }),
      entry({ id: 'zolca', access: 'convert-in-openLCA' }),
    ],
  };
  return new DownloadService({
    db,
    dir: path.join(dir, 'downloads'),
    catalog,
    onProgress: (p) => events.push(p),
    progressIntervalMs: 0,
  });
}

describe('DownloadService', () => {
  it('lists every entry with status "none" before any download', () => {
    const svc = makeService([]);
    const items = svc.list();
    expect(items.map((i) => [i.entry.id, i.status])).toEqual([
      ['open', 'none'],
      ['needs-login', 'none'],
      ['zolca', 'none'],
    ]);
  });

  it('refuses to start without an accepted licence and writes nothing', async () => {
    server = await startTestServer({ body });
    const svc = makeService([{ name: 'a.bin', url: server.url }]);
    expect(() => svc.start('open', { licenceAccepted: false })).toThrow(/must be accepted/);
    expect(listDownloads(db.db)).toEqual([]);
    expect(server.requests).toEqual([]);
  });

  it('refuses login and convert-in-openLCA entries, pointing to the landing page', () => {
    const svc = makeService([]);
    expect(() => svc.start('needs-login', { licenceAccepted: true })).toThrow(
      /needs an account.*https:\/\/example\.org\//,
    );
    expect(() => svc.start('zolca', { licenceAccepted: true })).toThrow(/openLCA/);
    expect(() => svc.start('nope', { licenceAccepted: true })).toThrow(/Unknown/);
  });

  it('downloads all files, records rows with the licence, and emits progress', async () => {
    server = await startTestServer({ body, etag: '"v1"' });
    const events: DownloadProgress[] = [];
    const svc = makeService(
      [
        { name: 'a.bin', url: server.url, sha256: sha256(body) },
        { name: 'b.bin', url: server.url },
      ],
      events,
    );
    const started = svc.start('open', { licenceAccepted: true });
    expect(started.status).toBe('downloading');
    await svc.whenIdle('open');

    const item = svc.list().find((i) => i.entry.id === 'open')!;
    expect(item.status).toBe('complete');
    expect(item.licenceAcceptedAt).toBeTruthy();
    expect(item.files.map((f) => [f.file, f.status, f.bytes])).toEqual([
      ['a.bin', 'complete', body.length],
      ['b.bin', 'complete', body.length],
    ]);
    const row = getDownload(db.db, 'open', 'a.bin')!;
    expect(row).toMatchObject({
      status: 'complete',
      sha256: sha256(body),
      etag: '"v1"',
      licenceUrl: licence.url,
    });
    expect(row.completedAt).toBeTruthy();
    expect(fs.readFileSync(path.join(dir, 'downloads', 'open', 'b.bin')).equals(body)).toBe(true);
    const last = events.filter((e) => e.file === 'a.bin').pop()!;
    expect(last).toMatchObject({ id: 'open', status: 'complete', bytes: body.length });
  });

  it('marks a failed file and leaves the next ones pending', async () => {
    server = await startTestServer({ body });
    const svc = makeService([
      { name: 'bad.bin', url: server.url, sha256: '1'.repeat(64) },
      { name: 'b.bin', url: server.url },
    ]);
    svc.start('open', { licenceAccepted: true });
    await svc.whenIdle('open');
    const item = svc.list().find((i) => i.entry.id === 'open')!;
    expect(item.status).toBe('failed');
    expect(item.files.map((f) => f.status)).toEqual(['pending', 'failed']);
    expect(getDownload(db.db, 'open', 'bad.bin')!.error).toMatch(/Checksum mismatch/);
  });

  it('cancel keeps the part and a later start resumes it', async () => {
    server = await startTestServer({ body, etag: '"v1"', chunkSize: 4096 });
    const events: DownloadProgress[] = [];
    const svc = makeService([{ name: 'a.bin', url: server.url }], events);
    svc.start('open', { licenceAccepted: true });
    // cancel as soon as some bytes have arrived
    await new Promise<void>((resolve) => {
      const t = setInterval(() => {
        if (events.some((e) => e.bytes > 20_000)) {
          clearInterval(t);
          resolve();
        }
      }, 2);
    });
    svc.cancel('open');
    await svc.whenIdle('open');
    expect(svc.list().find((i) => i.entry.id === 'open')!.status).toBe('cancelled');
    const part = path.join(dir, 'downloads', 'open', 'a.bin.part');
    expect(fs.existsSync(part)).toBe(true);

    svc.start('open', { licenceAccepted: true });
    await svc.whenIdle('open');
    const item = svc.list().find((i) => i.entry.id === 'open')!;
    expect(item.status).toBe('complete');
    expect(item.files[0]!.sha256).toBe(sha256(body));
    expect(server.requests[server.requests.length - 1]!.range).toMatch(/^bytes=\d+-$/);
  });

  it('refuses a second start while one is running', async () => {
    server = await startTestServer({ body, chunkSize: 1024 });
    const svc = makeService([{ name: 'a.bin', url: server.url }]);
    svc.start('open', { licenceAccepted: true });
    expect(() => svc.start('open', { licenceAccepted: true })).toThrow(/already/);
    svc.cancel('open');
    await svc.whenIdle('open');
  });

  it('treats rows left "downloading" by a closed session as paused', () => {
    const svc = makeService([{ name: 'a.bin', url: 'https://example.org/a' }]);
    db.db
      .prepare(
        "INSERT INTO downloads (catalog_id, file, url, status) VALUES ('open', 'a.bin', 'https://example.org/a', 'downloading')",
      )
      .run();
    expect(svc.list().find((i) => i.entry.id === 'open')!.status).toBe('paused');
  });
});
