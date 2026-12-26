import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Progress of one file; `total` is absent when the server does not say. */
export interface FileProgress {
  readonly bytes: number;
  readonly total?: number;
}

export interface DownloadFileOptions {
  readonly url: string;
  /** Final path; data is written to `dest + '.part'` first. */
  readonly dest: string;
  /** Lower-case hex SHA-256 the finished file must have. */
  readonly expectedSha256?: string;
  /** Aborting keeps the `.part` file so a later call resumes. */
  readonly signal?: AbortSignal;
  readonly onProgress?: (p: FileProgress) => void;
  readonly fetchImpl?: typeof fetch;
  /** Minimum gap between progress events (default 250 ms); a final event is always sent. */
  readonly progressIntervalMs?: number;
}

export interface DownloadFileResult {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly etag?: string;
}

/** Thrown when the finished file does not match the expected checksum. */
export class ChecksumMismatchError extends Error {
  constructor(
    readonly expected: string,
    readonly actual: string,
  ) {
    super(`Checksum mismatch: expected SHA-256 ${expected}, got ${actual}`);
    this.name = 'ChecksumMismatchError';
  }
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
}

interface Sidecar {
  url: string;
  etag?: string;
  bytes: number;
}

function readSidecar(file: string): Sidecar | undefined {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Sidecar>;
    if (typeof v.url !== 'string' || typeof v.bytes !== 'number') return undefined;
    return { url: v.url, bytes: v.bytes, ...(typeof v.etag === 'string' && { etag: v.etag }) };
  } catch {
    return undefined;
  }
}

function removeQuiet(file: string): void {
  fs.rmSync(file, { force: true });
}

function parseContentRange(h: string | null): { start: number; total?: number } | undefined {
  const m = h ? /^bytes (\d+)-\d+\/(\d+|\*)$/.exec(h.trim()) : null;
  if (!m) return undefined;
  return { start: Number(m[1]), ...(m[2] !== '*' && { total: Number(m[2]) }) };
}

async function hashPrefix(file: string, bytes: number, hash: ReturnType<typeof createHash>) {
  if (bytes === 0) return;
  for await (const chunk of fs.createReadStream(file, { start: 0, end: bytes - 1 })) {
    hash.update(chunk as Buffer);
  }
}

/**
 * Downloads `url` to `dest` with resume support: a partial `dest.part` plus a JSON sidecar
 * (`url`, `etag`, `bytes`) is continued with `Range` / `If-Range`; if the server answers `200`
 * the download restarts from zero. The SHA-256 covers the whole file, including a resumed prefix.
 */
export async function downloadFile(opts: DownloadFileOptions): Promise<DownloadFileResult> {
  fs.mkdirSync(path.dirname(opts.dest), { recursive: true });
  try {
    return await attempt(opts, false);
  } catch (err) {
    if (err instanceof RestartRequested) return attempt(opts, true);
    throw err;
  }
}

/** Internal: the partial data cannot be continued; start again from zero. */
class RestartRequested extends Error {}

async function attempt(opts: DownloadFileOptions, fresh: boolean): Promise<DownloadFileResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  const part = `${opts.dest}.part`;
  const sidecarPath = `${part}.json`;

  let offset = 0;
  let etag: string | undefined;
  if (!fresh && fs.existsSync(part)) {
    const side = readSidecar(sidecarPath);
    if (side && side.url === opts.url) {
      offset = fs.statSync(part).size;
      etag = side.etag;
      // A weak ETag cannot be used in If-Range, and without any validator a resume could splice
      // two different files together.
      if (!etag || etag.startsWith('W/')) offset = 0;
    }
  }
  if (offset === 0) {
    removeQuiet(part);
    removeQuiet(sidecarPath);
  }

  const headers: Record<string, string> = { 'Accept-Encoding': 'identity' };
  if (offset > 0) {
    headers.Range = `bytes=${offset}-`;
    if (etag) headers['If-Range'] = etag;
  }
  const res = await doFetch(opts.url, {
    headers,
    redirect: 'follow',
    ...(opts.signal && { signal: opts.signal }),
  });

  // Redirects may move hosts, but never from https down to plain http.
  if (opts.url.startsWith('https:') && res.url !== '' && !res.url.startsWith('https:')) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`Download refused: ${opts.url} redirected to a non-https URL (${res.url})`);
  }

  if (res.status === 416 && offset > 0) {
    await res.body?.cancel().catch(() => undefined);
    throw new RestartRequested();
  }
  if (res.status !== 200 && res.status !== 206) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`Download failed: HTTP ${res.status} ${res.statusText} for ${opts.url}`);
  }

  const newEtag = res.headers.get('etag') ?? undefined;
  let total: number | undefined;
  if (res.status === 206) {
    const range = parseContentRange(res.headers.get('content-range'));
    if (!range || range.start !== offset || (etag && newEtag && newEtag !== etag)) {
      await res.body?.cancel().catch(() => undefined);
      throw new RestartRequested();
    }
    total = range.total;
  } else {
    // 200: the server ignored the range (or the file changed); discard what we had.
    offset = 0;
    const len = res.headers.get('content-length');
    total = len !== null && /^\d+$/.test(len) ? Number(len) : undefined;
  }

  const hash = createHash('sha256');
  if (offset > 0) await hashPrefix(part, offset, hash);

  const interval = opts.progressIntervalMs ?? 250;
  let bytes = offset;
  let lastEmit = 0;
  const progress = (force: boolean): void => {
    const now = Date.now();
    if (!force && now - lastEmit < interval) return;
    lastEmit = now;
    fs.writeFileSync(
      sidecarPath,
      JSON.stringify({ url: opts.url, bytes, ...(newEtag && { etag: newEtag }) }),
    );
    opts.onProgress?.({ bytes, ...(total !== undefined && { total }) });
  };

  const fh = await fs.promises.open(part, offset > 0 ? 'a' : 'w');
  try {
    progress(true);
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        hash.update(value);
        await fh.write(value);
        bytes += value.byteLength;
        progress(false);
      }
    }
  } catch (err) {
    // Keep the partial file for a later resume (abort or network error).
    await fh.close().catch(() => undefined);
    fs.writeFileSync(
      sidecarPath,
      JSON.stringify({ url: opts.url, bytes, ...(newEtag && { etag: newEtag }) }),
    );
    throw err;
  }
  await fh.close();

  if (total !== undefined && bytes !== total) {
    fs.writeFileSync(
      sidecarPath,
      JSON.stringify({ url: opts.url, bytes, ...(newEtag && { etag: newEtag }) }),
    );
    throw new Error(`Download ended early: got ${bytes} of ${total} bytes`);
  }

  const sha256 = hash.digest('hex');
  if (opts.expectedSha256 && opts.expectedSha256.toLowerCase() !== sha256) {
    removeQuiet(part);
    removeQuiet(sidecarPath);
    throw new ChecksumMismatchError(opts.expectedSha256.toLowerCase(), sha256);
  }

  progress(true);
  fs.renameSync(part, opts.dest);
  removeQuiet(sidecarPath);
  return { path: opts.dest, bytes, sha256, ...(newEtag && { etag: newEtag }) };
}
