import { createContext, useContext, useMemo } from 'react';
import { useInvoke } from './hooks';

/**
 * The ids of the libraries a project's calculations link to (the project, then its
 * libraries). Editors in a project provide it, so product suggestions from other libraries sort
 * last and are marked. `undefined` outside a project: nothing is marked.
 */
export const LinkScopeContext = createContext<ReadonlySet<number> | undefined>(undefined);

export const useLinkScope = (): ReadonlySet<number> | undefined => useContext(LinkScopeContext);

/** The link scope of a project (`undefined` for no library, or while loading). */
export function useProjectLinkScope(
  libraryId: number | undefined,
): ReadonlySet<number> | undefined {
  const doc = useInvoke('project-libraries:get', [{ libraryId: libraryId ?? 0 }], [libraryId], {
    skip: libraryId === undefined,
    refreshOn: ['project-libraries'],
  });
  const data = doc.data?.libraryId === libraryId ? doc.data : undefined;
  return useMemo(
    () =>
      data && data.editable
        ? new Set([data.libraryId, ...data.linked.map((l) => l.id)])
        : undefined,
    [data],
  );
}

/** Shown after a suggestion from a library outside the project's libraries. */
export const OUTSIDE_SCOPE = 'not in this project’s libraries';

/** Products of libraries in the scope first, keeping the order within each group. */
export function inScopeFirst<T extends { libraryId: number }>(
  refs: readonly T[],
  scope: ReadonlySet<number> | undefined,
): T[] {
  if (!scope) return [...refs];
  return [
    ...refs.filter((r) => scope.has(r.libraryId)),
    ...refs.filter((r) => !scope.has(r.libraryId)),
  ];
}
