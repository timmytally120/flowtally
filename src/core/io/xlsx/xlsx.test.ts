import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildXlsx, writeTempXlsx } from '../../../../test/helpers/xlsx-builder';
import type { BuildOptions, SheetRows } from '../../../../test/helpers/xlsx-builder';
import { EXCEL_MAX_ROWS } from '../row';
import type { Row } from '../row';
import { readXlsxRows } from './index';
import type { XlsxOptions } from './index';

const temps: string[] = [];

function tmp(rows: SheetRows, opts?: BuildOptions): string {
  const p = writeTempXlsx(rows, opts);
  temps.push(dirname(p));
  return p;
}

async function collect(path: string, opts?: XlsxOptions): Promise<Row[]> {
  const out: Row[] = [];
  for await (const r of readXlsxRows(path, opts)) out.push(r);
  return out;
}

afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sheetXml = (body: string) =>
  `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;

describe('readXlsxRows', () => {
  const sample = [
    ['Name', 'Unit', 'Amount'],
    ['Water', 'kg', 1.5],
    ['Heat', 'MJ', 2],
  ];

  it.each([
    ['shared strings', {}],
    ['inline strings', { inlineStrings: true }],
    ['plain t="str"', { sharedStrings: false }],
    ['stored entries', { stored: true }],
  ] as [string, BuildOptions][])('reads %s', async (_n, opts) => {
    expect(await collect(tmp(sample, opts))).toEqual([
      ['Name', 'Unit', 'Amount'],
      ['Water', 'kg', '1.5'],
      ['Heat', 'MJ', '2'],
    ]);
  });

  it('yields [] for absent rows so numbering is exact', async () => {
    const rows = new Map<number, (string | number | null)[]>([
      [2, ['a']],
      [5, ['b']],
    ]);
    expect(await collect(tmp(rows))).toEqual([[], ['a'], [], [], ['b']]);
  });

  it('fills column gaps and trims trailing empties', async () => {
    const rows = [
      ['a', null, null, 'd', null],
      [null, 'b'],
      [null, null],
      ['x', ''],
    ];
    expect(await collect(tmp(rows))).toEqual([['a', '', '', 'd'], ['', 'b'], [], ['x']]);
  });

  it('places cells by column letters, including AA', async () => {
    const xml = sheetXml('<row r="1"><c r="AA1" t="str"><v>z</v></c></row>');
    const [row] = await collect(tmp([], { sheetXml: xml }));
    expect(row).toHaveLength(27);
    expect(row?.[26]).toBe('z');
    expect(row?.slice(0, 26).every((c) => c === '')).toBe(true);
  });

  it('takes the next column for cells without r and handles empty cells and rows', async () => {
    const xml = sheetXml(
      '<row r="1"><c t="str"><v>a</v></c><c/><c t="str"><v>c</v></c></row><row r="2"/><row><c t="str"><v>x</v></c></row>',
    );
    expect(await collect(tmp([], { sheetXml: xml }))).toEqual([['a', '', 'c'], [], ['x']]);
  });

  it('keeps numbers, booleans and errors verbatim and ignores formulas', async () => {
    const xml = sheetXml(
      '<row r="1"><c r="A1"><v>1E-9</v></c><c r="B1" t="n"><v>46306</v></c><c r="C1"><v>0.662847037037</v></c>' +
        '<c r="D1" t="b"><v>1</v></c><c r="E1" t="e"><v>#DIV/0!</v></c><c r="F1"><f>A1*2</f><v>2E-9</v></c></row>',
    );
    expect(await collect(tmp([], { sheetXml: xml }))).toEqual([
      ['1E-9', '46306', '0.662847037037', '1', '#DIV/0!', '2E-9'],
    ]);
  });

  it('decodes entities and _x escapes and keeps newlines and spaces', async () => {
    const xml = sheetXml(
      '<row r="1"><c r="A1" t="inlineStr"><is><t xml:space="preserve"> a &amp; b &lt;c&gt; &quot;d&quot; &apos;e&apos; &#65;&#x42; x_x000D_y_x005F_x000D_z\nq </t></is></c></row>',
    );
    expect(await collect(tmp([], { sheetXml: xml }))).toEqual([
      [` a & b <c> "d" 'e' AB x\ry_x000D_z\nq `],
    ]);
  });

  it('decodes entities in shared strings and joins rich-text runs, skipping phonetics', async () => {
    const sst =
      '<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<si><t>R&amp;D</t></si><si><r><t>CO</t></r><r><rPr><b/></rPr><t>2</t></r><rPh sb="0" eb="1"><t>ignored</t></rPh></si><si/>' +
      '</sst>';
    const xml = sheetXml(
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c>' +
        '<c r="D1" t="inlineStr"><is><r><t>in</t></r><r><t>line</t></r><rPh><t>no</t></rPh></is></c></row>',
    );
    expect(await collect(tmp([], { sheetXml: xml, sharedStringsXml: sst }))).toEqual([
      ['R&D', 'CO2', '', 'inline'],
    ]);
  });

  it.each([{ stored: true }, {}] as BuildOptions[])(
    'survives multi-byte UTF-8 split across small chunks (%o)',
    async (opts) => {
      const text = 'µg é → 日本語 😀 ';
      const rows: string[][] = [];
      for (let i = 0; i < 200; i++) rows.push([text.repeat(3) + i, text]);
      for (const mode of [{}, { inlineStrings: true }, { sharedStrings: false }]) {
        const path = tmp(rows, { ...opts, ...mode });
        for (const highWaterMark of [64, 67, 101]) {
          expect(await collect(path, { highWaterMark })).toEqual(rows);
        }
      }
    },
  );

  it('splits tags and entities across chunks', async () => {
    const rows = Array.from({ length: 300 }, (_, i) => [`a&b<${i}>`, i, `r${i}`]);
    const expected = rows.map((r) => r.map(String));
    expect(await collect(tmp(rows), { highWaterMark: 64 })).toEqual(expected);
  });

  it('rejects a non-zip file', async () => {
    const p = tmp([]);
    writeFileSync(p, 'this is definitely not a zip file, just text '.repeat(10));
    await expect(collect(p)).rejects.toThrow(/zip/i);
    writeFileSync(p, 'tiny');
    await expect(collect(p)).rejects.toThrow(/zip/i);
  });

  it('rejects a corrupt deflate stream', async () => {
    const buf = buildXlsx([['a', 'b', 'c']], { sharedStrings: false });
    // Corrupt the deflated sheet data (starts after the first three small entries' headers).
    const at = buf.indexOf('xl/worksheets/sheet1.xml') + 'xl/worksheets/sheet1.xml'.length;
    for (let i = 0; i < 8; i++) buf[at + i] = 0xff;
    const p = tmp([]);
    writeFileSync(p, buf);
    await expect(collect(p)).rejects.toThrow();
  });

  it('rejects a missing sheet index', async () => {
    await expect(collect(tmp([['a']]), { sheetIndex: 3 })).rejects.toThrow(/sheet/i);
  });

  it('releases the file on early break', async () => {
    const rows = Array.from({ length: 5000 }, (_, i) => [`row ${i}`, i]);
    const p = tmp(rows);
    let n = 0;
    for await (const row of readXlsxRows(p, { highWaterMark: 64 })) {
      expect(row).toBeDefined();
      if (++n === 3) break;
    }
    expect(n).toBe(3);
    rmSync(dirname(p), { recursive: true });
    expect(existsSync(p)).toBe(false);
  });

  it('yields exactly 1,048,576 rows when the last row is Excel max', async () => {
    const rows = new Map<number, (string | number | null)[]>([
      [1, ['first']],
      [2, ['second']],
      [EXCEL_MAX_ROWS, ['last']],
    ]);
    let n = 0;
    let last: Row | undefined;
    let second: Row | undefined;
    for await (const r of readXlsxRows(tmp(rows))) {
      n++;
      if (n === 2) second = r;
      last = r;
    }
    expect(n).toBe(EXCEL_MAX_ROWS);
    expect(second).toEqual(['second']);
    expect(last).toEqual(['last']);
  });
});
