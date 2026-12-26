/**
 * Unsaved editor drafts kept after their editor unmounts (navigating away and back), by key:
 * `process:12` for a stored object, `process:new:3` for a new one in library 3.
 *
 * Each entry remembers the stored value it was edited from (`saved`). It comes back into an editor
 * that holds the same stored value, or, when its object was changed elsewhere in the meantime (an
 * Undo, an import), into the editor that loads the new stored value, marked `stale` so the editor
 * says so. A draft whose object no longer exists is dropped and reported.
 */
interface Stashed {
  value: unknown;
  saved: unknown;
  generation: number;
  /** The library the object belongs to (or is made in), when the editor knows it. */
  libraryId?: number;
}

/** A draft found for an editor; `stale` when it was made on another stored value. */
export interface Found<T> {
  value: T;
  stale: boolean;
}

/** A draft dropped because its object no longer exists. */
export interface Dropped {
  key: string;
  value: unknown;
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

export class DraftStash {
  private readonly entries = new Map<string, Stashed>();
  /** Keys and libraries reported deleted: a draft stashed for them later is dropped too. */
  private readonly goneKeys = new Set<string>();
  private readonly goneLibraries = new Set<number>();
  private gen = 0;

  /** Changes when another database is opened; drafts made before never come back. */
  get generation(): number {
    return this.gen;
  }

  /** How many drafts are stashed. */
  get size(): number {
    return this.entries.size;
  }

  /** The keys of the stashed drafts. */
  keys(): string[] {
    return [...this.entries.keys()];
  }

  /** Forgets every stashed draft (another database was opened). */
  clear(): void {
    this.gen += 1;
    this.entries.clear();
    this.goneKeys.clear();
    this.goneLibraries.clear();
  }

  /**
   * Stashes an unsaved draft made in `generation` (ignored if another database was opened since).
   * Returns false when its object (or library) was deleted: the draft is not kept.
   */
  keep(
    key: string,
    value: unknown,
    saved: unknown,
    generation: number,
    libraryId?: number,
  ): boolean {
    if (generation !== this.gen) return true;
    if (this.goneKeys.has(key) || (libraryId !== undefined && this.goneLibraries.has(libraryId))) {
      this.entries.delete(key);
      return false;
    }
    this.entries.set(key, {
      value,
      saved,
      generation,
      ...(libraryId !== undefined && { libraryId }),
    });
    return true;
  }

  /**
   * The draft of `key`, left in place. Without `allowStale`, only one made on the stored value
   * `saved`: an editor mounting with a placeholder (before its object has loaded) doesn't match,
   * and the entry waits for `take`.
   */
  peek<T>(key: string, saved: T, allowStale = false): Found<T> | undefined {
    const s = this.entries.get(key);
    if (!s || s.generation !== this.gen) return undefined;
    const stale = !same(s.saved, saved);
    if (stale && !allowStale) return undefined;
    return { value: s.value as T, stale };
  }

  /** The draft of `key` for an editor that loaded the stored value `saved`, removed from the stash. */
  take<T>(key: string, saved: T): Found<T> | undefined {
    const found = this.peek(key, saved, true);
    this.entries.delete(key);
    return found;
  }

  /** Whether an unsaved draft of `key` (made in this database) is waiting. */
  has(key: string): boolean {
    return this.entries.get(key)?.generation === this.gen;
  }

  /** Removes the draft of `key` (it is live in an editor again, discarded, or was saved). */
  drop(key: string): void {
    this.entries.delete(key);
  }

  /** The objects of `keys` were deleted: drops their drafts and refuses any stashed later. */
  gone(keys: readonly string[]): Dropped[] {
    const dropped: Dropped[] = [];
    for (const key of keys) {
      this.goneKeys.add(key);
      const s = this.entries.get(key);
      if (s === undefined) continue;
      this.entries.delete(key);
      if (s.generation === this.gen) dropped.push({ key, value: s.value });
    }
    return dropped;
  }

  /** A library was deleted: drops the drafts made in it and refuses any stashed later. */
  goneLibrary(libraryId: number): Dropped[] {
    this.goneLibraries.add(libraryId);
    const keys = [...this.entries].filter(([, s]) => s.libraryId === libraryId).map(([k]) => k);
    const dropped = keys.map((key) => ({ key, value: this.entries.get(key)!.value }));
    for (const key of keys) this.entries.delete(key);
    return dropped;
  }

  /** `key` (or library `libraryId`) exists again: an Undo of the delete, or a reused id. */
  revive(key?: string, libraryId?: number): void {
    if (key !== undefined) this.goneKeys.delete(key);
    if (libraryId !== undefined) this.goneLibraries.delete(libraryId);
  }
}
