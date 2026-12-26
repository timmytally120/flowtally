import path from 'node:path';
import { BrowserWindow, dialog } from 'electron';
import { APP_NAME } from '../shared/app-info';
import { TEST_MODE_ARG } from '../shared/ipc';
import type { RendererSource, SenderTrust } from './sender-trust';

export function createMainWindow(
  source: RendererSource,
  trust: SenderTrust,
  opts: { show?: boolean; testMode?: boolean } = {},
): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 500,
    title: APP_NAME,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      // The preload exposes this as `window.lca.testMode` (unpackaged test runs only).
      additionalArguments: opts.testMode ? [TEST_MODE_ARG] : [],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  // The packaged self-test keeps the window hidden.
  if (opts.show !== false) win.once('ready-to-show', () => win.show());
  // Only this window's top frame may call IPC (`SenderTrust.isTrustedSender`).
  trust.register(win.webContents);
  // No new windows, and no navigation away from the app's own pages.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const blockForeign = (event: Electron.Event, url: string): void => {
    if (!trust.isAppUrl(url)) event.preventDefault();
  };
  win.webContents.on('will-navigate', blockForeign);
  win.webContents.on('will-redirect', blockForeign);
  // The app has no frames (CSP `frame-src 'none'`); this also stops any sub-frame navigating.
  win.webContents.on('will-frame-navigate', (details) => {
    if (!details.isMainFrame || !trust.isAppUrl(details.url)) details.preventDefault();
  });
  guardUnsavedDrafts(win);

  if (source.devServerUrl) {
    void win.loadURL(source.devServerUrl);
  } else {
    void win.loadFile(source.indexHtml);
  }
  return win;
}

/**
 * The renderer blocks unloading while editors hold unsaved drafts (`beforeunload`). Closing the
 * window (also File → Quit, Cmd+Q) or reloading it then asks first; Cancel keeps the window, and a
 * cancelled close also cancels the quit.
 */
function guardUnsavedDrafts(win: BrowserWindow): void {
  // `close` comes before the page's `beforeunload`, so it tells a close from a reload.
  let closing = false;
  win.on('close', () => {
    closing = true;
  });
  win.webContents.on('will-prevent-unload', (event) => {
    const verb = closing ? 'Close' : 'Reload';
    closing = false;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      title: APP_NAME,
      message: 'Unsaved changes in open editors will be lost.',
      detail: 'Save them first, or discard them.',
      buttons: [`${verb} anyway`, 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    // Preventing the default ignores the page's objection and goes ahead.
    if (choice === 0) event.preventDefault();
  });
}
