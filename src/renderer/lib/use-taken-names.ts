import { useCallback, useEffect, useMemo, useState } from 'react';
import { takenMessage, type ProvidedName } from '../../core/model';
import type { TakenNamesRequest } from '../../shared/dto';
import { useChangeVersion } from './hooks';
import { invoke } from './ipc';

const DELAY_MS = 400;
const NONE: ReadonlyMap<string, string> = new Map();
const keyOf = (n: ProvidedName) => `${n.path}|${n.name}`;

export interface NameError {
  readonly path: string;
  readonly message: string;
}

/**
 * The product names that the project already uses, as errors at their fields. Checked a
 * moment after the names stop changing, and at once by `check`, which a save calls first; the main
 * process refuses them too.
 */
export function useTakenNames(
  names: readonly ProvidedName[],
  {
    libraryId,
    item,
  }: Omit<TakenNamesRequest, 'names' | 'libraryId'> & { libraryId?: number | undefined },
): { errors: readonly NameError[]; check: (now: readonly ProvidedName[]) => Promise<NameError[]> } {
  const [found, setFound] = useState(NONE);
  const version = useChangeVersion(['process', 'stage']);
  const itemKey = item && `${item.kind}:${item.id}`;
  const key = JSON.stringify([libraryId ?? null, itemKey ?? null, names]);

  const check = useCallback(
    async (now: readonly ProvidedName[]) => {
      if (libraryId === undefined) return [];
      const taken = await invoke('names:taken', {
        libraryId,
        names: now.map((n) => n.name),
        ...(item && { item }),
      });
      const next = taken.map((t) => ({ at: now[t.index]!, message: takenMessage(t) }));
      setFound(new Map(next.map((e) => [keyOf(e.at), e.message])));
      return next.map((e) => ({ path: e.at.path, message: e.message }));
    },
    // `itemKey` stands for `item`.
    [libraryId, itemKey],
  );

  useEffect(() => {
    if (libraryId === undefined) return;
    const timer = setTimeout(() => void check(names).catch(() => undefined), DELAY_MS);
    return () => clearTimeout(timer);
    // `key` stands for `names`, `libraryId` and `item`.
  }, [key, version, check]);

  const errors = useMemo(
    () =>
      libraryId === undefined
        ? []
        : names.flatMap((n) => {
            const message = found.get(keyOf(n));
            return message === undefined ? [] : [{ path: n.path, message }];
          }),
    [key, found],
  );
  return { errors, check };
}
