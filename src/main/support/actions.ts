/**
 * Support actions shared by the IPC handlers and the Help menu: versions and folders, opening the
 * logs folder, and saving the issue report (logs, crash dumps and system info; no data files).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, dialog, shell } from 'electron';
import { APP_NAME } from '../../shared/app-info';
import type { SaveReportResult, SupportInfo } from '../../shared/dto';
import type { AppSession } from '../session';
import { buildReport, reportFileName, withoutHome } from './report';

/** Strings that must never reach a log or report (the stored API keys); set by main at startup. */
let secretSource: () => readonly string[] = () => [];

export function setReportSecrets(source: () => readonly string[]): void {
  secretSource = source;
}

export function supportInfo(): SupportInfo {
  return {
    appName: APP_NAME,
    appVersion: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    osVersion: `${os.type()} ${os.release()}`,
    packaged: app.isPackaged,
    userDataDir: app.getPath('userData'),
    logsDir: app.getPath('logs'),
    crashDumpsDir: app.getPath('crashDumps'),
  };
}

export async function openLogsFolder(): Promise<void> {
  const dir = app.getPath('logs');
  fs.mkdirSync(dir, { recursive: true });
  const error = await shell.openPath(dir);
  if (error) throw new Error(`Could not open the logs folder: ${error}`);
}

function databaseFacts(session: AppSession | undefined): Record<string, unknown> {
  if (!session) return {};
  const info = session.info();
  let bytes: number | undefined;
  try {
    bytes = fs.statSync(info.dbPath).size;
  } catch {
    bytes = undefined;
  }
  return {
    database: { path: withoutHome(info.dbPath), schemaVersion: info.schemaVersion, bytes },
  };
}

/**
 * Saves the issue report. Without `filePath` a save dialog asks where (`undefined` if cancelled);
 * callers pass a path only in unpackaged test runs. Crash dumps only with `includeCrashDumps`.
 */
export async function saveIssueReport(
  session: AppSession | undefined,
  win: BrowserWindow | undefined,
  opts: { filePath?: string; includeCrashDumps?: boolean } = {},
): Promise<SaveReportResult | undefined> {
  let target = opts.filePath;
  if (target === undefined) {
    const dialogOpts = {
      title: 'Save issue report',
      defaultPath: path.join(app.getPath('desktop'), reportFileName(new Date())),
      filters: [{ name: 'Zip archive', extensions: ['zip'] }],
    };
    const r = win
      ? await dialog.showSaveDialog(win, dialogOpts)
      : await dialog.showSaveDialog(dialogOpts);
    if (r.canceled || !r.filePath) return undefined;
    target = r.filePath;
  }
  const info = supportInfo();
  const { zip, files } = buildReport({
    logsDir: info.logsDir,
    crashDumpsDir: info.crashDumpsDir,
    includeCrashDumps: opts.includeCrashDumps === true,
    secrets: secretSource(),
    system: {
      ...info,
      userDataDir: withoutHome(info.userDataDir),
      logsDir: withoutHome(info.logsDir),
      crashDumpsDir: withoutHome(info.crashDumpsDir),
      ...databaseFacts(session),
      createdAt: new Date().toISOString(),
      memory: { totalBytes: os.totalmem(), freeBytes: os.freemem() },
      cpus: os.cpus().length,
    },
  });
  fs.writeFileSync(target, zip);
  return { path: target, files, bytes: zip.length };
}
