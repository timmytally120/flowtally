/** Pure chart math: scales, ticks, relative normalisation, stack offsets and label fitting. */

export interface Ticks {
  ticks: number[];
  min: number;
  max: number;
}

function niceStep(raw: number): number {
  const exp = Math.floor(Math.log10(raw));
  const f = raw / 10 ** exp;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
  return nice * 10 ** exp;
}

/** Round-number ticks covering [min, max]; zero is always inside the range. */
export function niceTicks(min: number, max: number, target = 5): Ticks {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi === lo) {
    return { ticks: [0, 1], min: 0, max: 1 };
  }
  const step = niceStep((hi - lo) / Math.max(1, target));
  const start = Math.floor(lo / step + 1e-9) * step;
  const end = Math.ceil(hi / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let i = 0; start + i * step <= end + step * 1e-9; i++) {
    ticks.push(Number((start + i * step).toPrecision(12)));
  }
  return { ticks, min: ticks[0] ?? 0, max: ticks[ticks.length - 1] ?? 1 };
}

/** Maps a domain value to a pixel position. */
export function linearScale(
  domainMin: number,
  domainMax: number,
  rangeStart: number,
  rangeEnd: number,
): (v: number) => number {
  const span = domainMax - domainMin || 1;
  return (v) => rangeStart + ((v - domainMin) / span) * (rangeEnd - rangeStart);
}

/**
 * Relative mode: `values[category][series]` scaled so each category's largest |value| is 100.
 * A category that is all zero stays zero.
 */
export function relativeValues(values: number[][]): number[][] {
  return values.map((row) => {
    const m = row.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
    return row.map((v) => (m > 0 ? (v / m) * 100 : 0));
  });
}

export interface ShareStack {
  /** Each segment in % of the category's larger side. */
  values: number[];
  /** `side`: the larger of the positive and negative stacks is 100 %; `none`: every segment is 0. */
  scale: 'side' | 'none';
}

/**
 * Analyze characterisation and damage charts: each category is scaled so that its larger side, the
 * sum of the positive segments or of the credits, is 100 %. With an avoided product the credit can
 * be the -100 % side, and the positive parts then stay below 100 %. The Total plays no part in the
 * scale.
 */
export function shareOfLargerSide(segments: readonly number[]): ShareStack {
  const { top, bottom } = stackOffsets([...segments]);
  const m = Math.max(top, -bottom);
  if (!(m > 0) || !Number.isFinite(m)) return { values: segments.map(() => 0), scale: 'none' };
  return { values: segments.map((v) => (v / m) * 100), scale: 'side' };
}

export interface GroupedSeries {
  names: string[];
  /** `values[category][series]`, the kept series in their original order, then `Other`. */
  values: number[][];
  /** True when the last series is the folded "Other". */
  other: boolean;
}

/**
 * Keeps at most `max` series. With more, the `max - 1` series with the largest share of any
 * category (|value| / sum of |values|, so units don't matter) stay in their original order, and the
 * rest are summed into one `otherName` series, so the palette never repeats a colour.
 */
export function groupSeries(
  names: readonly string[],
  values: readonly (readonly number[])[],
  max = 8,
  otherName = 'Other',
): GroupedSeries {
  if (names.length <= max) {
    return { names: [...names], values: values.map((r) => [...r]), other: false };
  }
  const weight = names.map((_, si) =>
    values.reduce((w, row) => {
      const gross = row.reduce((a, v) => a + Math.abs(v), 0);
      return gross > 0 ? Math.max(w, Math.abs(row[si] ?? 0) / gross) : w;
    }, 0),
  );
  const keep = new Set(
    names
      .map((_, i) => i)
      .sort((a, b) => (weight[b] ?? 0) - (weight[a] ?? 0) || a - b)
      .slice(0, max - 1),
  );
  const kept = names.map((_, i) => i).filter((i) => keep.has(i));
  return {
    names: [...kept.map((i) => names[i] ?? ''), otherName],
    values: values.map((row) => [
      ...kept.map((i) => row[i] ?? 0),
      row.reduce((a, v, i) => (keep.has(i) ? a : a + v), 0),
    ]),
    other: true,
  };
}

export interface StackSegment {
  start: number;
  end: number;
}

export interface StackColumn {
  segments: StackSegment[];
  /** Sum of all segments (the total marker). */
  total: number;
  /** Extent of the positive and negative stacks. */
  top: number;
  bottom: number;
}

/** Positive values stack up from 0, negative ones down from 0, in segment order. */
export function stackOffsets(segmentValues: number[]): StackColumn {
  let pos = 0;
  let neg = 0;
  const segments = segmentValues.map((v) => {
    if (v >= 0) {
      const s = { start: pos, end: pos + v };
      pos += v;
      return s;
    }
    const s = { start: neg, end: neg + v };
    neg += v;
    return s;
  });
  return { segments, total: pos + neg, top: pos, bottom: neg };
}

/** Shortens text to `maxChars` with an ellipsis. */
export function ellipsize(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/** Greedy word wrap into at most `maxLines` lines; the last line is ellipsized. */
export function wrapLabel(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  let i = 0;
  for (; i < words.length; i++) {
    const w = words[i] as string;
    const next = cur === '' ? w : `${cur} ${w}`;
    if (next.length <= maxChars || cur === '') {
      cur = next;
    } else {
      if (lines.length === maxLines - 1) break;
      lines.push(cur);
      cur = w;
    }
  }
  if (i < words.length) cur = [cur, ...words.slice(i)].join(' ');
  lines.push(ellipsize(cur, maxChars));
  return lines;
}

/** Palette class for the series/segment at `index` (8 colours, then repeating). */
export function seriesClass(index: number): string {
  return `chart-s${(index % 8) + 1}`;
}
