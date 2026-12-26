// What happens when the window's renderer process stops (Electron `render-process-gone`). Free of
// Electron imports so it can be tested; main.ts passes the real dialog, reload and quit.

/** The parts of Electron's `RenderProcessGoneDetails` this needs. */
export interface WindowGoneDetails {
  readonly reason: string;
  readonly exitCode?: number;
}

export interface WindowGoneDeps {
  /** Shows the choice; resolves with the index of the button picked (0 Reload window, 1 Quit). */
  ask(message: string, detail: string, buttons: readonly string[]): Promise<number>;
  reload(): void;
  quit(): void;
  /** Set during the packaged self-test: the run fails instead of asking. */
  failSelfTest?: (error: string) => void;
}

const REASONS: Record<string, string> = {
  'abnormal-exit': 'it exited unexpectedly',
  killed: 'it was ended by the system or another program',
  crashed: 'it crashed',
  oom: 'it ran out of memory',
  'launch-failed': 'it could not start',
  'integrity-failure': 'a code integrity check failed',
  'memory-eviction': 'the system reclaimed its memory',
};

/** Describes a stop reason in words, e.g. `it crashed`. */
export function describeGoneReason(reason: string): string {
  return REASONS[reason] ?? `reason: ${reason}`;
}

/**
 * Offers "Reload window / Quit" after the window process stopped (anything but a clean exit), so
 * the window never stays blank. Unsaved drafts lived in that process and are gone either way.
 */
export async function onWindowGone(
  details: WindowGoneDetails,
  deps: WindowGoneDeps,
): Promise<void> {
  if (details.reason === 'clean-exit') return;
  const why = describeGoneReason(details.reason);
  if (deps.failSelfTest) {
    deps.failSelfTest(`The window process stopped: ${why}`);
    return;
  }
  const choice = await deps.ask(
    `The window stopped working: ${why}.`,
    'Unsaved changes in open editors were lost. Reload the window to go on, or quit.\n\n' +
      'Details are in the log (Help → Open logs folder).',
    ['Reload window', 'Quit'],
  );
  if (choice === 0) deps.reload();
  else deps.quit();
}
