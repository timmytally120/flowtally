import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { DraftStash, type Dropped } from './draft-stash';

/** Something with its own undo/redo (an editor draft) that Ctrl+Z / Ctrl+Y reach first. */
export interface UndoScope {
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): void;
  redo(): void;
}

const scopes: UndoScope[] = [];

/** The most recently mounted editor's undo scope, if any. */
export function activeUndoScope(): UndoScope | undefined {
  return scopes.at(-1);
}

// The top bar's buttons follow the active scope: told when it changes or its state does.
const undoListeners = new Set<() => void>();
function notifyUndo(): void {
  for (const l of undoListeners) l();
}
function subscribeUndo(listener: () => void): () => void {
  undoListeners.add(listener);
  return () => undoListeners.delete(listener);
}
function undoSnapshot(): number {
  const s = activeUndoScope();
  return s === undefined ? 0 : (s.canUndo() ? 1 : 0) | (s.canRedo() ? 2 : 0);
}

/** Whether the active editor draft can undo or redo (re-renders when that changes). */
export function useActiveUndoState(): { canUndo: boolean; canRedo: boolean } {
  const snap = useSyncExternalStore(subscribeUndo, undoSnapshot);
  return { canUndo: (snap & 1) !== 0, canRedo: (snap & 2) !== 0 };
}

export interface Draft<T> {
  value: T;
  /** Replaces the value (or derives it); records one undo step unless `coalesce` matches the last edit. */
  set: (next: T | ((prev: T) => T), coalesce?: string) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** Differs from the last saved (or loaded) value. */
  dirty: boolean;
  /** The value came from edits left unsaved when this editor was last open (see `useDraft`). */
  restored: boolean;
  /**
   * Those restored edits were made before the object was changed elsewhere (an Undo, an import):
   * they are shown on top of the new stored value, which is now the saved one.
   */
  restoredStale: boolean;
  /**
   * Starts over from `value` (after loading or saving): clears history and marks it clean. With a
   * `stashKey`, unsaved edits stashed for that key are restored on top of `value` instead.
   */
  reset: (value: T) => void;
  /** Records `value` as saved without touching the current value (edits made during a save stay). */
  markSaved: (value: T) => void;
  /** Drops the unsaved edits: back to the saved value, history cleared, nothing left stashed. */
  discard: () => void;
  /**
   * The object was just created under another key: nothing is stashed for the current key any more
   * (until the editor moves to another key with `reset`).
   */
  forget: () => void;
}

const LIMIT = 200;

// ---- Unsaved edits that outlive their editor (navigating away and back) ---------------------------

const stash = new DraftStash();
const liveDirty = new Set<() => boolean>();

/** Forgets every stashed draft (another database was opened). */
export function discardStashedDrafts(): void {
  stash.clear();
}

const droppedListeners = new Set<(dropped: Dropped[]) => void>();

/** Calls `listener` with the drafts dropped because their object no longer exists. */
export function onDraftsDropped(listener: (dropped: Dropped[]) => void): () => void {
  droppedListeners.add(listener);
  return () => droppedListeners.delete(listener);
}

function reportDropped(dropped: Dropped[]): void {
  if (dropped.length === 0) return;
  for (const l of droppedListeners) l(dropped);
}

/** Keys of stored objects (`process:12`), not of new ones (`process:new:3`). */
const isStoredKey = (key: string) => !key.includes(':new:');

/** The objects of `keys` were deleted: their drafts are dropped now and if left later. */
export function stashedDraftsGone(keys: readonly string[]): void {
  reportDropped(stash.gone(keys));
}

/** Library `libraryId` was deleted: the drafts made in it are dropped now and if left later. */
export function stashedLibraryGone(libraryId: number): void {
  reportDropped(stash.goneLibrary(libraryId));
}

/** `key` or library `libraryId` exists again (an Undo of its delete, or a reused id). */
export function stashedDraftRevived(key?: string, libraryId?: number): void {
  stash.revive(key, libraryId);
}

