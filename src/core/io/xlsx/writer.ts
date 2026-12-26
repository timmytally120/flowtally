import { buildZip } from '../zip';
import type { ZipItem } from '../zip';

/** A cell value; `null` leaves the cell empty. Strings are always written as text, never as formulas. */
export type XlsxCell = string | number | null;

/** A list drop-down on a range, e.g. `{ sqref: 'B2:B1000', formula: 'Lists!$A$2:$A$8' }`. */
export interface ListValidation {
  readonly sqref: string;
  readonly formula: string;
}

export interface SheetSpec {
  readonly name: string;
  /** Row 1 first; each row is column A first. */
  readonly rows: readonly (readonly XlsxCell[])[];
  readonly hidden?: boolean;
  /** Width in characters per column, column A first. */
  readonly columnWidths?: readonly number[];
  /** Bold font on row 1. */
  readonly boldHeader?: boolean;
  /** Freeze row 1 so it stays visible when scrolling. */
  readonly freezeHeader?: boolean;
  readonly validations?: readonly ListValidation[];
}

export interface WorkbookSpec {
  readonly sheets: readonly SheetSpec[];
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

function esc(s: string): string {
  return (
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      // Control characters are not allowed in XML 1.0; OOXML escapes them as _xHHHH_.
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, (c) => {
        return `_x${c.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()}_`;
      })
  );
}

/** Zero-based column index to letters: 0 gives `A`, 27 gives `AB`. */
export function columnLetters(index: number): string {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function sheetXml(sheet: SheetSpec): string {
  const parts: string[] = [`${XML_HEAD}<worksheet xmlns="${NS_MAIN}">`];
  if (sheet.freezeHeader === true) {
    parts.push(
      '<sheetViews><sheetView workbookViewId="0">' +
        '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
        '<selection pane="bottomLeft"/></sheetView></sheetViews>',
    );
  }
  const widths = sheet.columnWidths ?? [];
  if (widths.length > 0) {
    parts.push('<cols>');
    widths.forEach((w, i) => {
      parts.push(`<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`);
    });
    parts.push('</cols>');
  }
  parts.push('<sheetData>');
  sheet.rows.forEach((row, r) => {
    const cells: string[] = [];
    const style = r === 0 && sheet.boldHeader === true ? ' s="1"' : '';
    row.forEach((cell, c) => {
      if (cell === null || cell === '') return;
      const ref = `${columnLetters(c)}${r + 1}`;
      if (typeof cell === 'number') {
        if (Number.isFinite(cell)) cells.push(`<c r="${ref}"${style}><v>${cell}</v></c>`);
      } else {
        cells.push(
          `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${esc(cell)}</t></is></c>`,
        );
      }
    });
    if (cells.length > 0) parts.push(`<row r="${r + 1}">${cells.join('')}</row>`);
  });
  parts.push('</sheetData>');
  const validations = sheet.validations ?? [];
  if (validations.length > 0) {
    parts.push(`<dataValidations count="${validations.length}">`);
    for (const v of validations) {
      parts.push(
        `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${esc(v.sqref)}">` +
          `<formula1>${esc(v.formula)}</formula1></dataValidation>`,
      );
    }
    parts.push('</dataValidations>');
  }
  parts.push('</worksheet>');
  return parts.join('');
}

const STYLES_XML =
  `${XML_HEAD}<styleSheet xmlns="${NS_MAIN}">` +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>' +
  '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill>' +
  '<fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>';

const CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

/**
 * Writes a minimal, valid `.xlsx` package in memory. Strings are inline, so the output is
 * deterministic: no timestamps, fixed zip dates, entries in a fixed order.
 */
export function writeXlsx(book: WorkbookSpec): Buffer {
  if (book.sheets.length === 0) throw new Error('A workbook needs at least one sheet');
  const names = new Set<string>();
  for (const s of book.sheets) {
    const key = s.name.toLowerCase();
    if (s.name === '' || s.name.length > 31 || /[\\/?*[\]:]/.test(s.name) || names.has(key)) {
      throw new Error(`Invalid or duplicate sheet name "${s.name}"`);
    }
    names.add(key);
  }
  const first = book.sheets.findIndex((s) => s.hidden !== true);
  if (first < 0) throw new Error('A workbook needs at least one visible sheet');

  const items: ZipItem[] = [
    {
      name: '[Content_Types].xml',
      data:
        `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        `<Override PartName="/xl/workbook.xml" ContentType="${CT}.sheet.main+xml"/>` +
        `<Override PartName="/xl/styles.xml" ContentType="${CT}.styles+xml"/>` +
        book.sheets
          .map(
            (_s, i) =>
              `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${CT}.worksheet+xml"/>`,
          )
          .join('') +
        '</Types>',
    },
    {
      name: '_rels/.rels',
      data:
        `${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}">` +
        `<Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/>` +
        '</Relationships>',
    },
    {
      name: 'xl/workbook.xml',
      data:
        `${XML_HEAD}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
        `<bookViews><workbookView activeTab="${first}" firstSheet="${first}"/></bookViews><sheets>` +
        book.sheets
          .map(
            (s, i) =>
              `<sheet name="${esc(s.name)}" sheetId="${i + 1}"${s.hidden === true ? ' state="hidden"' : ''} r:id="rId${i + 1}"/>`,
          )
          .join('') +
        '</sheets></workbook>',
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data:
        `${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}">` +
        book.sheets
          .map(
            (_s, i) =>
              `<Relationship Id="rId${i + 1}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
          )
          .join('') +
        `<Relationship Id="rId${book.sheets.length + 1}" Type="${NS_REL}/styles" Target="styles.xml"/>` +
        '</Relationships>',
    },
    { name: 'xl/styles.xml', data: STYLES_XML },
    ...book.sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s) })),
  ];
  return buildZip(items);
}
