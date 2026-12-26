import { describe, expect, it } from 'vitest';
import { addToast, MAX_TOASTS, type Toast } from './toast-list';

const toast = (id: number, kind: Toast['kind'], message: string): Toast => ({ id, kind, message });
const ids = (list: readonly Toast[]) => list.map((t) => t.id);

describe('addToast', () => {
  it('shows a repeated message once, wherever it is in the list', () => {
    const list = [toast(2, 'info', 'Copied'), toast(1, 'info', 'Saved')];
    // The new id matters: the old message's timer must not close the new one.
    expect(ids(addToast(list, toast(3, 'info', 'Saved')))).toEqual([3, 2]);
    expect(ids(addToast([toast(1, 'error', 'A')], toast(2, 'error', 'A')))).toEqual([2]);
  });

  it('keeps different messages, newest first', () => {
    // Deleting a library: the notice about dropped edits comes just before the confirmation.
    const list = addToast([toast(1, 'info', 'Dropped your edits')], toast(2, 'info', 'Deleted'));
    expect(ids(list)).toEqual([2, 1]);
  });

  it('keeps an error and a confirmation with the same text apart', () => {
    expect(ids(addToast([toast(1, 'error', 'X')], toast(2, 'info', 'X')))).toEqual([2, 1]);
  });

  it('drops the oldest beyond the maximum', () => {
    let list: Toast[] = [];
    for (let i = 1; i <= MAX_TOASTS + 1; i++) list = addToast(list, toast(i, 'error', `m${i}`));
    expect(ids(list)).toEqual([6, 5, 4, 3, 2]);
  });
});
