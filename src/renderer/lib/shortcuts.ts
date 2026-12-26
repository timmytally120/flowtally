import { useEffect, useRef } from 'react';

/**
 * Runs `handler` on a key combination such as `Ctrl+S`, `Ctrl+Shift+Z`, `Ctrl+Enter` or `Escape`
 * (`Ctrl` also matches ⌘ on macOS). The default browser action is prevented unless the handler
 * returns `false` (e.g. to leave Ctrl+Z to a text field's own undo).
 */
export function useShortcut(
  combo: string,
  handler: (e: KeyboardEvent) => void | boolean,
  enabled = true,
): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!enabled) return;
    const parts = combo.toLowerCase().split('+');
    const key = parts.at(-1)!;
    const ctrl = parts.includes('ctrl');
    const shift = parts.includes('shift');
    const alt = parts.includes('alt');
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) !== ctrl || e.shiftKey !== shift || e.altKey !== alt) return;
      if (e.key.toLowerCase() !== key) return;
      if (ref.current(e) !== false) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [combo, enabled]);
}

/** Whether a key event comes from a text field (so global single-key shortcuts should not fire). */
export function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
}
