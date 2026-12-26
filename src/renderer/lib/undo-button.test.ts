import { describe, expect, it } from 'vitest';
import { undoButtonState } from './undo-button';

const none = { canUndo: false, canRedo: false };
const saves = {
  canUndo: true,
  canRedo: true,
  undoLabel: 'Edit process "Steel sheet"',
  redoLabel: 'Create stage "Bottle"',
};

describe('undoButtonState', () => {
  it('is disabled with nothing to undo', () => {
    expect(undoButtonState('undo', false, none)).toEqual({
      enabled: false,
      title: 'Undo (Ctrl+Z)',
    });
    expect(undoButtonState('redo', false, none)).toEqual({
      enabled: false,
      title: 'Redo (Ctrl+Y)',
    });
  });

  it('names the unsaved edit when only the open draft can undo', () => {
    expect(undoButtonState('undo', true, none)).toEqual({
      enabled: true,
      title: 'Undo unsaved edit (Ctrl+Z)',
    });
    expect(undoButtonState('redo', true, none)).toEqual({
      enabled: true,
      title: 'Redo unsaved edit (Ctrl+Y)',
    });
  });

  it('names the save when only the app history can undo', () => {
    expect(undoButtonState('undo', false, saves)).toEqual({
      enabled: true,
      title: 'Undo: Edit process "Steel sheet" (Ctrl+Z)',
    });
    expect(undoButtonState('redo', false, saves)).toEqual({
      enabled: true,
      title: 'Redo: Create stage "Bottle" (Ctrl+Y)',
    });
  });

  it('names the unsaved edit, which a click reaches first, when both can', () => {
    expect(undoButtonState('undo', true, saves).title).toBe('Undo unsaved edit (Ctrl+Z)');
    expect(undoButtonState('redo', true, saves).title).toBe('Redo unsaved edit (Ctrl+Y)');
  });
});
