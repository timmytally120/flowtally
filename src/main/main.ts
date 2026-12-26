import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, crashReporter, dialog, safeStorage } from 'electron';
import started from 'electron-squirrel-startup';
import { APP_ID, APP_NAME } from '../shared/app-info';
import type { CalcDone } from '../shared/dto';
import { aiTestBaseUrl } from './ai/test-mode';
import { KeyStore } from './ai/key-store';
import { AiService } from './ai/service';
import { SettingsStore } from './ai/settings-store';
import { sendEvent } from './ipc/events';
import { registerIpcHandlers, type HandlerDeps } from './ipc';
import { installAppMenu } from './menu';
import { applySecurityPolicies, makeIsAppUrl, rendererSource, SenderTrust } from './security';
import { CalcService } from './calc/service';
import { ImportService } from './import/service';
import { DatabaseOpenError, DB_FILE_NAME } from './services/database';
import { listSetups, loadCalculationSetup } from './services/repositories';
import { CATALOG, loadTestCatalog } from './services/downloads/catalog';
import { EditHistory } from './services/edit-history';
import { WriteGate } from './services/write-gate';
import { AppSession } from './session';
import { openLogsFolder, saveIssueReport, setReportSecrets } from './support/actions';
import { FileLog, formatDetail, installConsoleCapture } from './support/log';
import {
  copyDatabase,
  parseSelfTestArgs,
  runSelfTest,
  type SelfTestResult,
} from './support/self-test';
import { confirmUpgrade, tellUpgrade, tellUpgradeWhenShown } from './support/upgrade';
import { onWindowGone } from './support/window-gone';
import { createMainWindow } from './window';

/** A self-test that hasn't finished by then reports a timeout (CI must never hang on it). */
const SELF_TEST_TIMEOUT_MS = 5 * 60_000;

// Tests run the unpackaged build against a throwaway profile (and optionally a test catalog).
// Both are ignored in packaged builds.
const userDataOverride = process.env.FLOWTALLY_USER_DATA;
const testMode = Boolean(userDataOverride) && !app.isPackaged;
const selfTest = parseSelfTestArgs(process.argv);
if (selfTest !== undefined) {
  // The self-test never touches the user's profile.
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'lca-self-test-')));
} else if (userDataOverride && !app.isPackaged) {
  app.setPath('userData', userDataOverride);
} else {
  // The data folder is named by the internal id, not the display name, so renaming the app
  // never moves the user's database and settings.
  app.setPath('userData', path.join(app.getPath('appData'), APP_ID));
}
app.setName(APP_NAME);
// Logs: `<userData>/logs` on Windows, `~/Library/Logs/<name>` on macOS; the self-test keeps its
// log in its throwaway profile.
if (selfTest !== undefined) app.setAppLogsPath(path.join(app.getPath('userData'), 'logs'));
else app.setAppLogsPath();
// Crash dumps stay in `crashDumps` (never uploaded); Save issue report can include them.
crashReporter.start({ uploadToServer: false });

let keyStore: KeyStore | undefined;
/** The stored API keys, redacted from every log line and report (patterns alone may miss one). */
const secrets = (): string[] => {
  try {
    const key = keyStore?.get('anthropic');
    return key ? [key] : [];
  } catch {
    return [];
  }
};
const log = new FileLog({ dir: app.getPath('logs'), secrets });
installConsoleCapture(log);
setReportSecrets(secrets);

let session: AppSession | undefined;
let calc: CalcService | undefined;
let imports: ImportService | undefined;
let ai: AiService | undefined;
let uncaughtShown = false;

process.on('uncaughtException', (e) => {
  log.error('Uncaught exception', e);
  if (selfTest !== undefined) {
    failSelfTest(`Uncaught exception: ${e.message}`);
    return;
  }
  if (!uncaughtShown) {
    uncaughtShown = true;
    dialog.showErrorBox(
      APP_NAME,
      `Something went wrong: ${e.message}\n\nDetails are in the log (Help → Open logs folder).`,
    );
  }
});
process.on('unhandledRejection', (reason) => {
  log.error('Unhandled rejection', reason);
  if (selfTest !== undefined) failSelfTest(`Unhandled rejection: ${formatDetail(reason)}`);
});
app.on('render-process-gone', (_e, wc, details) => {
  log.error('The window process stopped', details);
  const win = BrowserWindow.fromWebContents(wc);
  if (!win || win.isDestroyed()) return;
  // Never leave a blank window: offer Reload window or Quit.
  void onWindowGone(details, {
    ask: async (message, detail, buttons) =>
      (
        await dialog.showMessageBox(win, {
          type: 'error',
          title: APP_NAME,
          message,
          detail,
          buttons: [...buttons],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        })
      ).response,
    reload: () => {
      if (!wc.isDestroyed()) wc.reload();
    },
    quit: () => app.quit(),
    failSelfTest: selfTest !== undefined ? failSelfTest : undefined,
  }).catch((e: unknown) => log.error('Window recovery', e));
});
app.on('child-process-gone', (_e, details) => {
  if (details.reason !== 'clean-exit') log.warn('A helper process stopped', details);
});

