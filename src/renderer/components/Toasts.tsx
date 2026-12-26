import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { TEST_IDS } from '../../shared/testids';
import { errorMessage } from '../lib/ipc';
import { addToast, VISIBLE_TOASTS, type Toast } from '../lib/toast-list';

export interface Toasts {
  /** Shows an error (an `Error`, an IPC failure or text); errors stay until dismissed. */
  error(e: unknown, context?: string): void;
  /** A short confirmation that disappears after a few seconds. */
  info(message: string): void;
}

const ToastContext = createContext<Toasts | undefined>(undefined);

/** What `<ToastRegion>` draws; apart from `Toasts`, so a new message re-renders only the region. */
const ToastListContext = createContext<{
  readonly toasts: readonly Toast[];
  readonly dismiss: (id: number) => void;
  readonly dismissAll: () => void;
}>({ toasts: [], dismiss: () => undefined, dismissAll: () => undefined });

export function useToasts(): Toasts {
  const t = useContext(ToastContext);
  if (!t) throw new Error('useToasts needs <ToastProvider>');
  return t;
}

let nextId = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback((id: number) => setToasts((l) => l.filter((t) => t.id !== id)), []);
  const api = useMemo<Toasts>(
    () => ({
      error: (e, context) => {
        const message = context ? `${context}: ${errorMessage(e)}` : errorMessage(e);
        const id = nextId++;
        setToasts((l) => addToast(l, { id, kind: 'error', message }));
      },
      info: (message) => {
        const id = nextId++;
        setToasts((l) => addToast(l, { id, kind: 'info', message }));
        setTimeout(() => dismiss(id), 4000);
      },
    }),
    [dismiss],
  );
  const dismissAll = useCallback(() => setToasts([]), []);
  const list = useMemo(() => ({ toasts, dismiss, dismissAll }), [toasts, dismiss, dismissAll]);
  return (
    <ToastContext.Provider value={api}>
      <ToastListContext.Provider value={list}>{children}</ToastListContext.Provider>
    </ToastContext.Provider>
  );
}

/** The open messages. The top bar places them in its empty middle, clear of every page's buttons. */
export function ToastRegion() {
  const { toasts, dismiss, dismissAll } = useContext(ToastListContext);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.slice(0, VISIBLE_TOASTS).map((t, i) => (
        <div
          key={t.id}
          className={`toast toast-${t.kind}`}
          role={t.kind === 'error' ? 'alert' : 'status'}
          data-testid={t.kind === 'error' ? TEST_IDS.toastError : TEST_IDS.toast}
        >
          <span className="toast-message">{t.message}</span>
          {i === 0 && toasts.length > VISIBLE_TOASTS && (
            <button type="button" className="toast-close-all" onClick={dismissAll}>
              Close all ({toasts.length})
            </button>
          )}
          <button
            type="button"
            className="toast-close"
            aria-label="Dismiss"
            onClick={() => dismiss(t.id)}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
