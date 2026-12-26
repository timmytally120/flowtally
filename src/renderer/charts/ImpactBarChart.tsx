/**
 * Horizontal grouped bars per category (characterisation, damage, normalisation, weighting),
 * drawn in SVG. Colours come from CSS classes, geometry from attributes.
 */
import { formatNumber } from '../lib/format';
import { TEST_IDS } from '../../shared/testids';
import { ChartFrame } from './ChartFrame';
import './charts.css';
import { legendItems } from './Legend';
import { linearScale, niceTicks, relativeValues, seriesClass, wrapLabel } from './scale';
import { useWidth } from './useWidth';

export interface BarSeries {
  /** A result column (Analyze: `Total`, the product, inputs; Compare: one per product). */
  name: string;
  /** One value per category, in that category's unit. */
  values: number[];
}

export interface ImpactBarChartProps {
  /** Short id used in `data-testid="chart-<id>"`, e.g. `damage`. */
  id: string;
  title: string;
  categories: string[];
  /** Unit per category (shown in labels and tooltips); empty for normalisation. */
  units: string[];
  series: BarSeries[];
  /**
   * `relative`: each category scaled to its largest |value| = 100 % (the usual LCA view, since
   * categories have different units); `absolute`: one shared axis (normalisation, weighting).
   */
  mode: 'relative' | 'absolute';
  /** See `ChartFrame`. */
  fileLabel?: string;
  pictureNote?: string;
  busy?: boolean;
}

const AXIS_H = 22;
const GAP = 10;
const LINE_H = 14;
const UNIT_H = 13;

export function ImpactBarChart(props: ImpactBarChartProps) {
  const { id, title, categories, units, series, mode, fileLabel, pictureNote, busy } = props;
  const { ref, width } = useWidth<HTMLDivElement>();

  const labelW = Math.min(210, Math.max(110, width * 0.3));
  const chars = Math.max(10, Math.floor(labelW / 6.4));
  const plotL = labelW + 8;
  const plotR = Math.max(plotL + 60, width - 16);
  const barH = series.length > 4 ? 9 : series.length > 2 ? 12 : 16;
  const barsH = series.length * (barH + 2);
  // Each category's row fits its bars and its label block (up to 2 wrapped lines plus the unit).
  const labels = categories.map((c) => wrapLabel(c, chars, 2));
  const rows = categories.map((_, ci) => {
    const textH = (labels[ci]?.length ?? 1) * LINE_H + ((units[ci] ?? '') ? UNIT_H : 0);
    return Math.max(barsH, textH) + GAP;
  });
  const tops = rows.map((_, ci) => rows.slice(0, ci).reduce((t, h) => t + h, 0));
  const height = rows.reduce((t, h) => t + h, 0) + AXIS_H + 4;

  const raw = categories.map((_, ci) => series.map((s) => s.values[ci] ?? 0));
  const shown = mode === 'relative' ? relativeValues(raw) : raw;
  const flat = shown.flat();
  const lo = Math.min(0, ...flat);
  const hi = Math.max(0, ...flat);
  const ticks =
    mode === 'relative'
      ? {
          min: lo < 0 ? -100 : 0,
          max: 100,
          ticks: lo < 0 ? [-100, -50, 0, 50, 100] : [0, 25, 50, 75, 100],
        }
      : niceTicks(lo, hi);
  const x = linearScale(ticks.min, ticks.max, plotL, plotR);
  const x0 = x(0);
  const tickText = (v: number) => (mode === 'relative' ? `${v} %` : formatNumber(v, 3));

  return (
    <ChartFrame
      id={id}
      title={title}
      fileLabel={fileLabel}
      pictureNote={pictureNote}
      legend={series.length > 1 ? legendItems(series.map((s) => s.name)) : []}
      busy={busy}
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
            const top = tops[ci] ?? 0;
            const rowH = rows[ci] ?? 0;
            const unit = units[ci] ?? '';
            const lines = labels[ci] ?? [cat];
            const blockH = lines.length * LINE_H + (unit ? UNIT_H : 0);
            // Baseline of the first label line, so the label block is centred in the row.
            const first = top + (rowH - blockH) / 2 + LINE_H - 3;
            const barsTop = top + (rowH - barsH) / 2;
            return (
              <g key={`${ci}-${cat}`} data-testid={TEST_IDS.chartCategory}>
                <title>{unit ? `${cat} (${unit})` : cat}</title>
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
                {series.map((s, si) => {
                  const v = shown[ci]?.[si] ?? 0;
                  const orig = raw[ci]?.[si] ?? 0;
                  const y = barsTop + si * (barH + 2);
                  const xv = x(v);
                  const tip =
                    mode === 'relative'
                      ? `${s.name}: ${formatNumber(orig)}${unit ? ` ${unit}` : ''} (${formatNumber(v, 3)} %)`
                      : `${s.name}: ${formatNumber(orig)}${unit ? ` ${unit}` : ''}`;
                  return (
                    <rect
                      key={si}
                      data-testid={TEST_IDS.chartBar}
                      className={`chart-bar ${seriesClass(si)}`}
                      x={Math.min(x0, xv)}
                      y={y}
                      width={Math.max(Math.abs(xv - x0), v === 0 ? 0 : 1)}
                      height={barH}
                      rx={2}
                    >
                      <title>{tip}</title>
                    </rect>
                  );
                })}
              </g>
            );
          })}
        </svg>
      </div>
    </ChartFrame>
  );
}
