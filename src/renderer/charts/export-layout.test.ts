import { describe, expect, it } from 'vitest';
import {
  layoutPicture,
  pngScale,
  wrapText,
  xmlSafe,
  type LegendItem,
  type PictureContent,
} from './export-layout';

/** Every character is 6 px wide. */
const measure = (t: string) => t.length * 6;
const item = (name: string): LegendItem => ({ name, className: 'chart-s1' });
const content = (o: Partial<PictureContent> = {}): PictureContent => ({
  title: 'Damage assessment',
  notes: [],
  legend: [],
  details: '',
  width: 600,
  height: 200,
  ...o,
});
const rightEdge = (l: ReturnType<typeof layoutPicture>) =>
  Math.max(...l.texts.map((t) => t.x + measure(t.text)));

describe('wrapText', () => {
  it('breaks between words, and inside a word wider than a line', () => {
    expect(wrapText('aa bb cc', 30, measure)).toEqual(['aa bb', 'cc']);
    expect(wrapText('a bbbbbbbb c', 30, measure)).toEqual(['a', 'bbbbb', 'bbb c']);
    expect(wrapText('  ', 30, measure)).toEqual([]);
  });
});

describe('layoutPicture', () => {
  it('puts title, notes, chart, legend and details below each other', () => {
    const l = layoutPicture(
      content({ notes: ['Note'], legend: [item('Steel')], details: 'Analyze 1 kg Steel' }),
      measure,
    );
    expect(l.texts.map((t) => t.text)).toEqual([
      'Damage assessment',
      'Note',
      'Steel',
      'Analyze 1 kg Steel',
    ]);
    const [title, note, steel, details] = l.texts.map((t) => t.y);
    expect(title).toBeLessThan(note!);
    expect(note).toBeLessThan(l.chart.y);
    expect(steel).toBeGreaterThan(l.chart.y + 200);
    expect(details).toBeGreaterThan(steel!);
    expect(l.height).toBeGreaterThan(details!);
    expect(l.width).toBe(600 + 32);
  });

  it('leaves out what a chart does not have', () => {
    const l = layoutPicture(content(), measure);
    expect(l.texts).toHaveLength(1);
    expect(l.boxes).toHaveLength(0);
    expect(l.height).toBeLessThan(l.chart.y + 200 + 32);
  });

  it('keeps every legend entry inside the picture, without overlap', () => {
    const names = Array.from({ length: 9 }, (_, i) => `Process number ${i}, at plant`);
    const l = layoutPicture(content({ legend: names.map(item) }), measure);
    const entries = l.texts.slice(1);
    expect(entries.map((t) => t.text)).toEqual(names);
    expect(l.boxes).toHaveLength(9);
    expect(rightEdge(l)).toBeLessThanOrEqual(l.width - 16);
    entries.forEach((a, i) => {
      const next = entries[i + 1];
      if (next && next.y === a.y) expect(next.x).toBeGreaterThan(a.x + measure(a.text));
    });
    expect(new Set(entries.map((t) => t.y)).size).toBeGreaterThan(1);
  });

  it('wraps long titles, details and legend names', () => {
    const long = 'Electricity, medium voltage, production mix '.repeat(5).trim();
    const l = layoutPicture(
      content({ title: long, details: long, legend: [item(long), item('Steel')] }),
      measure,
    );
    expect(rightEdge(l)).toBeLessThanOrEqual(l.width - 16);
    const words = l.texts.map((t) => t.text).join(' ');
    expect(words).toBe(`${long} ${long} Steel ${long}`);
    // The entry after a wrapped one starts on its own row.
    const steel = l.texts.find((t) => t.text === 'Steel');
    expect(l.texts.filter((t) => t.y === steel?.y)).toHaveLength(1);
    expect(l.boxes).toHaveLength(2);
  });

  it('gives a small chart, such as a network of one box, room for its text', () => {
    expect(layoutPicture(content({ width: 100 }), measure).width).toBe(480 + 32);
  });

  it('draws the Total marker as a line', () => {
    const l = layoutPicture(
      content({ legend: [{ name: 'Total', className: 'chart-swatch-total', total: true }] }),
      measure,
    );
    expect(l.boxes[0]).toMatchObject({ className: 'chart-swatch-total', width: 3, height: 12 });
  });
});

describe('pngScale', () => {
  it('doubles an ordinary chart', () => {
    expect(pngScale(1100, 600)).toBe(2);
  });

  it('keeps a very large network within what a picture can hold', () => {
    for (const [w, h] of [
      [30_000, 500],
      [500, 30_000],
      [12_000, 12_000],
    ] as const) {
      const s = pngScale(w, h);
      expect(s).toBeLessThan(1);
      expect(Math.max(w, h) * s).toBeLessThanOrEqual(16_000 + 1e-6);
      expect(w * h * s * s).toBeLessThanOrEqual(40_000_000 + 1);
    }
  });
});

describe('xmlSafe', () => {
  it('drops only what XML cannot hold', () => {
    expect(xmlSafe('a\u0007b\tc\nd €😀 é')).toBe('ab\tc\nd €😀 é');
    expect(xmlSafe('cut \ud83d…')).toBe('cut …');
  });
});
