import type { EditState } from '../../shared/dto';

/**
 * What the top bar's Undo or Redo button does next, as its click does: the open editor's
 * unsaved edits first, then the app-level history of saves.
 */
export function undoButtonState(
  dir: 'undo' | 'redo',
  draftCan: boolean,
  app: EditState,
): { enabled: boolean; title: string } {
  const verb = dir === 'undo' ? 'Undo' : 'Redo';
  const keys = dir === 'undo' ? 'Ctrl+Z' : 'Ctrl+Y';
  if (draftCan) return { enabled: true, title: `${verb} unsaved edit (${keys})` };
  const can = dir === 'undo' ? app.canUndo : app.canRedo;
  const label = dir === 'undo' ? app.undoLabel : app.redoLabel;
  return { enabled: can, title: label ? `${verb}: ${label} (${keys})` : `${verb} (${keys})` };
}
