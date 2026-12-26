import path from 'node:path';
import { BrowserWindow, dialog, shell } from 'electron';
import { APP_NAME } from '../../shared/app-info';
import type { DatabaseUpgrade } from '../services/database';
import { asksFirst, upgradeAnswer, upgradeQuestion } from './upgrade-text';

const focused = (): BrowserWindow | undefined =>
  BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];

/** Asks before a large database is copied and upgraded, because the app waits for it. */
export function confirmUpgrade(file: string, bytes: number): boolean {
  if (!asksFirst(bytes)) return true;
  const win = focused();
  // At startup there is no window yet, and no other database to go back to.
  const startup = win === undefined;
  const options = {
    type: 'question' as const,
    title: APP_NAME,
    ...upgradeQuestion(path.basename(file), bytes, startup),
    buttons: ['Upgrade', startup ? 'Quit' : 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  };
  return (win ? dialog.showMessageBoxSync(win, options) : dialog.showMessageBoxSync(options)) === 0;
}

/** As `tellUpgrade`, once `win` is on screen: a message box can't belong to a hidden window. */
export function tellUpgradeWhenShown(
  win: BrowserWindow,
  upgrade: DatabaseUpgrade | undefined,
  file: string,
): void {
  if (win.isVisible()) tellUpgrade(upgrade, file);
  else win.once('show', () => tellUpgrade(upgrade, file));
}

/** Says that a database was upgraded and where the copy of the old one is. */
export function tellUpgrade(upgrade: DatabaseUpgrade | undefined, file: string): void {
  if (!upgrade) return;
  const options = {
    type: 'info' as const,
    title: APP_NAME,
    ...upgradeAnswer(path.basename(file), upgrade.copyPath),
    buttons: ['OK', 'Show the copy'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const win = focused();
  void (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options))
    .then(({ response }) => {
      if (response === 1) shell.showItemInFolder(upgrade.copyPath);
    })
    .catch((e: unknown) => console.error('Upgrade message', e));
}
