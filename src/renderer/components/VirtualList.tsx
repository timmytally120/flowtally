import { useEffect, useRef, useState, type ReactNode } from 'react';

const OVERSCAN = 8;
const FALLBACK_HEIGHT = 400;

/**
 * A vertically virtualised list with fixed-height rows: only the visible rows (plus a few) are in
 * the DOM, so lists of tens of thousands of rows stay fast. The parent sets the height through
 * `height` (pixels) or by giving `.vlist` a height in CSS. Row positions use the `style` prop
 * (geometry only, as the CSP allows).
 */
export function VirtualList<T>({
  items,
  rowHeight,
  height,
  renderRow,
  rowKey,
  className,
  testId,
  label,
}: {
  items: readonly T[];
  rowHeight: number;
  /** Viewport height in pixels; default: the element's own (CSS) height. */
  height?: number;
  renderRow: (item: T, index: number) => ReactNode;
  rowKey: (item: T, index: number) => string | number;
  className?: string;
  testId?: string;
  /** Accessible name of the list. */
  label?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [measured, setMeasured] = useState(FALLBACK_HEIGHT);
  const viewport = height ?? measured;

  useEffect(() => {
    const el = ref.current;
    if (height !== undefined || !el || typeof ResizeObserver === 'undefined') return;
    // The observer reports the first size right after `observe`.
    const ro = new ResizeObserver(() => setMeasured(el.clientHeight || FALLBACK_HEIGHT));
    ro.observe(el);
    return () => ro.disconnect();
  }, [height]);

  // A shorter list (e.g. after filtering) must not leave the viewport scrolled past its end.
  useEffect(() => {
    const el = ref.current;
    const max = Math.max(0, items.length * rowHeight - viewport);
    if (el && el.scrollTop > max) {
      el.scrollTop = max;
      setScrollTop(max);
    }
  }, [items.length, rowHeight, viewport]);

  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN);
  const last = Math.min(items.length, Math.ceil((scrollTop + viewport) / rowHeight) + OVERSCAN);
  const rows: ReactNode[] = [];
  for (let i = first; i < last; i++) {
    const item = items[i]!;
    rows.push(
      <div
        key={rowKey(item, i)}
        className="vlist-row"
        role="listitem"
        style={{ top: i * rowHeight, height: rowHeight }}
      >
        {renderRow(item, i)}
      </div>,
    );
  }

  return (
    <div
      ref={ref}
      className={className ? `vlist ${className}` : 'vlist'}
      data-testid={testId}
      role="list"
      aria-label={label}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      style={height !== undefined ? { height } : undefined}
    >
      <div className="vlist-spacer" style={{ height: items.length * rowHeight }}>
        {rows}
      </div>
    </div>
  );
}
