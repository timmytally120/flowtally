import { posix } from 'node:path';
import { trimTrailing } from '../row';
import type { Row, RowSource } from '../row';
import { openEntry, readZipEntries } from '../zip';
import type { ZipEntry } from '../zip';
import { createXmlScanner, decodeXml as decodeEntities, getAttr } from '../xml';
import type { XmlHandlers } from '../xml';

const OOXML_ESCAPE = /_x([0-9a-fA-F]{4})_/g;

/** Decodes XML entities, then OOXML `_xHHHH_` escapes (cell and shared-string text only). */
function decodeXml(s: string): string {
  const r = decodeEntities(s);
  return r.includes('_x')
    ? r.replace(OOXML_ESCAPE, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
    : r;
}

export interface XlsxOptions {
  /** Zero-based sheet position in workbook order (default 0). Ignored when `sheetName` is set. */
  sheetIndex?: number;
  /** Sheet name, matched case-insensitively; throws, listing the sheets, when absent. */
  sheetName?: string;
  /** Chunk size in bytes for file reads and inflate output (tests use small values). */
  highWaterMark?: number;
}

/** Streams the rows of one worksheet (default: the first sheet in workbook order). */
export function readXlsxRows(path: string, opts: XlsxOptions = {}): RowSource {
  return {
    [Symbol.asyncIterator]: () => sheetRows(path, opts),
  };
}

/** Decoded text chunks of one zip entry; releases the file handle on completion or early exit. */
async function* entryText(
  path: string,
  entry: ZipEntry,
  chunkSize?: number,
): AsyncGenerator<string, void, undefined> {
  const stream = await openEntry(path, entry, chunkSize);
  try {
    const decoder = new TextDecoder('utf-8', { fatal: false });
    for await (const chunk of stream.chunks) {
      const s = decoder.decode(chunk, { stream: true });
      if (s !== '') yield s;
    }
    const rest = decoder.decode();
    if (rest !== '') yield rest;
  } finally {
    await stream.close();
  }
}

async function scanEntry(
  path: string,
  entry: ZipEntry,
  handlers: XmlHandlers,
  chunkSize?: number,
): Promise<void> {
  const scanner = createXmlScanner(handlers);
  for await (const s of entryText(path, entry, chunkSize)) scanner.write(s);
}

interface Layout {
  sheetEntry: ZipEntry;
  sharedEntry: ZipEntry | undefined;
}

interface WorkbookSheet {
  readonly name: string;
  readonly hidden: boolean;
  readonly rid: string | undefined;
}

/** The workbook's sheets in order, with the relationship id of each. */
async function readWorkbookSheets(
  path: string,
  entries: Map<string, ZipEntry>,
  chunkSize?: number,
): Promise<WorkbookSheet[]> {
  const sheets: WorkbookSheet[] = [];
  const workbook = entries.get('xl/workbook.xml');
  if (workbook) {
    await scanEntry(
      path,
      workbook,
      {
        open: (name, attrs) => {
          if (name !== 'sheet') return;
          const state = getAttr(attrs, 'state') ?? 'visible';
          sheets.push({
            name: decodeEntities(getAttr(attrs, 'name') ?? ''),
            hidden: state === 'hidden' || state === 'veryHidden',
            rid: getAttr(attrs, 'r:id') ?? getAttr(attrs, 'id'),
          });
        },
        close: () => {},
        text: () => {},
      },
      chunkSize,
    );
  }
  return sheets;
}

/** The sheets of a workbook in order, with their visibility. */
export async function listSheets(path: string): Promise<{ name: string; hidden: boolean }[]> {
  const entries = await readZipEntries(path);
  const sheets = await readWorkbookSheets(path, entries);
  return sheets.map((s) => ({ name: s.name, hidden: s.hidden }));
}

async function locateParts(
  path: string,
  entries: Map<string, ZipEntry>,
  opts: XlsxOptions,
  chunkSize?: number,
): Promise<Layout> {
  const find = (name: string) => entries.get(name.toLowerCase());
  const resolve = (target: string) =>
    posix.normalize(target.startsWith('/') ? target.slice(1) : `xl/${target}`);

  const sheets = await readWorkbookSheets(path, entries, chunkSize);
  let sheetIndex = opts.sheetIndex ?? 0;
  if (opts.sheetName !== undefined) {
    const wanted = opts.sheetName.trim().toLowerCase();
    sheetIndex = sheets.findIndex((s) => s.name.trim().toLowerCase() === wanted);
    if (sheetIndex < 0) {
      const names = sheets.map((s) => `"${s.name}"`).join(', ');
      throw new Error(`Workbook has no sheet named "${opts.sheetName}"; sheets: ${names}`);
    }
  }
  const sheetIds = sheets.map((s) => s.rid);

  const targets = new Map<string, string>();
  let sharedTarget: string | undefined;
  const rels = find('xl/_rels/workbook.xml.rels');
  if (rels) {
    await scanEntry(
      path,
      rels,
      {
        open: (name, attrs) => {
          if (name !== 'Relationship') return;
          const id = getAttr(attrs, 'Id');
          const target = getAttr(attrs, 'Target');
          if (id === undefined || target === undefined) return;
          targets.set(id, resolve(target));
          if (/\/sharedStrings$/i.test(getAttr(attrs, 'Type') ?? ''))
            sharedTarget = resolve(target);
        },
        close: () => {},
        text: () => {},
      },
      chunkSize,
    );
  }

  let sheetEntry: ZipEntry | undefined;
  if (sheetIds.length > 0 && targets.size > 0) {
    if (sheetIndex >= sheetIds.length) {
      throw new Error(`Workbook has ${sheetIds.length} sheet(s); no sheet at index ${sheetIndex}`);
    }
    const id = sheetIds[sheetIndex];
    const target = id === undefined ? undefined : targets.get(id);
    sheetEntry = target === undefined ? undefined : find(target);
  } else if (sheetIndex === 0) {
    sheetEntry = find('xl/worksheets/sheet1.xml');
  } else {
    sheetEntry = find(`xl/worksheets/sheet${sheetIndex + 1}.xml`);
  }
  if (!sheetEntry) throw new Error(`Worksheet ${sheetIndex} not found in ${path}`);

  const sharedEntry = (sharedTarget && find(sharedTarget)) || find('xl/sharedStrings.xml');
  return { sheetEntry, sharedEntry };
}

async function readSharedStrings(
  path: string,
  entry: ZipEntry,
  chunkSize?: number,
): Promise<string[]> {
  const strings: string[] = [];
  let text = '';
  let inT = false;
  let phonetic = 0;
  await scanEntry(
    path,
    entry,
    {
      open: (name, _attrs, selfClosing) => {
        if (name === 'si') text = '';
        else if (name === 't') inT = !selfClosing;
        else if (name === 'rPh') phonetic = selfClosing ? 0 : phonetic + 1;
      },
      close: (name) => {
        if (name === 'si') strings.push(text);
        else if (name === 't') inT = false;
        else if (name === 'rPh') phonetic = Math.max(0, phonetic - 1);
      },
      text: (s) => {
        if (inT && phonetic === 0) text += decodeXml(s);
      },
    },
    chunkSize,
  );
  return strings;
}

/** Zero-based column index of a cell reference such as `AA12` (-1 if it has no letters). */
function columnIndex(ref: string): number {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i) & 0xdf; // upper-case letters
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

type Out = Row | number; // a number stands for that many empty rows

async function* sheetRows(path: string, opts: XlsxOptions): AsyncGenerator<Row, void, undefined> {
  const chunkSize = opts.highWaterMark;
  const entries = await readZipEntries(path);
  const { sheetEntry, sharedEntry } = await locateParts(path, entries, opts, chunkSize);
  const shared = sharedEntry ? await readSharedStrings(path, sharedEntry, chunkSize) : [];

  let out: Out[] = [];
  let lastRow = 0;
  let row: Row = [];
  let col = -1;
  let cellType = '';
  let value = '';
  let inV = false;
  let inT = false;
  let phonetic = 0;

  const endRow = () => {
    out.push(trimTrailing(row));
    row = [];
  };
  const startRow = (attrs: string) => {
    const r = getAttr(attrs, 'r');
    const n = r === undefined ? lastRow + 1 : parseInt(r, 10);
    if (n > lastRow + 1) out.push(n - lastRow - 1);
    lastRow = Number.isFinite(n) && n > lastRow ? n : lastRow + 1;
    col = -1;
  };

  const handlers: XmlHandlers = {
    open: (name, attrs, selfClosing) => {
      switch (name) {
        case 'row':
          startRow(attrs);
          break;
        case 'c': {
          const r = getAttr(attrs, 'r');
          const idx = r === undefined ? -1 : columnIndex(r);
          col = idx >= 0 ? idx : col + 1;
          cellType = getAttr(attrs, 't') ?? '';
          value = '';
          break;
        }
        case 'v':
          inV = !selfClosing;
          break;
        case 't':
          inT = !selfClosing;
          break;
        case 'rPh':
          phonetic = selfClosing ? 0 : phonetic + 1;
          break;
      }
    },
    close: (name) => {
      switch (name) {
        case 'c': {
          let cell = value;
          if (cellType === 's') cell = shared[Number(value.trim())] ?? '';
          if (cell !== '') {
            while (row.length < col) row.push('');
            row[col] = cell;
          }
          break;
        }
        case 'row':
          endRow();
          break;
        case 'v':
          inV = false;
          break;
        case 't':
          inT = false;
          break;
        case 'rPh':
          phonetic = Math.max(0, phonetic - 1);
          break;
      }
    },
    text: (s) => {
      if (inV) {
        if (cellType !== 'inlineStr') value += decodeXml(s);
      } else if (inT && phonetic === 0 && cellType === 'inlineStr') {
        value += decodeXml(s);
      }
    },
  };

  const scanner = createXmlScanner(handlers);
  for await (const s of entryText(path, sheetEntry, chunkSize)) {
    scanner.write(s);
    if (out.length === 0) continue;
    const batch = out;
    out = [];
    for (const item of batch) {
      if (typeof item === 'number') for (let i = 0; i < item; i++) yield [];
      else yield item;
    }
  }
}
