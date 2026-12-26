import { useRef, useState, type KeyboardEvent } from 'react';
import { listKeyIndex } from './tree-logic';

/**
 * Roving tabindex for a plain list of `count` focusable items: one tab stop, arrow keys, Home and
 * End move focus. Spread `itemProps(i)` on each item (links or buttons; Enter works natively).
 */
export function useRovingList(count: number) {
  const [active, setActive] = useState(0);
  const refs = useRef<(HTMLElement | null)[]>([]);
  const current = Math.min(active, Math.max(count - 1, 0));

  return {
    itemProps: (i: number) => ({
      tabIndex: i === current ? 0 : -1,
      ref: (el: HTMLElement | null) => {
        refs.current[i] = el;
      },
      onFocus: () => setActive(i),
      onKeyDown: (e: KeyboardEvent) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const next = listKeyIndex(count, i, e.key);
        if (next === undefined) return;
        e.preventDefault();
        setActive(next);
        refs.current[next]?.focus();
      },
    }),
  };
}