export type StashedObjectKind = 'process' | 'stage' | 'setup';

/** The stored objects with drafts waiting (to check after an import). */
export function stashedObjects(): { key: string; kind: StashedObjectKind; id: number }[] {
  const out: { key: string; kind: StashedObjectKind; id: number }[] = [];
  for (const key of stash.keys()) {
    const m = /^(process|stage|setup):(\d+)$/.exec(key);
    if (m) out.push({ key, kind: m[1] as StashedObjectKind, id: Number(m[2]) });
  }
  return out;
}

/**
 * Whether unsaved edits left behind under `key` are waiting to be restored. An editor whose new
 * object starts from a value that can change (a new setup's default method) keeps that start value
 * while they wait, so they still match it.
 */
export function hasStashedDraft(key: string): boolean {
  return stash.has(key);
}

/** Whether any editor has unsaved changes, open or left behind. */
export function hasUnsavedDrafts(): boolean {
  return stash.size > 0 || [...liveDirty].some((d) => d());
}

/**
 * Asks before the window closes or reloads while drafts are unsaved. The main process turns the
 * blocked unload into a native "Close anyway / Cancel" dialog (`will-prevent-unload`).
 */
export function installUnloadGuard(): void {
  window.addEventListener('beforeunload', (e) => {
    if (hasUnsavedDrafts()) e.preventDefault();
  });
}

interface State<T> {
  past: T[];
  value: T;
  future: T[];
  saved: T;
  restored: boolean;
  stale: boolean;
  /** Coalesce key of the last edit. */
  key?: string;
}

/**
 * Editor state with undo/redo. Consecutive edits with the same `coalesce` key (e.g. typing in one
 * field) become one undo step. While mounted, it is the active scope for Ctrl+Z / Ctrl+Y.
 *
 * With a `stashKey` (`process:12`, or `process:new:3` for a new process in library 3), unsaved
 * edits survive the editor being unmounted: they are restored when the editor for the same key
 * starts from (or `reset`s to) its stored value again. If that value changed in the meantime, they
 * are restored on top of it and `restoredStale` says so.
 *
 * Options: `libraryId`, the object's library (its drafts go when the library is deleted); `loaded`,
 * true when `initial` is the stored value itself rather than a placeholder shown while it loads.
 */
