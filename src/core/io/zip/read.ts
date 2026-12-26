import { createReadStream } from 'node:fs';
import type { ReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { crc32, createInflateRaw, inflateRawSync } from 'node:zlib';

/** One central-directory entry of a zip archive. */
export interface ZipEntry {
  readonly name: string;
  /** 0 = stored, 8 = deflate. */
  readonly method: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly crc32: number;
  readonly localHeaderOffset: number;
  readonly encrypted: boolean;
  /** Names ending in `/`. */
  readonly isDirectory: boolean;
}

const EOCD_SIG = 0x06054b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const CD_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const MAX16 = 0xffff;
const MAX32 = 0xffffffff;

/** Reads a little-endian 64-bit size or offset; zip sizes stay far below 2^53. */
function u64(buf: Buffer, at: number): number {
  return Number(buf.readBigUInt64LE(at));
}

async function readAt(fh: FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await fh.read(buf, done, length - done, position + done);
    if (bytesRead === 0) break;
    done += bytesRead;
  }
  return done === length ? buf : buf.subarray(0, done);
}

/** Directory location and size, from the end-of-central-directory record (zip64 aware). */
async function locateDirectory(
  fh: FileHandle,
  size: number,
  path: string,
): Promise<{ count: number; cdSize: number; cdOffset: number }> {
  if (size < 22) throw new Error(`Not a zip file (too small): ${path}`);
  const tailLen = Math.min(size, MAX16 + 22);
  const tailStart = size - tailLen;
  const tail = await readAt(fh, tailStart, tailLen);
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error(`Not a zip file (no end-of-central-directory record): ${path}`);
  let count = tail.readUInt16LE(eocd + 10);
  let cdSize = tail.readUInt32LE(eocd + 12);
  let cdOffset = tail.readUInt32LE(eocd + 16);

  // A zip64 locator sits right before the classic record when any value overflowed.
  const locatorAt = tailStart + eocd - 20;
  if (locatorAt >= 0) {
    const locator = await readAt(fh, locatorAt, 20);
    if (locator.length === 20 && locator.readUInt32LE(0) === ZIP64_LOCATOR_SIG) {
      const recordAt = u64(locator, 8);
      const record = await readAt(fh, recordAt, 56);
      if (record.length < 56 || record.readUInt32LE(0) !== ZIP64_EOCD_SIG) {
        throw new Error(`Corrupt zip file (bad zip64 end-of-central-directory record): ${path}`);
      }
      count = u64(record, 32);
      cdSize = u64(record, 40);
      cdOffset = u64(record, 48);
    }
  }
  if (count === MAX16 || cdSize === MAX32 || cdOffset === MAX32) {
    throw new Error(`Corrupt zip file (zip64 values without a zip64 record): ${path}`);
  }
  if (cdOffset + cdSize > size) throw new Error(`Corrupt zip file (bad directory): ${path}`);
  return { count, cdSize, cdOffset };
}

/** Values the zip64 extra field (id 1) replaces, in the order the format lists them. */
function readZip64Extra(
  cd: Buffer,
  start: number,
  length: number,
  need: { uncompressed: boolean; compressed: boolean; offset: boolean },
): { uncompressed?: number; compressed?: number; offset?: number } {
  let p = start;
  const end = start + length;
  while (p + 4 <= end) {
    const id = cd.readUInt16LE(p);
    const len = cd.readUInt16LE(p + 2);
    if (id === 1) {
      const out: { uncompressed?: number; compressed?: number; offset?: number } = {};
      let q = p + 4;
      const fieldEnd = p + 4 + len;
      const next = (): number | undefined => {
        if (q + 8 > fieldEnd) return undefined;
        const v = u64(cd, q);
        q += 8;
        return v;
      };
      if (need.uncompressed) out.uncompressed = next();
      if (need.compressed) out.compressed = next();
      if (need.offset) out.offset = next();
      return out;
    }
    p += 4 + len;
  }
  return {};
}

