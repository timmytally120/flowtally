import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { ResultRow, ResultTable } from '../../../core/model/results';
import type { UnitInfo } from '../../../shared/dto';
import { TEST_IDS } from '../../../shared/testids';
import { formatNumber } from '../../lib/format';
import { readableRow, sortRows, type SortKey } from './result-helpers';
import './results.css';

export const ROW_HEIGHT = 26;
const OVERSCAN = 8;
const FALLBACK_HEIGHT = 480;

interface GridColumn {
  id: string;
  label: string;
  num: boolean;
  sort: SortKey;
}

function columnsOf(table: ResultTable): GridColumn[] {
  return [
    ...table.keyColumns.map<GridColumn>((label, index) => ({
      id: `k${index}`,
      label,
      num: false,
      sort: { kind: 'key', index },
    })),
    { id: 'unit', label: 'Unit', num: false, sort: { kind: 'unit' } },
    ...table.valueColumns.map<GridColumn>((label, index) => ({
      id: `v${index}`,
      label,
      num: true,
      sort: { kind: 'value', index },
    })),
  ];
}

function sameSort(a: SortKey, b: SortKey): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind === 'unit' || (a as { index: number }).index === (b as { index: number }).index;
}

/**
 * A result table with a fixed row height that renders only the rows in view, so tables with
 * thousands of rows scroll smoothly. Click a header to sort. With `readableUnits`, each row is
 * shown in a unit of the same quantity that suits its largest value. `pinned` rows (a table's
 * Total, and a cut-off's remaining row) stay first whatever the sort. A value that is NaN (no
 * share) shows as "–".
 */
export function ResultGrid({
  table,
  rows,
  readableUnits,
  pinned,
}: {
  table: ResultTable;
  /** The rows to show (already filtered). */
  rows: readonly ResultRow[];
  readableUnits?: readonly UnitInfo[] | undefined;
  pinned?: readonly ResultRow[] | undefined;
}) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>();
  const cols = useMemo(() => columnsOf(table), [table]);
  const sorted = useMemo(() => {
    const body = sort ? sortRows(rows, sort.key, sort.dir) : rows;
    return pinned ? [...pinned, ...body] : body;
  }, [rows, sort, pinned]);

  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(FALLBACK_HEIGHT);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setViewport(el.clientHeight || FALLBACK_HEIGHT);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // A new row set starts at the top.
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset the window with the scroll
    setScrollTop(0);
  }, [rows, table, pinned]);

  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(sorted.length, Math.ceil((scrollTop + viewport) / ROW_HEIGHT) + OVERSCAN);
  const visible = sorted.slice(first, last);

  const template = cols.map((c) => (c.num ? 'minmax(110px, 1fr)' : 'minmax(120px, 2fr)')).join(' ');
  const gridStyle = { gridTemplateColumns: template };

  const toggle = (key: SortKey) =>
    setSort((s) =>
      s && sameSort(s.key, key)
        ? s.dir === 'asc'
          ? { key, dir: 'desc' }
          : undefined
        : { key, dir: 'asc' },
    );

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const el = scroller.current;
    if (!el) return;
    const page = Math.max(ROW_HEIGHT, viewport - ROW_HEIGHT);
    if (e.key === 'PageDown') el.scrollTop += page;
    else if (e.key === 'PageUp') el.scrollTop -= page;
    else if (e.key === 'ArrowDown') el.scrollTop += ROW_HEIGHT;
    else if (e.key === 'ArrowUp') el.scrollTop -= ROW_HEIGHT;
    else if (e.key === 'Home') el.scrollTop = 0;
    else if (e.key === 'End') el.scrollTop = el.scrollHeight;
    else return;
    e.preventDefault();
  };

  return (
    <div className="res-grid" role="table" aria-rowcount={sorted.length + 1}>
      <div className="res-grid-head" role="row" style={gridStyle}>
        {cols.map((c) => {
          const active = sort && sameSort(sort.key, c.sort);
          return (
            <button
              key={c.id}
              type="button"
              role="columnheader"
              aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
              className={c.num ? 'res-grid-th res-num' : 'res-grid-th'}
              onClick={() => toggle(c.sort)}
              title={`${c.label} (click to sort)`}
            >
              <span className="res-grid-th-label">{c.label}</span>
              {active ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
            </button>
          );
        })}
      </div>
      <div
        className="res-grid-body"
        ref={scroller}
        tabIndex={0}
        data-testid={TEST_IDS.resultTable}
        aria-label="Result table"
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onKeyDown={onKeyDown}
      >
        <div className="res-grid-inner" style={{ height: sorted.length * ROW_HEIGHT }}>
          {visible.map((row, i) => {
            const shown = readableUnits ? readableRow(row, readableUnits) : row;
            const index = first + i;
            return (
              <div
                key={index}
                role="row"
                aria-rowindex={index + 2}
                className="res-grid-row"
                data-testid={TEST_IDS.resultRow}
                style={{ ...gridStyle, transform: `translateY(${index * ROW_HEIGHT}px)` }}
              >
                {cols.map((c) => {
                  let text: string;
                  if (c.sort.kind === 'key') text = row.key[c.sort.index] ?? '';
                  else if (c.sort.kind === 'unit') text = shown.unit;
                  else {
                    const v = shown.values[c.sort.index] ?? 0;
                    text = Number.isNaN(v) ? '–' : formatNumber(v, 4);
                  }
                  return (
                    <span
                      key={c.id}
                      role="cell"
                      className={c.num ? 'res-grid-cell res-num' : 'res-grid-cell'}
                      title={c.num ? undefined : text}
                    >
                      {text}
                    </span>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
