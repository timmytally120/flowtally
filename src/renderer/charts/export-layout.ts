/**
 * Places everything around a chart in its picture: title, note, legend and the line that
 * says what was calculated. Pure: the caller measures text, so this needs no DOM.
 */

/** A legend entry: a colour swatch, or the Total marker's line. */
export interface LegendItem {
  readonly name: string;
  readonly className: string;
  readonly total?: boolean;
}

export interface PictureContent {
  readonly title: string;
  readonly notes: readonly string[];
  readonly legend: readonly LegendItem[];
  readonly details: string;
  /** The drawn chart's size. */
  readonly width: number;
  readonly height: number;
}

/** Text styles of the picture, defined in charts.css. */
export type TextClass =
  'chart-export-title' | 'chart-export-note' | 'chart-export-legend' | 'chart-export-details';

export interface PlacedText {
  readonly text: string;
  readonly className: TextClass;
  readonly x: number;
  /** The baseline. */
  readonly y: number;
}

export interface PlacedBox {
  readonly className: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PictureLayout {
  readonly width: number;
  readonly height: number;
  readonly chart: { readonly x: number; readonly y: number };
  readonly texts: readonly PlacedText[];
  readonly boxes: readonly PlacedBox[];
}

export type Measure = (text: string, className: TextClass) => number;

const PAD = 16;
const MIN_CONTENT = 480;
const TITLE_LINE = 20;
const LINE = 16;
const LEGEND_LINE = 18;
const LEGEND_GAP = 14;
const SWATCH = 10;
const SWATCH_GAP = 6;
const BLOCK_GAP = 8;

/** Word wrap by measured width; a word wider than a line is cut into pieces. */
export function wrapText(text: string, maxWidth: number, measure: (t: string) => number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line === '' ? word : `${line} ${word}`;
    if (measure(next) <= maxWidth) {
      line = next;
      continue;
    }
    if (line !== '') lines.push(line);
    line = '';
    for (const char of word) {
      if (line !== '' && measure(line + char) > maxWidth) {
        lines.push(line);
        line = '';
      }
      line += char;
    }
  }
  if (line !== '') lines.push(line);
  return lines;
}

export function layoutPicture(c: PictureContent, measure: Measure): PictureLayout {
  const content = Math.max(MIN_CONTENT, Math.ceil(c.width));
  const texts: PlacedText[] = [];
  const boxes: PlacedBox[] = [];
  let y = PAD;
  const paragraph = (text: string, className: TextClass, lineHeight: number) => {
    for (const line of wrapText(text, content, (t) => measure(t, className))) {
      texts.push({ text: line, className, x: PAD, y: y + lineHeight - 5 });
      y += lineHeight;
    }
  };

  paragraph(c.title, 'chart-export-title', TITLE_LINE);
  for (const note of c.notes) paragraph(note, 'chart-export-note', LINE);
  y += BLOCK_GAP;
  const chart = { x: PAD, y };
  y += Math.ceil(c.height);

  if (c.legend.length > 0) {
    y += BLOCK_GAP;
    const textMax = content - SWATCH - SWATCH_GAP;
    let x = 0;
    for (const item of c.legend) {
      const lines = wrapText(item.name, textMax, (t) => measure(t, 'chart-export-legend'));
      const w =
        SWATCH +
        SWATCH_GAP +
        Math.max(0, ...lines.map((line) => measure(line, 'chart-export-legend')));
      if (x > 0 && x + w > content) {
        x = 0;
        y += LEGEND_LINE;
      }
      boxes.push(
        item.total
          ? { className: item.className, x: PAD + x + 4, y: y + 3, width: 3, height: 12 }
          : { className: item.className, x: PAD + x, y: y + 4, width: SWATCH, height: SWATCH },
      );
      lines.forEach((line, i) => {
        if (i > 0) y += LEGEND_LINE;
        texts.push({
          text: line,
          className: 'chart-export-legend',
          x: PAD + x + SWATCH + SWATCH_GAP,
          y: y + 13,
        });
      });
      // A name of several lines fills the row, so the next entry starts a new one.
      x = lines.length > 1 ? content : x + w + LEGEND_GAP;
    }
    y += LEGEND_LINE;
  }
  if (c.details !== '') {
    y += BLOCK_GAP;
    paragraph(c.details, 'chart-export-details', LINE);
  }
  return { width: content + 2 * PAD, height: y + PAD, chart, texts, boxes };
}

/** Twice the size on screen, so the picture stays sharp in print. */
const PNG_SCALE = 2;
const MAX_SIDE = 16_000;
const MAX_PIXELS = 40_000_000;

/** The PNG's scale: double, or less when a picture (a large network) would become too big. */
export function pngScale(width: number, height: number): number {
  return Math.min(
    PNG_SCALE,
    MAX_SIDE / width,
    MAX_SIDE / height,
    Math.sqrt(MAX_PIXELS / (width * height)),
  );
}

/** Drops what XML can't hold: control characters and halves of a cut surrogate pair. */
export function xmlSafe(text: string): string {
  return text.replace(/(?![\t\n\r])\p{Cc}|\p{Cs}|[\uFFFE\uFFFF]/gu, '');
}
