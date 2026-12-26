import { useEffect, useMemo, useState } from 'react';
import { useChangeVersion } from './hooks';
import type { ResolveResult } from '../../shared/dto';
import { invoke } from './ipc';

/** Most names checked per editor (the `search:resolve` cap). */
export const MAX_CHECKED_NAMES = 500;
const DELAY_MS = 400;
const NONE: ReadonlyMap<string, string> = new Map();

/** The distinct non-blank names to check, in first-seen order, at most `MAX_CHECKED_NAMES`. */
export function namesToCheck(names: readonly string[]): string[] {
  const out = new Set<string>();
  for (const n of names) {
    if (n.trim() === '') continue;
    out.add(n);
    if (out.size >= MAX_CHECKED_NAMES) break;
  }
  return [...out];
}

/**
 * The names (exactly as given) that won't link, each with its hint: names that no process, waste
 * treatment, waste scenario or product stage in the database provides, as the engine links them,
 * and, with a project's `libraryId`, names that only libraries outside the project's libraries
 * provide. Checked a moment after the names stop changing and again whenever processes,
 * stages or the project's libraries change; empty until then. Never blocks anything: editors show
 * it as a hint.
 */
export function useUnlinked(
  names: readonly string[],
  opts: {
    libraryId?: number | undefined;
    skip?: boolean;
    /** Look only among process products (a separated waste row). */
    materials?: boolean;
    /** The hint for a name nothing provides; a constant function. */
    hint?: (name: string) => string;
  } = {},
): ReadonlyMap<string, string> {
  const { libraryId, skip = false, materials = false, hint = unlinkedHint } = opts;
  const list = namesToCheck(names);
  const key = JSON.stringify([libraryId ?? null, list]);
  const version = useChangeVersion(['process', 'stage', 'project-libraries']);
  const [state, setState] = useState<{ key: string; hints: ReadonlyMap<string, string> }>();

  useEffect(() => {
    if (skip || list.length === 0) return;
    let live = true;
    const timer = setTimeout(() => {
      invoke('search:resolve', {
        names: list,
        ...(libraryId !== undefined && { libraryId }),
        ...(materials && { materials }),
      })
        .then((r) => {
          if (live) setState({ key, hints: hintsOf(r, hint) });
        })
        .catch(() => undefined);
    }, DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // `key` stands for `list` and `libraryId`.
  }, [key, version, skip]);

  return useMemo(() => {
    if (skip || !state) return NONE;
    // Names that are still being typed aren't flagged until they are checked.
    return state.key === key ? state.hints : intersect(state.hints, list);
  }, [state, key, skip]);
}

/** Each name's hint from a `search:resolve` answer. */
export function hintsOf(r: ResolveResult, unlinked = unlinkedHint): Map<string, string> {
  const out = new Map<string, string>();
  for (const n of r.unlinked) out.set(n, unlinked(n));
  for (const e of r.elsewhere ?? []) out.set(e.name, outsideHint(e.name, e.libraries));
  return out;
}

/** The old result, kept only for names still present and already checked (no flicker). */
function intersect(
  old: ReadonlyMap<string, string>,
  names: readonly string[],
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const n of names) {
    const hint = old.get(n);
    if (hint !== undefined) out.set(n, hint);
  }
  return out;
}

/** The hint under a name that only libraries outside the project's libraries provide. */
export function outsideHint(name: string, libraries: readonly string[]): string {
  const where = libraries.map((l) => `"${l}"`).join(', ');
  const which = libraries.length === 1 ? 'which isn’t' : 'which aren’t';
  return (
    `"${name.trim()}" is in ${where}, ${which} in this project's libraries: add it under ` +
    'Explorer > project > Libraries, or it won’t link when you calculate'
  );
}

/** The hint shown under a name that links to nothing. */
export function unlinkedHint(name: string): string {
  return `No process, waste treatment or product stage named "${name.trim()}" in this database`;
}
