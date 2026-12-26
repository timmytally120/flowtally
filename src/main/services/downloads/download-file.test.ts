import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ChecksumMismatchError,
  downloadFile,
  isAbortError,
  type FileProgress,
} from './download-file';
import { makeBody, sha256, startTestServer, type TestServer } from './test-server';

let dir: string;
let server: TestServer | undefined;
const body = makeBody(600 * 1024);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-dl-'));
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Aborts after `afterBytes` have arrived; returns the thrown error. */
async function abortedAttempt(url: string, dest: string, afterBytes: number): Promise<unknown> {
  const ctl = new AbortController();
  try {
    await downloadFile({
      url,
      dest,
      signal: ctl.signal,
      progressIntervalMs: 0,
      onProgress: (p) => {
        if (p.bytes >= afterBytes) ctl.abort();
      },
    });
  } catch (err) {
    return err;
  }
  throw new Error('expected the download to abort');
}

describe('downloadFile', () => {
  it('downloads a file and reports its SHA-256', async () => {
    server = await startTestServer({ body, etag: '"v1"' });
    const dest = path.join(dir, 'sub', 'a.bin');
    const res = await downloadFile({ url: server.url, dest, expectedSha256: sha256(body) });
    expect(res).toMatchObject({
      path: dest,
      bytes: body.length,
      sha256: sha256(body),
      etag: '"v1"',
    });
    expect(fs.readFileSync(dest).equals(body)).toBe(true);
    expect(fs.existsSync(`${dest}.part`)).toBe(false);
    expect(fs.existsSync(`${dest}.part.json`)).toBe(false);
  });

  it('follows redirects', async () => {
    server = await startTestServer({ body });
    const dest = path.join(dir, 'r.bin');
    const res = await downloadFile({ url: server.url.replace('/file', '/redirect'), dest });
    expect(res.sha256).toBe(sha256(body));
  });

  it('fails on an HTTP error status', async () => {
    server = await startTestServer({ body });
    await expect(
      downloadFile({ url: server.url.replace('/file', '/missing'), dest: path.join(dir, 'x') }),
    ).rejects.toThrow(/HTTP 404/);
  });

  it('keeps the part on abort, then resumes requesting only the remainder', async () => {
    server = await startTestServer({ body, etag: '"v1"', chunkSize: 8 * 1024 });
    const dest = path.join(dir, 'a.bin');
    const err = await abortedAttempt(server.url, dest, 100 * 1024);
    expect(isAbortError(err)).toBe(true);
    expect(fs.existsSync(dest)).toBe(false);
    const partSize = fs.statSync(`${dest}.part`).size;
    expect(partSize).toBeGreaterThanOrEqual(100 * 1024);
    expect(partSize).toBeLessThan(body.length);

    const res = await downloadFile({ url: server.url, dest, expectedSha256: sha256(body) });
    expect(res.bytes).toBe(body.length);
    expect(res.sha256).toBe(sha256(body));
    const last = server.requests[server.requests.length - 1]!;
    expect(last.range).toBe(`bytes=${partSize}-`);
    expect(last.ifRange).toBe('"v1"');
    expect(fs.readFileSync(dest).equals(body)).toBe(true);
  });

  it('restarts from zero when the server ignores Range', async () => {
    server = await startTestServer({ body, etag: '"v1"', chunkSize: 8 * 1024 });
    const dest = path.join(dir, 'a.bin');
    await abortedAttempt(server.url, dest, 100 * 1024);
    server.set({ ignoreRange: true });
    const res = await downloadFile({ url: server.url, dest });
    expect(res.sha256).toBe(sha256(body));
    expect(res.bytes).toBe(body.length);
    expect(fs.readFileSync(dest).equals(body)).toBe(true);
  });

  it('restarts when the ETag changed', async () => {
    server = await startTestServer({ body, etag: '"v1"', chunkSize: 8 * 1024 });
    const dest = path.join(dir, 'a.bin');
    await abortedAttempt(server.url, dest, 100 * 1024);
    const body2 = makeBody(500 * 1024);
    server.set({ body: body2, etag: '"v2"' });
    const res = await downloadFile({ url: server.url, dest });
    expect(res.sha256).toBe(sha256(body2));
    expect(fs.readFileSync(dest).equals(body2)).toBe(true);
  });

  it('removes the part and sidecar on a checksum mismatch', async () => {
    server = await startTestServer({ body });
    const dest = path.join(dir, 'a.bin');
    const err = await downloadFile({ url: server.url, dest, expectedSha256: '0'.repeat(64) }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ChecksumMismatchError);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('keeps a stalled partial file when aborted mid-stream', async () => {
    server = await startTestServer({ body, etag: '"v1"', stallAfter: 64 * 1024, chunkSize: 8192 });
    const dest = path.join(dir, 'a.bin');
    const ctl = new AbortController();
    const p = downloadFile({
      url: server.url,
      dest,
      signal: ctl.signal,
      progressIntervalMs: 0,
      onProgress: (x) => {
        if (x.bytes >= 64 * 1024) setTimeout(() => ctl.abort(), 20);
      },
    });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(fs.statSync(`${dest}.part`).size).toBe(64 * 1024);
    const side = JSON.parse(fs.readFileSync(`${dest}.part.json`, 'utf8')) as { bytes: number };
    expect(side.bytes).toBe(64 * 1024);
  });

  it('reports monotonic progress ending at the total', async () => {
    server = await startTestServer({ body, chunkSize: 4096 });
    const events: FileProgress[] = [];
    await downloadFile({
      url: server.url,
      dest: path.join(dir, 'a.bin'),
      progressIntervalMs: 0,
      onProgress: (p) => events.push(p),
    });
    expect(events.length).toBeGreaterThan(3);
    for (let i = 1; i < events.length; i++) {
      expect(events[i]!.bytes).toBeGreaterThanOrEqual(events[i - 1]!.bytes);
    }
    expect(events[events.length - 1]).toEqual({ bytes: body.length, total: body.length });
  });

  it('throttles progress events', async () => {
    server = await startTestServer({ body, chunkSize: 4096 });
    const events: FileProgress[] = [];
    await downloadFile({
      url: server.url,
      dest: path.join(dir, 'a.bin'),
      progressIntervalMs: 60_000,
      onProgress: (p) => events.push(p),
    });
    // the first and the final event only
    expect(events.length).toBeLessThanOrEqual(3);
    expect(events[events.length - 1]!.bytes).toBe(body.length);
  });
});

describe('downloadFile redirect policy', () => {
  it('refuses an https download that ends on a plain http URL', async () => {
    const fetchImpl = (() => {
      const res = new Response('payload', { status: 200 });
      Object.defineProperty(res, 'url', { value: 'http://mirror.example/file.zip' });
      return Promise.resolve(res);
    }) as typeof fetch;
    const dest = path.join(dir, 'file.zip');
    await expect(
      downloadFile({ url: 'https://example.org/file.zip', dest, fetchImpl }),
    ).rejects.toThrow(/non-https/);
    expect(fs.existsSync(dest)).toBe(false);
  });
});
