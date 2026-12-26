import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import type { Channel, IpcRequest, IpcResponse } from '../../shared/ipc';

/** True when the call comes from the top frame of an app window showing the app's own page. */
export type TrustedSender = (event: IpcMainInvokeEvent) => boolean;

/**
 * Registers a typed handler for one contract channel. Calls from any other sender (another
 * `webContents`, a sub-frame, a page that is not the app's renderer) are rejected.
 */
export function handle<C extends Channel>(
  channel: C,
  isTrustedSender: TrustedSender,
  fn: (
    request: IpcRequest<C>,
    event: IpcMainInvokeEvent,
  ) => IpcResponse<C> | Promise<IpcResponse<C>>,
): void {
  ipcMain.handle(channel, (event, request: IpcRequest<C>) => {
    if (!isTrustedSender(event)) {
      throw new Error(`Rejected IPC "${channel}" from untrusted sender`);
    }
    return fn(request, event);
  });
}
