/**
 * Analyze impact charts: one horizontal stacked bar per category, a segment per result column other
 * than the Total (the product's own column, then one per input). `share` (characterisation, damage:
 * categories have different units) scales each category so its larger side is 100 % and draws no
 * Total;
 * `absolute` draws values on one axis with a Total marker (normalisation,
 * weighting). Credits (avoided products) stack below 0.
 */
import { formatNumber } from '../lib/format';
import { TEST_IDS } from '../../shared/testids';
import { ChartFrame } from './ChartFrame';
import './charts.css';
import { legendItems } from './Legend';
import {
  groupSeries,
  linearScale,
  niceTicks,
  seriesClass,
  shareOfLargerSide,
  stackOffsets,
  wrapLabel,
} from './scale';
import { useWidth } from './useWidth';

export interface ImpactStackChartProps {
  /** Short id used in `data-testid="chart-<id>"`, e.g. `damage`. */
  id: string;
  title: string;
  categories: string[];
  /** Unit per category (labels and tooltips); empty for normalisation. */
  units: string[];
  /** The Total per category. */
  totals: number[];
  /** One segment per column; `values[c]` belongs to category c. They sum to the Total. */
  segments: { name: string; values: number[] }[];
  mode: 'share' | 'absolute';
}

const AXIS_H = 22;
const GAP = 10;
const LINE_H = 14;
const UNIT_H = 13;
const BAR_H = 18;
const MAX_SERIES = 8;
const OTHER = 'Other columns';
const SHARE_NOTE =
  'Each category is scaled so that its larger side (the sum of the contributions, or of the credits) is 100 %. Credits from avoided products are below 0.';

export function ImpactStackChart(props: ImpactStackChartProps) {
  const { id, title, categories, units, totals, segments, mode } = props;
  const { ref, width } = useWidth<HTMLDivElement>();

  const labelW = Math.min(210, Math.max(110, width * 0.3));
  const chars = Math.max(10, Math.floor(labelW / 6.4));
  const plotL = labelW + 8;
  const plotR = Math.max(plotL + 60, width - 16);
  const labels = categories.map((c) => wrapLabel(c, chars, 2));
  const rows = categories.map((_, ci) => {
    const textH = (labels[ci]?.length ?? 1) * LINE_H + ((units[ci] ?? '') ? UNIT_H : 0);
    return Math.max(BAR_H + 6, textH) + GAP;
  });
  const tops = rows.map((_, ci) => rows.slice(0, ci).reduce((t, h) => t + h, 0));
  const height = rows.reduce((t, h) => t + h, 0) + AXIS_H + 4;

  // Columns beyond the palette fold into "Other columns", so no colour repeats.
  const grouped = groupSeries(
    segments.map((s) => s.name),
    categories.map((_, ci) => segments.map((s) => s.values[ci] ?? 0)),
    MAX_SERIES,
    OTHER,
  );
  const cats = categories.map((_, ci) => {
    const raw = grouped.values[ci] ?? [];
    const total = totals[ci] ?? 0;
    const share = shareOfLargerSide(raw);
    const shown = mode === 'share' ? share.values : raw;
    // Only the absolute charts mark the Total: in a share chart it would always be the bar's end.
    const marker = mode === 'absolute' ? total : undefined;
    return { raw, total, share, marker, stack: stackOffsets(shown) };
  });
  const lo = Math.min(0, ...cats.map((c) => Math.min(c.stack.bottom, c.marker ?? 0)));
  const hi = Math.max(0, ...cats.map((c) => Math.max(c.stack.top, c.marker ?? 0)));
  const ticks = niceTicks(lo, hi);
  const x = linearScale(ticks.min, ticks.max, plotL, plotR);
  const x0 = x(0);
  const tickText = (v: number) => (mode === 'share' ? `${v} %` : formatNumber(v, 3));
  const segClass = (si: number) =>
    grouped.other && si === grouped.names.length - 1 ? 'chart-other' : seriesClass(si);

  return (
    <ChartFrame
      id={id}
      title={title}
      note={mode === 'share' ? SHARE_NOTE : undefined}
      legend={legendItems(grouped.names, {
        classes: grouped.names.map((_, si) => segClass(si)),
        totalMarker: mode === 'absolute',
      })}
    >
      <div ref={ref}>
        <svg
          className="chart-svg"
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={title}
        >
          {ticks.ticks.map((t) => (
            <g key={t}>
              <line className="chart-grid" x1={x(t)} x2={x(t)} y1={0} y2={height - AXIS_H} />
              <text className="chart-tick" x={x(t)} y={height - 6} textAnchor="middle">
                {tickText(t)}
              </text>
            </g>
          ))}
          <line className="chart-zero" x1={x0} x2={x0} y1={0} y2={height - AXIS_H} />
          {categories.map((cat, ci) => {
            const c = cats[ci];
            if (!c) return null;
            const top = tops[ci] ?? 0;
            const rowH = rows[ci] ?? 0;
            const unit = units[ci] ?? '';
            const u = unit ? ` ${unit}` : '';
            const lines = labels[ci] ?? [cat];
            const blockH = lines.length * LINE_H + (unit ? UNIT_H : 0);
            const first = top + (rowH - blockH) / 2 + LINE_H - 3;
            const barTop = top + (rowH - BAR_H) / 2;
            return (
              <g key={`${ci}-${cat}`} data-testid={TEST_IDS.chartCategory}>
                <title>
                  {`${cat}${unit ? ` (${unit})` : ''}: Total ${formatNumber(c.total)}${u}`}
                </title>
                <text className="chart-label" x={labelW} y={first} textAnchor="end">
                  {lines.map((l, li) => (
                    <tspan key={li} x={labelW} y={first + li * LINE_H}>
                      {l}
                    </tspan>
                  ))}
                </text>
                {unit && (
                  <text
                    className="chart-unit"
                    x={labelW}
                    y={first + lines.length * LINE_H - 1}
                    textAnchor="end"
                  >
                    {unit}
                  </text>
                )}
                {c.stack.segments.map((seg, si) => {
                  const a = x(seg.start);
                  const b = x(seg.end);
                  const v = c.raw[si] ?? 0;
                  const pct =
                    mode === 'share' && c.share.scale === 'side' ? c.share.values[si] : undefined;
                  const name = grouped.names[si] ?? '';
                  const tip = `${name}: ${formatNumber(v)}${u}${
                    pct !== undefined ? ` (${formatNumber(pct, 3)} % of the larger side)` : ''
                  }`;
                  return (
                    <rect
                      key={si}
                      data-testid={TEST_IDS.chartBar}
                      className={`chart-seg ${segClass(si)}`}
                      x={Math.min(a, b)}
                      y={barTop}
                      width={Math.abs(b - a)}
                      height={BAR_H}
                    >
                      <title>{tip}</title>
                    </rect>
                  );
                })}
                {c.marker !== undefined && (
                  <line
                    className="chart-total-mark"
                    data-testid={TEST_IDS.chartTotal}
                    x1={x(c.marker)}
                    x2={x(c.marker)}
                    y1={barTop - 4}
                    y2={barTop + BAR_H + 4}
                  >
                    <title>{`Total: ${formatNumber(c.total)}${u}`}</title>
                  </line>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </ChartFrame>
  );
}
