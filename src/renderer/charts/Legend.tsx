import type { LegendItem } from './export-layout';
import { seriesClass } from './scale';

/**
 * The entries of a chart's legend: one per series (palette order unless `classes` names each
 * swatch's class), and with `totalMarker` one for the Total marker line of stacked charts.
 */
export function legendItems(
  names: readonly string[],
  o: { classes?: readonly string[]; totalMarker?: boolean } = {},
): LegendItem[] {
  return [
    ...names.map((name, i) => ({ name, className: o.classes?.[i] ?? seriesClass(i) })),
    ...(o.totalMarker ? [{ name: 'Total', className: 'chart-swatch-total', total: true }] : []),
  ];
}

export function Legend({ items }: { items: readonly LegendItem[] }) {
  return (
    <ul className="chart-legend">
      {items.map((item, i) => (
        <li key={`${i}-${item.name}`}>
          <span
            className={item.total ? item.className : `chart-swatch ${item.className}`}
            aria-hidden="true"
          />
          {item.name}
        </li>
      ))}
    </ul>
  );
}
