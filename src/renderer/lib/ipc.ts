import type { Channel, IpcArgs, IpcResponse } from '../../shared/ipc';

/** Typed call into main through the preload bridge. */
export function invoke<C extends Channel>(
  channel: C,
  ...args: IpcArgs<C>
): Promise<IpcResponse<C>> {
  return window.lca.invoke(channel, ...args);
}

/**
 * The user-facing part of an IPC error. Electron wraps handler errors as
 * `Error invoking remote method 'x': Error: <message>`; only `<message>` matters to the user.
 */
export function errorMessage(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  const m = /^Error invoking remote method '[^']*': (?:\w*Error: )?([\s\S]*)$/.exec(raw);
  return (m?.[1] ?? raw).trim();
}
