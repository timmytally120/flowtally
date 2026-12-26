/**
 * One stacked bar per result column, segments per category: the single score built from weighted
 * damage (or impact) categories. Negative segments (avoided products) stack below zero.
 */
import { formatNumber } from '../lib/format';
import { TEST_IDS } from '../../shared/testids';
import { ChartFrame } from './ChartFrame';
import './charts.css';
import { legendItems } from './Legend';
import { ellipsize, linearScale, niceTicks, seriesClass, stackOffsets } from './scale';
import { useWidth } from './useWidth';

export interface StackedBarChartProps {
  id: string;
  title: string;
  /** One bar per column. */
  columns: string[];
  /** One segment per category; `values[j]` belongs to column j. */
  segments: { name: string; values: number[] }[];
  unit: string;
}

const AXIS_W = 56;
const PLOT_H = 220;
const LABEL_H = 34;
const TOP_PAD = 18;

export function StackedBarChart(props: StackedBarChartProps) {
  const { id, title, columns, segments, unit } = props;
  const { ref, width } = useWidth<HTMLDivElement>();

  const stacks = columns.map((_, j) => stackOffsets(segments.map((s) => s.values[j] ?? 0)));
  const ticks = niceTicks(
    Math.min(0, ...stacks.map((s) => s.bottom)),
    Math.max(0, ...stacks.map((s) => s.top)),
  );
  const plotL = AXIS_W;
  const plotR = Math.max(plotL + 40, width - 8);
  const y = linearScale(ticks.min, ticks.max, TOP_PAD + PLOT_H, TOP_PAD);
  const slot = (plotR - plotL) / Math.max(1, columns.length);
  const barW = Math.min(64, slot * 0.6);
  const chars = Math.max(6, Math.floor(slot / 6.5));
  const height = TOP_PAD + PLOT_H + LABEL_H;

  return (
    <ChartFrame
      id={id}
      title={unit ? `${title} (${unit})` : title}
      fileLabel={title}
      legend={segments.length > 1 ? legendItems(segments.map((s) => s.name)) : []}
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
              <line className="chart-grid" x1={plotL} x2={plotR} y1={y(t)} y2={y(t)} />
              <text className="chart-tick" x={plotL - 6} y={y(t) + 4} textAnchor="end">
                {formatNumber(t, 3)}
              </text>
            </g>
          ))}
          <line className="chart-zero" x1={plotL} x2={plotR} y1={y(0)} y2={y(0)} />
          {columns.map((col, j) => {
            const st = stacks[j];
            if (!st) return null;
            const cx = plotL + slot * (j + 0.5);
            const totalY = y(st.total);
            return (
              <g key={`${j}-${col}`}>
                {st.segments.map((seg, si) => {
                  const v = segments[si]?.values[j] ?? 0;
                  const a = y(seg.start);
                  const b = y(seg.end);
                  return (
                    <rect
                      key={si}
                      data-testid={TEST_IDS.chartBar}
                      className={`chart-seg ${seriesClass(si)}`}
                      x={cx - barW / 2}
                      y={Math.min(a, b)}
                      width={barW}
                      height={Math.abs(b - a)}
                    >
                      <title>
                        {`${col}, ${segments[si]?.name ?? ''}: ${formatNumber(v)} ${unit}`.trim()}
                      </title>
                    </rect>
                  );
                })}
                <line
                  className="chart-total-mark"
                  x1={cx - barW / 2 - 4}
                  x2={cx + barW / 2 + 4}
                  y1={totalY}
                  y2={totalY}
                />
                <text
                  className="chart-total"
                  x={cx}
                  y={Math.min(y(st.top), totalY) - 6}
                  textAnchor="middle"
                >
                  {formatNumber(st.total, 3)}
                </text>
                <text className="chart-label" x={cx} y={TOP_PAD + PLOT_H + 20} textAnchor="middle">
                  <title>{col}</title>
                  {ellipsize(col, chars)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </ChartFrame>
  );
}
