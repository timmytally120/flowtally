/**
 * Keeps the main connection's writes out of the way while an import worker holds the database's
 * write lock. An import commits in one long transaction on its own connection; a write
 * on the main connection meanwhile would wait for the lock and then fail.
 *
 * - `assertOpen()` refuses a user write (editor saves, library rename/delete, undo) with a message
 *   the UI shows;
 * - `defer()` runs bookkeeping writes (download state) now, or queues them until the gate opens.
 *   Writes with the same `key` replace each other, so a running download queues one row update.
 *
 * Electron-free.
 */
export class WriteGateClosedError extends Error {
  constructor(reason: string) {
    super(`${reason} Try again when it has finished.`);
    this.name = 'WriteGateClosedError';
  }
}

export class WriteGate {
  private reason: string | undefined;
  private readonly queue = new Map<string, () => void>();
  private seq = 0;

  /** True while a writer elsewhere holds the database. */
  get closed(): boolean {
    return this.reason !== undefined;
  }

  /** Closes the gate; `reason` is shown to the user (e.g. "An import is being saved."). */
  close(reason: string): void {
    this.reason = reason;
  }

  /** Opens the gate and runs the queued writes in order. A failing write doesn't stop the rest. */
  open(): void {
    this.reason = undefined;
    const writes = [...this.queue.values()];
    this.queue.clear();
    for (const w of writes) {
      try {
        w();
      } catch (e) {
        console.error('A deferred database write failed:', e);
      }
    }
  }

  /** Throws `WriteGateClosedError` while the gate is closed. */
  assertOpen(): void {
    if (this.reason !== undefined) throw new WriteGateClosedError(this.reason);
  }

  /** Runs `write` now when open, else queues it (replacing a queued write with the same key). */
  defer(write: () => void, key?: string): void {
    if (this.reason === undefined) {
      write();
      return;
    }
    const k = key ?? `#${++this.seq}`;
    // Re-insert so the latest write keeps its place at the end of the queue.
    this.queue.delete(k);
    this.queue.set(k, write);
  }

  /** Writes waiting for the gate to open. */
  get pending(): number {
    return this.queue.size;
  }
}
