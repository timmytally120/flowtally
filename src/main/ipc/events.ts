import { BrowserWindow } from 'electron';
import type { IpcEvent, IpcEvents } from '../../shared/ipc';
import type { SenderTrust } from '../sender-trust';

/** Sends an event to every app window whose current page is the app's own renderer. */
export function sendEvent<E extends IpcEvent>(
  event: E,
  payload: IpcEvents[E],
  trust: SenderTrust,
): void {
  for (const win of BrowserWindow.getAllWindows()) {
    const wc = win.webContents;
    if (wc.isDestroyed() || !trust.isAppContents(wc) || !trust.isAppUrl(wc.getURL())) continue;
    wc.send(event, payload);
  }
}
