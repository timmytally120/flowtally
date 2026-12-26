import { BrowserWindow, dialog, type IpcMainInvokeEvent } from 'electron';
import { APP_NAME } from '../../../shared/app-info';
import { DatabaseOpenError } from '../../services/database';
import { handle } from '../handle';
import type { HandlerDeps } from '../deps';

const DB_FILTERS = [{ name: `${APP_NAME} database`, extensions: ['db', 'sqlite'] }];

async function askPath(create: boolean, event: IpcMainInvokeEvent): Promise<string | undefined> {
  const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
  if (create) {
    const r = win
      ? await dialog.showSaveDialog(win, { title: 'New database', filters: DB_FILTERS })
      : await dialog.showSaveDialog({ title: 'New database', filters: DB_FILTERS });
    return r.canceled ? undefined : r.filePath;
  }
  const opts = {
    title: 'Open database',
    filters: DB_FILTERS,
    properties: ['openFile' as const],
  };
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  return r.canceled ? undefined : r.filePaths[0];
}

/** `app:getInfo`, `db:open` and `db:recent`. */
export function registerDbHandlers(deps: HandlerDeps): void {
  const { session, isTrustedSender } = deps;
  handle('app:getInfo', isTrustedSender, () => session.info());
  handle('db:recent', isTrustedSender, () => session.recent());
  handle('db:open', isTrustedSender, async (req, event) => {
    let file: string | undefined;
    if (req.path !== undefined) {
      // A path from the renderer is only honoured for files the user opened before (or in tests).
      if (!deps.testMode && !session.recent().includes(req.path)) {
        throw new Error('Choose the database with the Open dialog');
      }
      file = req.path;
    } else {
      file = await askPath(req.create === true, event);
    }
    if (file === undefined) return undefined;
    if (deps.imports.writing) {
      throw new Error('An import is being saved. Wait for it before opening another database.');
    }
    try {
      return session.open(file, req.create === true ? 'create' : 'open');
    } catch (err) {
      // The user answered Cancel to the upgrade: nothing to report.
      if (err instanceof DatabaseOpenError && err.kind === 'cancelled') return undefined;
      throw err;
    }
  });
}
