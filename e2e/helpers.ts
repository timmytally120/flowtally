import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, type ElectronApplication, type Page } from '@playwright/test';

export const appDir = path.resolve(__dirname, '..');

export interface LaunchedApp {
  app: ElectronApplication;
  page: Page;
  /** The throwaway userData folder; its `flowtally.db` is the database the app opens. */
  userData: string;
  dbPath: string;
  close(): Promise<void>;
}

/**
 * Starts the unpackaged build against a fresh profile. `prepare` runs before launch and can put a
 * database at `dbPath` (e.g. the demo or golden fixture). `extraEnv` adds environment variables,
 * e.g. `FLOWTALLY_CATALOG` (a test catalog, honoured only in unpackaged test runs).
 */
export async function launchApp(
  prepare?: (dbPath: string) => void | Promise<void>,
  extraEnv: Record<string, string> = {},
): Promise<LaunchedApp> {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-e2e-'));
  const dbPath = path.join(userData, 'flowtally.db');
  await prepare?.(dbPath);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  }
  Object.assign(env, extraEnv);
  env.FLOWTALLY_USER_DATA = userData;
  const app = await _electron.launch({ args: ['.'], cwd: appDir, env });
  // Closing with unsaved drafts asks first; tests answer "Close anyway" so none hangs on the
  // native dialog (the close guard's own test stubs it differently).
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBoxSync = () => 0;
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return {
    app,
    page,
    userData,
    dbPath,
    close: async () => {
      await app.close().catch(() => undefined);
      for (let i = 0; i < 5; i++) {
        try {
          fs.rmSync(userData, { recursive: true, force: true });
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 300));
        }
      }
    },
  };
}