// Squirrel.Windows runs the app with install/uninstall flags; quit after it has made
// shortcuts, without opening the database or a window.
if (started) {
  app.quit();
} else {
  void app.whenReady().then(() =>
    startApp().catch((e: unknown) => {
      log.error('Startup failed', e);
      if (selfTest !== undefined) {
        failSelfTest(`Startup failed: ${formatDetail(e)}`);
        return;
      }
      dialog.showErrorBox(APP_NAME, formatDetail(e));
      app.exit(1);
    }),
  );
}

async function startApp(): Promise<void> {
  log.info(
    `${APP_NAME} ${app.getVersion()} starting (Electron ${process.versions.electron}, ` +
      `${process.platform} ${process.arch}${app.isPackaged ? '' : ', unpackaged'})`,
  );
  if (selfTest !== undefined && 'error' in selfTest) {
    failSelfTest(selfTest.error);
    return;
  }
  if (selfTest !== undefined) {
    // Whatever hangs (window, worker), the self-test ends with a result.
    setTimeout(
      () => failSelfTest(`The self-test did not finish within ${SELF_TEST_TIMEOUT_MS / 1000} s`),
      SELF_TEST_TIMEOUT_MS,
    ).unref();
  }
  const source = rendererSource();
  const trust = new SenderTrust(makeIsAppUrl(source));
  applySecurityPolicies(Boolean(source.devServerUrl));

  const emit: HandlerDeps['emit'] = (event, payload) => sendEvent(event, payload, trust);
  const userData = app.getPath('userData');
  const gate = new WriteGate();
  const catalogFile = process.env.FLOWTALLY_CATALOG;
  const dbFile = path.join(userData, DB_FILE_NAME);
  if (selfTest !== undefined) await copyDatabase(path.resolve(selfTest.db), dbFile);
  try {
    session = new AppSession(
      {
        userData,
        appVersion: app.getVersion(),
        catalog: testMode && catalogFile ? loadTestCatalog(catalogFile) : CATALOG,
        onDownloadProgress: (p) => emit('downloads:progress', p),
        gate,
        // The self-test's database is itself a copy, in a throwaway profile.
        upgrades: selfTest !== undefined ? { keepCopy: false } : { confirmUpgrade },
      },
      dbFile,
    );
  } catch (err) {
    log.error('Could not open the database', err);
    if (selfTest !== undefined) throw err;
    if (err instanceof DatabaseOpenError && err.kind === 'cancelled') {
      app.quit();
      return;
    }
    dialog.showErrorBox(APP_NAME, `Could not open the database:\n${(err as Error).message}`);
    app.quit();
    return;
  }
  const current = session;
  const history = new EditHistory(() => current.database.db);
  const calcDone = new Set<(d: CalcDone) => void>();
  calc = new CalcService({
    // Bundled next to main.cjs by the Forge Vite plugin (forge.config.mts).
    workerPath: path.join(__dirname, 'calc-worker.cjs'),
    dbPath: () => current.database.path,
    onProgress: (p) => emit('calc:progress', p),
    onDone: (d) => {
      if (d.status === 'error') log.warn(`Calculation failed: ${d.error?.message ?? 'unknown'}`);
      for (const l of calcDone) l(d);
      emit('calc:done', d);
    },
    onDropped: (calcId) => emit('calc:dropped', { calcId }),
  });
  imports = new ImportService({
    workerPath: path.join(__dirname, 'import-worker.cjs'),
    dbPath: () => current.database.path,
    gate,
    onProgress: (p) => emit('import:progress', p),
    onDone: (d) => {
      // A suggest run belongs to the session that just ended.
      ai?.sessionEnded(d.sessionId);
      if (d.error) log.warn(`Import ${d.step} failed: ${d.error}`);
      emit('import:done', d);
    },
    onCommitted: (r) => {
      // The import may have replaced processes that undo entries point to.
      history.clear();
      emit('edit:changed', { state: history.state(), changed: [] });
      emit('data:changed', {
        reason: 'import',
        ...(r.libraryId !== undefined && { libraryId: r.libraryId }),
      });
    },
  });
  const calcService = calc;
  const importService = imports;
  const aiTestUrl = testMode ? aiTestBaseUrl(process.env.FLOWTALLY_AI_BASE_URL) : undefined;
  // Test runs on machines without a keychain keep the key in memory only.
  keyStore = new KeyStore(path.join(userData, 'ai-keys.json'), safeStorage, {
    memoryOnlyFallback: testMode,
  });
  ai = new AiService({
    keys: keyStore,
    settings: new SettingsStore(path.join(userData, 'ai-settings.json')),
    db: () => current.database.db,
    imports: importService,
    gate,
    onStatus: (s) => emit('ai:status', s),
    onProgress: (p) => emit('ai:progress', p),
    onDataChanged: (d) => emit('data:changed', d),
    ...(aiTestUrl !== undefined && { baseURL: aiTestUrl }),
  });
  const aiService = ai;
  current.onSwitch((info) => {
    calcService.dispose();
    importService.dispose();
    aiService.dispose();
    history.clear();
    emit('edit:changed', { state: history.state(), changed: [] });
    emit('db:changed', info);
    tellUpgrade(current.upgrade, info.dbPath);
  });
  registerIpcHandlers({
    session: current,
    calc: calcService,
    imports: importService,
    ai: aiService,
    history,
    gate,
    isTrustedSender: trust.isTrustedSender,
    emit,
    testMode,
    resourcesDir: app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources'),
    log,
  });

  installAppMenu({
    openLogs: () => void openLogsFolder().catch((e: unknown) => log.error('Open logs', e)),
    saveReport: () =>
      void saveIssueReport(current, BrowserWindow.getFocusedWindow() ?? undefined).catch(
        (e: unknown) => {
          log.error('Save issue report', e);
          dialog.showErrorBox(APP_NAME, `Could not save the report:\n${formatDetail(e)}`);
        },
      ),
  });

  const win = createMainWindow(source, trust, { show: selfTest === undefined, testMode });
  if (selfTest !== undefined) {
    const result = await runSelfTest(selfTest, {
      appName: APP_NAME,
      versions: versions(),
      findSetup: (name) => {
        const db = current.database.db;
        const item = listSetups(db).find((s) => s.name === name);
        return item ? loadCalculationSetup(db, item.id) : undefined;
      },
      calculate: (setup) =>
        new Promise<CalcDone>((resolve) => {
          // `calc:done` always arrives after `run` returns (the worker answers asynchronously).
          const listener = (d: CalcDone): void => {
            if (d.calcId !== calcId) return;
            calcDone.delete(listener);
            resolve(d);
          };
          calcDone.add(listener);
          const calcId = calcService.run({ setup });
        }),
      checkRenderer: () => checkRenderer(win),
    });
    await finishSelfTest(selfTest.out, result);
    return;
  }
  tellUpgradeWhenShown(win, current.upgrade, dbFile);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow(source, trust, { testMode });
  });
}

