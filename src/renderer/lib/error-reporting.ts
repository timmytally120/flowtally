import type { RendererLogEntry } from '../../shared/dto';

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 20;

/** Decides whether an entry may be sent: at most 20 per minute, identical repeats collapsed. */
export function createThrottle(now: () => number = Date.now) {
  let windowStart = 0;
  let count = 0;
  let last: string | undefined;
  return (message: string): boolean => {
    const t = now();
    if (t - windowStart >= WINDOW_MS) {
      windowStart = t;
      count = 0;
      last = undefined;
    }
    if (message === last) return false;
    if (count >= MAX_PER_WINDOW) return false;
    count++;
    last = message;
    return true;
  };
}

function describe(reason: unknown): { message: string; stack?: string } {
  if (reason instanceof Error) return { message: reason.message, stack: reason.stack };
  try {
    return { message: typeof reason === 'string' ? reason : JSON.stringify(reason) };
  } catch {
    return { message: String(reason) };
  }
}

/** Builds the reporter: entries pass `allow`, then go to `sink`; neither may make it throw. */
export function createReporter(
  sink: (entry: RendererLogEntry) => unknown,
  allow: (message: string) => boolean = createThrottle(),
  source: () => string = () => window.location.hash,
) {
  return (message: string, stack?: string): void => {
    try {
      if (!allow(message)) return;
      const entry: RendererLogEntry = {
        level: 'error',
        message: message.slice(0, 2000),
        stack: stack?.slice(0, 8000),
        source: source(),
      };
      void Promise.resolve(sink(entry)).catch(() => undefined);
    } catch {
      // Reporting must never throw or loop.
    }
  };
}

/**
 * Sends one renderer error to the main process log. The global handlers and the screen error
 * boundary share it (and its throttle), so an error React reports to both is logged once.
 */
export const reportError = createReporter((entry) => window.lca.invoke('log:renderer', entry));

let installed = false;

/** Forwards uncaught renderer errors and unhandled rejections to the main process log. */
export function installErrorReporting(): void {
  if (installed) return;
  installed = true;
  window.addEventListener('error', (e) => {
    const err = describe(e.error ?? e.message);
    reportError(err.message || e.message, err.stack);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const err = describe(e.reason);
    reportError(err.message, err.stack);
  });
}
