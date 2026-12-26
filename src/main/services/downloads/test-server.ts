import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface TestServerOptions {
  readonly body: Buffer;
  readonly etag?: string;
  /** Ignore Range and always answer 200 with the whole body. */
  readonly ignoreRange?: boolean;
  /** Send this many bytes, then stall until the client goes away (for abort tests). */
  readonly stallAfter?: number;
  /** Send the body in chunks of this size (default 16 KiB). */
  readonly chunkSize?: number;
}

export interface TestServer {
  readonly url: string;
  /** Requests seen, in order: path plus `Range` and `If-Range` headers. */
  readonly requests: { path: string; range?: string; ifRange?: string }[];
  /** Replace part of the served configuration (a different ETag simulates a changed file). */
  set(next: Partial<TestServerOptions>): void;
  close(): Promise<void>;
}

export function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function makeBody(size: number): Buffer {
  return randomBytes(size);
}

/** A tiny HTTP server on 127.0.0.1 with Range, If-Range, ETag, `/redirect` and stall support. */
export async function startTestServer(initial: TestServerOptions): Promise<TestServer> {
  let cfg = { ...initial };
  const requests: TestServer['requests'] = [];
  const server = http.createServer((req, res) => {
    const reqPath = req.url ?? '/';
    requests.push({
      path: reqPath,
      ...(req.headers.range && { range: req.headers.range }),
      ...(typeof req.headers['if-range'] === 'string' && { ifRange: req.headers['if-range'] }),
    });
    if (reqPath === '/redirect') {
      res.writeHead(302, { Location: '/file' });
      res.end();
      return;
    }
    if (reqPath === '/missing') {
      res.writeHead(404);
      res.end('nope');
      return;
    }
    const { body, etag, ignoreRange, stallAfter } = cfg;
    const chunk = cfg.chunkSize ?? 16 * 1024;
    let start = 0;
    let status = 200;
    const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
    const ifRange = req.headers['if-range'];
    if (range && !ignoreRange && (!ifRange || ifRange === etag)) {
      start = Number(range[1]);
      if (start >= body.length) {
        res.writeHead(416, { 'Content-Range': `bytes */${body.length}` });
        res.end();
        return;
      }
      status = 206;
    }
    const headers: Record<string, string | number> = {
      'Content-Type': 'application/octet-stream',
      'Content-Length': body.length - start,
      ...(!ignoreRange && { 'Accept-Ranges': 'bytes' }),
      ...(etag && { ETag: etag }),
      ...(status === 206 && {
        'Content-Range': `bytes ${start}-${body.length - 1}/${body.length}`,
      }),
    };
    res.writeHead(status, headers);
    let pos = start;
    const limit = stallAfter === undefined ? body.length : Math.min(body.length, stallAfter);
    const timer = setInterval(() => {
      if (res.destroyed) {
        clearInterval(timer);
        return;
      }
      if (pos >= limit) {
        clearInterval(timer);
        if (limit >= body.length) res.end();
        return; // otherwise stall until the client disconnects
      }
      const end = Math.min(limit, pos + chunk);
      res.write(body.subarray(pos, end));
      pos = end;
    }, 1);
    res.on('close', () => clearInterval(timer));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/file`,
    requests,
    set: (next) => {
      cfg = { ...cfg, ...next };
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
