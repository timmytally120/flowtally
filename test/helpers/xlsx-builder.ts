import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildZip, type ZipItem } from '../../src/core/io/zip';

export interface BuildOptions {
  /** Write strings to xl/sharedStrings.xml (default true). */
  sharedStrings?: boolean;
  /** Write strings as inline strings (overrides sharedStrings). */
  inlineStrings?: boolean;
  /** Use zip method 0 (stored) instead of deflate. */
  stored?: boolean;
  /** Replaces the generated xl/worksheets/sheet1.xml (hand-written XML for edge cases). */
  sheetXml?: string;
  /** Replaces the generated xl/sharedStrings.xml (implies a sharedStrings part). */
  sharedStringsXml?: string;
}

export type Cell = string | number | null | undefined;
export type SheetRows = Map<number, Cell[]> | Cell[][];

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function colName(i: number): string {
  let n = i + 1;
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/**
 * Builds a one-sheet workbook in memory. `rows` is a sparse map (1-based row number to cells)
 * or an array (index 0 is row 1). null/undefined cells are omitted; numbers become `t="n"`.
 */
export function buildXlsx(rows: SheetRows, opts: BuildOptions = {}): Buffer {
  const inline = opts.inlineStrings === true;
  const useShared =
    opts.sharedStringsXml !== undefined || (!inline && opts.sharedStrings !== false);
  const entries: [number, Cell[]][] = Array.isArray(rows)
    ? rows.map((r, i) => [i + 1, r] as [number, Cell[]])
    : [...rows.entries()].sort((a, b) => a[0] - b[0]);

  const strings: string[] = [];
  const index = new Map<string, number>();
  const sst = (s: string): number => {
    let i = index.get(s);
    if (i === undefined) {
      i = strings.length;
      strings.push(s);
      index.set(s, i);
    }
    return i;
  };

  const sheet: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>',
  ];
  for (const [n, cells] of entries) {
    sheet.push(`<row r="${n}">`);
    cells.forEach((cell, c) => {
      if (cell === null || cell === undefined) return;
      const ref = `${colName(c)}${n}`;
      if (typeof cell === 'number') {
        sheet.push(`<c r="${ref}" t="n"><v>${cell}</v></c>`);
      } else if (inline) {
        sheet.push(
          `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(cell)}</t></is></c>`,
        );
      } else if (useShared) {
        sheet.push(`<c r="${ref}" t="s"><v>${sst(cell)}</v></c>`);
      } else {
        sheet.push(`<c r="${ref}" t="str"><v>${esc(cell)}</v></c>`);
      }
    });
    sheet.push('</row>');
  }
  sheet.push('</sheetData></worksheet>');

  const ns = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const items: ZipItem[] = [
    {
      name: '[Content_Types].xml',
      data: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
      ),
    },
    {
      name: 'xl/workbook.xml',
      data: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${ns}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/worksheet" Target="worksheets/sheet1.xml"/>` +
          (useShared
            ? `<Relationship Id="rId2" Type="${ns}/sharedStrings" Target="sharedStrings.xml"/>`
            : '') +
          '</Relationships>',
      ),
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: Buffer.from(opts.sheetXml ?? sheet.join(''), 'utf8'),
    },
  ];
  if (useShared) {
    const si = strings.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('');
    items.push({
      name: 'xl/sharedStrings.xml',
      data: Buffer.from(
        opts.sharedStringsXml ??
          `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${si}</sst>`,
        'utf8',
      ),
    });
  }
  return buildZip(items, { stored: opts.stored === true });
}

/** Writes a built workbook to a new temp file and returns its path; the caller deletes it. */
export function writeTempXlsx(rows: SheetRows, opts?: BuildOptions): string {
  const dir = mkdtempSync(join(tmpdir(), 'lca-xlsx-'));
  const path = join(dir, 'test.xlsx');
  writeFileSync(path, buildXlsx(rows, opts));
  return path;
}
