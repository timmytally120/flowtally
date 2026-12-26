import { useCallback, useEffect, useRef, useState } from 'react';
import type { Channel, IpcArgs, IpcEvent, IpcEvents, IpcResponse } from '../../shared/ipc';
import type { ChangeKind } from '../../shared/dto';
import { useAppState } from './app-state';
import { errorMessage, invoke } from './ipc';

export interface InvokeState<T> {
  data: T | undefined;
  error: string | undefined;
  loading: boolean;
  /** Calls again with the same arguments (a property, so it can be destructured). */
  reload: () => void;
}

/**
 * Calls `channel` and keeps the response. Re-runs when `deps` change, after `reload()`, and when
 * saved data of one of `refreshOn` kinds changes (or another database is opened). Pass `skip` to
 * hold the call (e.g. while an id is missing). Stale responses are dropped.
 */
export function useInvoke<C extends Channel>(
  channel: C,
  args: IpcArgs<C>,
  deps: readonly unknown[],
  options: { skip?: boolean; refreshOn?: readonly ChangeKind[] | 'all' } = {},
): InvokeState<IpcResponse<C>> {
  const [data, setData] = useState<IpcResponse<C>>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(!options.skip);
  const [tick, setTick] = useState(0);
  const version = useChangeVersion(options.refreshOn ?? []);
  const argsRef = useRef(args);
  argsRef.current = args;

  useEffect(() => {
    if (options.skip) {
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    invoke(channel, ...argsRef.current)
      .then((r) => {
        if (!live) return;
        setData(r);
        setError(undefined);
      })
      .catch((e: unknown) => {
        if (live) setError(errorMessage(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
    // The dependency list is the caller's `deps` plus what changes the call.
  }, [channel, tick, version, options.skip, ...deps]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload };
}

/** Subscribes to a main → renderer event for the component's lifetime. */
export function useEvent<E extends IpcEvent>(
  event: E,
  handler: (payload: IpcEvents[E]) => void,
): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => window.lca.on(event, (p) => ref.current(p)), [event]);
}

/**
 * A number that grows whenever saved data of the given kinds changes (save, delete, undo, redo),
 * another database is opened, or data changed outside the edit history (an import, a library
 * renamed or deleted, new mapping rules). Use it as an effect dependency to reload.
 */
export function useChangeVersion(kinds: readonly ChangeKind[] | 'all'): number {
  const { versions } = useAppState();
  const always = versions.db + versions.data;
  if (kinds === 'all') {
    return (
      always +
      versions.process +
      versions.stage +
      versions.setup +
      versions.parameters +
      versions['database-parameters'] +
      versions['goal-scope'] +
      versions.interpretation +
      versions['project-libraries'] +
      versions.method
    );
  }
  return kinds.reduce((sum, k) => sum + versions[k], always);
}