export function useDraft<T>(
  initial: T,
  stashKey?: string,
  options: { libraryId?: number | undefined; loaded?: boolean } = {},
): Draft<T> {
  const { libraryId, loaded = false } = options;
  const [state, setState] = useState<State<T>>(() => {
    // Peek, don't take: StrictMode runs this twice, and an editor that mounts with a placeholder
    // leaves the entry for its `reset` with the loaded value.
    const restored = stashKey === undefined ? undefined : stash.peek(stashKey, initial, loaded);
    return {
      past: [],
      value: restored ? restored.value : initial,
      future: [],
      saved: initial,
      restored: restored !== undefined,
      stale: restored?.stale ?? false,
    };
  });
  const ref = useRef(state);
  ref.current = state;
  const keyRef = useRef(stashKey);
  keyRef.current = stashKey;
  const libRef = useRef(libraryId);
  libRef.current = libraryId;
  /** The key the current state was loaded for (an editor may move to another object without unmounting). */
  const ownerRef = useRef(stashKey);
  /** A key whose object was created: its draft must not be stashed again. */
  const forgottenRef = useRef<string | undefined>(undefined);
  const genRef = useRef(stash.generation);
  const keep = useCallback(() => {
    const s = ref.current;
    const key = ownerRef.current;
    if (key !== undefined && key !== forgottenRef.current && s.value !== s.saved) {
      // Refused when the object was deleted meanwhile (its editor closes on the failed reload).
      if (!stash.keep(key, s.value, s.saved, genRef.current, libRef.current)) {
        reportDropped([{ key, value: s.value }]);
      }
    }
  }, []);

  const set = useCallback((next: T | ((prev: T) => T), coalesce?: string) => {
    setState((s) => {
      const value = typeof next === 'function' ? (next as (p: T) => T)(s.value) : next;
      if (Object.is(value, s.value)) return s;
      const merge = coalesce !== undefined && coalesce === s.key && s.past.length > 0;
      return {
        past: merge ? s.past : [...s.past, s.value].slice(-LIMIT),
        value,
        future: [],
        saved: s.saved,
        restored: s.restored,
        stale: s.stale,
        ...(coalesce !== undefined && { key: coalesce }),
      };
    });
  }, []);
  const undo = useCallback(() => {
    setState((s) => {
      if (s.past.length === 0) return s;
      return {
        past: s.past.slice(0, -1),
        value: s.past.at(-1) as T,
        future: [s.value, ...s.future],
        saved: s.saved,
        restored: s.restored,
        stale: s.stale,
      };
    });
  }, []);
  const redo = useCallback(() => {
    setState((s) => {
      if (s.future.length === 0) return s;
      const [next, ...rest] = s.future;
      return {
        past: [...s.past, s.value],
        value: next as T,
        future: rest,
        saved: s.saved,
        restored: s.restored,
        stale: s.stale,
      };
    });
  }, []);
  const reset = useCallback(
    (value: T) => {
      if (ownerRef.current !== keyRef.current) {
        keep();
        forgottenRef.current = undefined;
      }
      ownerRef.current = keyRef.current;
      genRef.current = stash.generation;
      const key = keyRef.current;
      // A stored object's editor resets only to a value it loaded: the object exists.
      if (key !== undefined && isStoredKey(key)) stash.revive(key, libRef.current);
      const restored = key === undefined ? undefined : stash.take(key, value);
      setState({
        past: [],
        value: restored ? restored.value : value,
        future: [],
        saved: value,
        restored: restored !== undefined,
        stale: restored?.stale ?? false,
      });
    },
    [keep],
  );
  const markSaved = useCallback((value: T) => {
    setState((s) => ({ ...s, saved: value }));
  }, []);
  const discard = useCallback(() => {
    if (ownerRef.current !== undefined) stash.drop(ownerRef.current);
    setState((s) => ({
      past: [],
      value: s.saved,
      future: [],
      saved: s.saved,
      restored: false,
      stale: false,
    }));
  }, []);
  const forget = useCallback(() => {
    const key = ownerRef.current;
    if (key === undefined) return;
    stash.drop(key);
    forgottenRef.current = key;
  }, []);

  useEffect(() => {
    const scope: UndoScope = {
      canUndo: () => ref.current.past.length > 0,
      canRedo: () => ref.current.future.length > 0,
      undo,
      redo,
    };
    const dirty = () => ref.current.value !== ref.current.saved;
    scopes.push(scope);
    liveDirty.add(dirty);
    notifyUndo();
    const key = ownerRef.current;
    if (loaded && key !== undefined && isStoredKey(key)) stash.revive(key, libRef.current);
    // A draft restored at mount is live now; its stashed copy goes (it is stashed again on
    // leaving).
    if (ref.current.restored && key !== undefined) stash.drop(key);
    return () => {
      const i = scopes.indexOf(scope);
      if (i >= 0) scopes.splice(i, 1);
      liveDirty.delete(dirty);
      notifyUndo();
      // Leaving with unsaved edits: keep them for when this object is opened again.
      keep();
    };
    // `loaded` is read at mount only.
  }, [undo, redo, keep]);

  // The top bar's Undo/Redo follow this draft's history.
  useEffect(() => notifyUndo(), [state]);

  return useMemo(
    () => ({
      value: state.value,
      set,
      undo,
      redo,
      canUndo: state.past.length > 0,
      canRedo: state.future.length > 0,
      dirty: state.value !== state.saved,
      restored: state.restored,
      restoredStale: state.restored && state.stale,
      reset,
      markSaved,
      discard,
      forget,
    }),
    [state, set, undo, redo, reset, markSaved, discard, forget],
  );
}