async function readDirectory(fh: FileHandle, path: string): Promise<Map<string, ZipEntry>> {
  const { size } = await fh.stat();
  const { count, cdSize, cdOffset } = await locateDirectory(fh, size, path);
  const cd = await readAt(fh, cdOffset, cdSize);
  if (cd.length < cdSize) throw new Error(`Corrupt zip file (truncated directory): ${path}`);

  const entries = new Map<string, ZipEntry>();
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cdSize || cd.readUInt32LE(p) !== CD_SIG) {
      throw new Error(`Corrupt zip file (bad directory entry): ${path}`);
    }
    const flags = cd.readUInt16LE(p + 8);
    const method = cd.readUInt16LE(p + 10);
    const crc = cd.readUInt32LE(p + 16);
    let compressedSize = cd.readUInt32LE(p + 20);
    let uncompressedSize = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    let localHeaderOffset = cd.readUInt32LE(p + 42);
    const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
    if (compressedSize === MAX32 || uncompressedSize === MAX32 || localHeaderOffset === MAX32) {
      const z = readZip64Extra(cd, p + 46 + nameLen, extraLen, {
        uncompressed: uncompressedSize === MAX32,
        compressed: compressedSize === MAX32,
        offset: localHeaderOffset === MAX32,
      });
      uncompressedSize = z.uncompressed ?? uncompressedSize;
      compressedSize = z.compressed ?? compressedSize;
      localHeaderOffset = z.offset ?? localHeaderOffset;
    }
    entries.set(name.toLowerCase(), {
      name,
      method,
      compressedSize,
      uncompressedSize,
      crc32: crc,
      localHeaderOffset,
      encrypted: (flags & 1) !== 0,
      isDirectory: name.endsWith('/'),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Reads the central directory of a zip file (zip64 included), keyed by lower-cased name. */
export async function readZipEntries(path: string): Promise<Map<string, ZipEntry>> {
  const fh = await open(path, 'r');
  try {
    return await readDirectory(fh, path);
  } finally {
    await fh.close();
  }
}

function checkSupported(entry: ZipEntry): void {
  if (entry.encrypted) throw new Error(`Encrypted zip entries are not supported: ${entry.name}`);
  if (entry.method !== 0 && entry.method !== 8) {
    throw new Error(`Unsupported zip compression method ${entry.method}: ${entry.name}`);
  }
}

async function dataStart(fh: FileHandle, entry: ZipEntry): Promise<number> {
  const head = await readAt(fh, entry.localHeaderOffset, 30);
  if (head.length < 30 || head.readUInt32LE(0) !== LOCAL_SIG) {
    throw new Error(`Corrupt zip file (bad local header): ${entry.name}`);
  }
  return entry.localHeaderOffset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
}

/** An open stream of one entry's uncompressed bytes. */
export interface EntryStream {
  chunks: AsyncIterable<Buffer>;
  /** Destroys the streams and waits until the file handle is released. */
  close(): Promise<void>;
}

/**
 * Streams the uncompressed bytes of one entry. `chunkSize` sets both the compressed read size
 * and the inflate output size (minimum 64; tests use small values to split data mid-token).
 */
export async function openEntry(
  path: string,
  entry: ZipEntry,
  chunkSize = 64 * 1024,
): Promise<EntryStream> {
  checkSupported(entry);
  const fh = await open(path, 'r');
  let start: number;
  try {
    start = await dataStart(fh, entry);
  } finally {
    await fh.close();
  }
  if (entry.compressedSize === 0)
    return { chunks: Readable.from([]) as AsyncIterable<Buffer>, close: () => Promise.resolve() };

  const size = Math.max(64, chunkSize);
  const file: ReadStream = createReadStream(path, {
    start,
    end: start + entry.compressedSize - 1,
    highWaterMark: size,
  });
  let out: Readable = file;
  let inflate: Readable | undefined;
  if (entry.method === 8) {
    const inf = createInflateRaw({ chunkSize: size });
    inflate = inf;
    file.on('error', (err) => inf.destroy(err));
    out = file.pipe(inf);
  }
  return {
    chunks: out as AsyncIterable<Buffer>,
    async close() {
      inflate?.destroy();
      file.destroy();
      if (!file.closed) await new Promise<void>((resolve) => file.once('close', () => resolve()));
    },
  };
}

export interface ZipOpenOptions {
  /** Check each entry's CRC-32 after reading it whole (default false). */
  readonly verifyCrc?: boolean;
}

/**
 * Random access to a zip archive through one open file handle. Suits packages with many small
 * entries (JSON-LD, ILCD); use `openEntry` to stream a single large entry.
 */
export interface ZipArchive {
  readonly path: string;
  /** Every entry, keyed by lower-cased name. */
  readonly entries: ReadonlyMap<string, ZipEntry>;
  /** Case-insensitive lookup. */
  entry(name: string): ZipEntry | undefined;
  /** File entries (no directories) whose name starts with `prefix` (case-insensitive), in directory order. */
  list(prefix?: string): ZipEntry[];
  /** The whole uncompressed entry. */
  read(entry: ZipEntry | string): Promise<Buffer>;
  /** UTF-8 text without a byte-order mark. */
  text(entry: ZipEntry | string): Promise<string>;
  json<T = unknown>(entry: ZipEntry | string): Promise<T>;
  close(): Promise<void>;
}

export async function openZip(path: string, opts: ZipOpenOptions = {}): Promise<ZipArchive> {
  const fh = await open(path, 'r');
  let entries: Map<string, ZipEntry>;
  try {
    entries = await readDirectory(fh, path);
  } catch (e) {
    await fh.close();
    throw e;
  }
  const resolve = (e: ZipEntry | string): ZipEntry => {
    if (typeof e !== 'string') return e;
    const found = entries.get(e.toLowerCase());
    if (!found) throw new Error(`No entry "${e}" in ${path}`);
    return found;
  };
  const read = async (e: ZipEntry | string): Promise<Buffer> => {
    const entry = resolve(e);
    checkSupported(entry);
    if (entry.compressedSize === 0) return Buffer.alloc(0);
    const start = await dataStart(fh, entry);
    const raw = await readAt(fh, start, entry.compressedSize);
    if (raw.length < entry.compressedSize) {
      throw new Error(`Corrupt zip file (truncated entry): ${entry.name}`);
    }
    // The directory's size bounds the output, so a crafted entry can't inflate without limit.
    const data =
      entry.method === 8
        ? inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.uncompressedSize) })
        : raw;
    if (opts.verifyCrc && crc32(data) !== entry.crc32) {
      throw new Error(`CRC mismatch in zip entry: ${entry.name}`);
    }
    return data;
  };
  const text = async (e: ZipEntry | string): Promise<string> => {
    const s = (await read(e)).toString('utf8');
    return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
  };
  return {
    path,
    entries,
    entry: (name) => entries.get(name.toLowerCase()),
    list(prefix = '') {
      const p = prefix.toLowerCase();
      const out: ZipEntry[] = [];
      for (const [key, e] of entries) if (!e.isDirectory && key.startsWith(p)) out.push(e);
      return out;
    },
    read,
    text,
    json: async <T>(e: ZipEntry | string) => JSON.parse(await text(e)) as T,
    close: () => fh.close(),
  };
}
