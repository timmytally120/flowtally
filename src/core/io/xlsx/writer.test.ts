import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildXlsx, writeTempXlsx } from '../../../../test/helpers/xlsx-builder';
import { buildZip, openZip } from '../zip';
import type { Row } from '../row';
import { listSheets, readXlsxRows } from './index';
import type { XlsxOptions } from './index';
import { columnLetters, writeXlsx } from './writer';
import type { WorkbookSpec } from './writer';

const dirs: string[] = [];
function tmpFile(bytes: Buffer, name = 'book.xlsx'): string {
  const d = mkdtempSync(join(tmpdir(), 'xlsx-writer-'));
  dirs.push(d);
  const p = join(d, name);
  writeFileSync(p, bytes);
  return p;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function collect(path: string, opts?: XlsxOptions): Promise<Row[]> {
  const out: Row[] = [];
  for await (const r of readXlsxRows(path, opts)) out.push(r);
  return out;
}

const book: WorkbookSpec = {
  sheets: [
    {
      name: 'First',
      rows: [['a', 'b'], ['x < y & "z"', 1.5], [], [null, 'tail']],
      boldHeader: true,
    },
    {
      name: 'Second sheet',
      rows: [['only'], ['row']],
      freezeHeader: true,
      columnWidths: [20],
      validations: [{ sqref: 'A2:A1000', formula: 'Lists!$A$2:$A$3' }],
    },
    { name: 'Lists', hidden: true, rows: [['List'], ['Yes'], ['No']] },
  ],
};

describe('writeXlsx', () => {
  it('reads back through readXlsxRows, by index and by name', async () => {
    const p = tmpFile(writeXlsx(book));
    expect(await collect(p)).toEqual([['a', 'b'], ['x < y & "z"', '1.5'], [], ['', 'tail']]);
    expect(await collect(p, { sheetIndex: 1 })).toEqual([['only'], ['row']]);
    expect(await collect(p, { sheetName: 'second SHEET' })).toEqual([['only'], ['row']]);
    expect(await collect(p, { sheetName: 'Lists' })).toEqual([['List'], ['Yes'], ['No']]);
  });

  it('lists sheets with visibility', async () => {
    expect(await listSheets(tmpFile(writeXlsx(book)))).toEqual([
      { name: 'First', hidden: false },
      { name: 'Second sheet', hidden: false },
      { name: 'Lists', hidden: true },
    ]);
  });

  it('is deterministic and a valid zip with the expected parts', async () => {
    const a = writeXlsx(book);
    expect(writeXlsx(book).equals(a)).toBe(true);
    const zip = await openZip(tmpFile(a));
    try {
      const names = [...zip.entries.keys()];
      expect(names).toEqual(
        expect.arrayContaining([
          '[content_types].xml',
          '_rels/.rels',
          'xl/workbook.xml',
          'xl/_rels/workbook.xml.rels',
          'xl/styles.xml',
          'xl/worksheets/sheet3.xml',
        ]),
      );
    } finally {
      await zip.close();
    }
  });

  it('keeps text that looks like a formula or contains control characters as text', async () => {
    const p = tmpFile(
      writeXlsx({ sheets: [{ name: 'S', rows: [['=A1+1', 'a\u0001b', ' lead']] }] }),
    );
    expect(await collect(p)).toEqual([['=A1+1', 'a\u0001b', ' lead']]);
  });

  it('rejects bad workbooks', () => {
    expect(() => writeXlsx({ sheets: [] })).toThrow();
    expect(() =>
      writeXlsx({
        sheets: [
          { name: 'A', rows: [] },
          { name: 'a', rows: [] },
        ],
      }),
    ).toThrow(/duplicate/i);
    expect(() => writeXlsx({ sheets: [{ name: 'A', rows: [], hidden: true }] })).toThrow(/visible/);
    expect(() => writeXlsx({ sheets: [{ name: 'a/b', rows: [] }] })).toThrow();
  });

  it('names columns', () => {
    expect([0, 25, 26, 27, 701, 702].map(columnLetters)).toEqual([
      'A',
      'Z',
      'AA',
      'AB',
      'ZZ',
      'AAA',
    ]);
  });
});

describe('sheet-by-name reading', () => {
  it('reports the sheets when the name is missing', async () => {
    const p = tmpFile(writeXlsx(book));
    await expect(collect(p, { sheetName: 'Nope' })).rejects.toThrow(
      /"First", "Second sheet", "Lists"/,
    );
  });

  it('still reads the first sheet by default', async () => {
    const p = writeTempXlsx([['x']]);
    dirs.push(join(p, '..'));
    expect(await collect(p)).toEqual([['x']]);
  });

  it('yields the cached value of formula cells', async () => {
    const sheetXml =
      '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      '<row r="1"><c r="A1"><f>1+2</f><v>3</v></c><c r="B1" t="str"><f>"a"&amp;"b"</f><v>ab</v></c>' +
      '<c r="C1"><f>SUM(A1:A2)</f></c></row></sheetData></worksheet>';
    const buf = buildXlsx([['x']], { sheetXml });
    const p = tmpFile(buf);
    expect(await collect(p)).toEqual([['3', 'ab']]);
  });

  it('handles a workbook without sheet names (falls back to position)', async () => {
    const p = tmpFile(
      buildZip([{ name: 'xl/worksheets/sheet1.xml', data: '<worksheet><sheetData/></worksheet>' }]),
    );
    expect(await collect(p)).toEqual([]);
  });
});