function versions(): Record<string, string> {
  return {
    app: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: `${process.platform}-${process.arch}`,
  };
}

/** Waits for the hidden window to load and render the frame, then asks main for the app info. */
async function checkRenderer(win: BrowserWindow) {
  if (win.webContents.isLoading()) {
    await new Promise<void>((resolve, reject) => {
      win.webContents.once('did-finish-load', () => resolve());
      win.webContents.once('did-fail-load', (_e, code, desc) =>
        reject(new Error(`The window failed to load (${code} ${desc})`)),
      );
    });
  }
  // The app frame renders asynchronously; give it up to 15 s.
  const script = `new Promise((resolve) => {
    const started = Date.now();
    const fail = (rendered) => resolve({ title: document.title, schemaVersion: -1, rendered });
    const poll = () => {
      try {
        const rendered = document.body.innerText.includes(${JSON.stringify(APP_NAME)});
        if (rendered || Date.now() - started > 15000) {
          window.lca.invoke('app:getInfo').then(
            (info) => resolve({ title: document.title, schemaVersion: info.schemaVersion, rendered }),
            () => fail(false),
          );
        } else setTimeout(poll, 100);
      } catch {
        fail(false);
      }
    };
    poll();
  })`;
  return (await win.webContents.executeJavaScript(script)) as {
    title: string;
    schemaVersion: number;
    rendered: boolean;
  };
}

/** Ends a self-test that couldn't produce a result the normal way. */
function failSelfTest(error: string): void {
  const out = selfTest === undefined ? undefined : selfTest.out;
  void finishSelfTest(out, { ok: false, error, durationMs: 0, versions: versions() }).catch(() =>
    app.exit(1),
  );
}

let selfTestFinished = false;

async function finishSelfTest(out: string | undefined, result: SelfTestResult): Promise<void> {
  if (selfTestFinished) return;
  selfTestFinished = true;
  const text = JSON.stringify({ ...result, log: log.file }, null, 2);
  log.info(`Self-test ${result.ok ? 'passed' : 'failed'}`, text);
  if (out !== undefined) {
    await fs.promises.mkdir(path.dirname(path.resolve(out)), { recursive: true });
    await fs.promises.writeFile(out, text);
  }
  try {
    shutdown();
  } catch (e) {
    log.error('Self-test shutdown', e);
  }
  removeSelfTestProfile(result.ok);
  app.exit(result.ok ? 0 : 1);
}

/**
 * Deletes the throwaway profile's database copy, and after a pass the whole profile (if Chromium
 * let go of it). A failed run keeps its log, whose path the result names.
 */
function removeSelfTestProfile(passed: boolean): void {
  const dir = app.getPath('userData');
  const db = path.join(dir, DB_FILE_NAME);
  for (const f of [db, `${db}-wal`, `${db}-shm`]) fs.rmSync(f, { force: true });
  if (!passed) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Chromium may still hold cache files; the OS cleans the temp folder.
  }
}

function shutdown(): void {
  calc?.dispose();
  ai?.dispose();
  imports?.shutdown();
  session?.close();
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  shutdown();
});
