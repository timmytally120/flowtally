import { useCallback, useEffect, useState } from 'react';
import { NavLink } from 'react-router';
import { LINKS, TEST_IDS } from '../../shared/testids';
import { useAppState } from '../lib/app-state';
import {
  activeUndoScope,
  hasUnsavedDrafts,
  onDraftsDropped,
  useActiveUndoState,
} from '../lib/draft';
import { droppedDraftsMessage } from '../lib/draft-notice';
import { invoke } from '../lib/ipc';
import { isTyping, useShortcut } from '../lib/shortcuts';
import { applyTheme, loadTheme, THEME_CHOICES, type ThemeChoice } from '../lib/theme';
import { undoButtonState } from '../lib/undo-button';
import { ToastRegion, useToasts } from './Toasts';

const THEME_LABEL: Record<ThemeChoice, string> = {
  system: 'Theme: system',
  light: 'Theme: light',
  dark: 'Theme: dark',
};

/** Database actions, app-level undo/redo and the theme switch. */
export function TopBar() {
  const app = useAppState();
  const toasts = useToasts();
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme);
  const [recent, setRecent] = useState<string[]>([]);

  useEffect(() => applyTheme(theme), [theme]);
  // Unsaved edits of an object deleted elsewhere can't be shown any more: say they were dropped.
  useEffect(() => onDraftsDropped((d) => toasts.info(droppedDraftsMessage(d))), [toasts]);
  const loadRecent = useCallback(() => {
    invoke('db:recent')
      .then(setRecent)
      .catch(() => setRecent([]));
  }, []);
  useEffect(() => loadRecent(), [loadRecent, app.info?.dbPath]);

  const confirmLeave = () =>
    !hasUnsavedDrafts() ||
    window.confirm('Unsaved changes in open editors will be lost. Open another database anyway?');
  // A database that was not found has left the recent list (main): show the list as it is now.
  const openFailed = (e: unknown) => {
    toasts.error(e, 'Could not open the database');
    loadRecent();
  };
  const open = (create: boolean) => {
    if (!confirmLeave()) return;
    app.openDb({ create }).catch(openFailed);
  };
  const openRecent = (path: string) => {
    if (path === '' || path === app.info?.dbPath || !confirmLeave()) return;
    app.openDb({ path }).catch(openFailed);
  };
  // A draft's own history first; then, in a text field, the field's native undo;
  // otherwise the app-level history of saved changes.
  const undo = (e?: KeyboardEvent) => {
    const scope = activeUndoScope();
    if (scope?.canUndo()) return scope.undo();
    if (e && isTyping(e)) return false;
    if (!app.edit.canUndo) return;
    app.undo().catch((e: unknown) => toasts.error(e, 'Undo failed'));
  };
  const redo = (e?: KeyboardEvent) => {
    const scope = activeUndoScope();
    if (scope?.canRedo()) return scope.redo();
    if (e && isTyping(e)) return false;
    if (!app.edit.canRedo) return;
    app.redo().catch((e: unknown) => toasts.error(e, 'Redo failed'));
  };
  // The buttons say what a click does next: the open draft's edit first, as the click.
  const draftCan = useActiveUndoState();
  const undoBtn = undoButtonState('undo', draftCan.canUndo, app.edit);
  const redoBtn = undoButtonState('redo', draftCan.canRedo, app.edit);
  useShortcut('Ctrl+Z', undo);
  useShortcut('Ctrl+Y', redo);
  useShortcut('Ctrl+Shift+Z', redo);

  return (
    <header className="top-bar" data-testid={TEST_IDS.topBar}>
      <div className="top-group" role="group" aria-label="Database">
        <button
          type="button"
          className="btn"
          onClick={() => open(false)}
          data-testid={TEST_IDS.openDb}
        >
          Open database…
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => open(true)}
          data-testid={TEST_IDS.newDb}
        >
          New database…
        </button>
        {recent.length > 1 && (
          <select
            className="select top-recent"
            aria-label="Recent databases"
            value=""
            onChange={(e) => openRecent(e.target.value)}
            data-testid={TEST_IDS.recentDb}
          >
            <option value="">Recent…</option>
            {recent
              .filter((p) => p !== app.info?.dbPath)
              .map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
          </select>
        )}
      </div>
      <div className="top-group" role="group" aria-label="History">
        <button
          type="button"
          className="btn"
          onClick={() => undo()}
          disabled={!undoBtn.enabled}
          title={undoBtn.title}
          data-testid={TEST_IDS.undo}
        >
          Undo
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => redo()}
          disabled={!redoBtn.enabled}
          title={redoBtn.title}
          data-testid={TEST_IDS.redo}
        >
          Redo
        </button>
      </div>
      <div className="top-spacer">
        <ToastRegion />
      </div>
      <button
        type="button"
        className="btn btn-ghost"
        onClick={() => setTheme(THEME_CHOICES[(THEME_CHOICES.indexOf(theme) + 1) % 3]!)}
        data-testid={TEST_IDS.themeToggle}
        data-theme-choice={theme}
      >
        {THEME_LABEL[theme]}
      </button>
      <NavLink
        to={LINKS.settings()}
        className={({ isActive }) => (isActive ? 'btn btn-ghost btn-active' : 'btn btn-ghost')}
        title="Settings"
        data-testid={TEST_IDS.settingsLink}
      >
        Settings
      </NavLink>
    </header>
  );
}
