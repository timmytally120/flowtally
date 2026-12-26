import { describe, expect, it, vi } from 'vitest';
import { describeGoneReason, onWindowGone, type WindowGoneDeps } from './window-gone';

function deps(choice: number, extra: Partial<WindowGoneDeps> = {}) {
  return {
    ask: vi.fn(() => Promise.resolve(choice)),
    reload: vi.fn(),
    quit: vi.fn(),
    ...extra,
  };
}

describe('onWindowGone', () => {
  it('ignores a clean exit', async () => {
    const d = deps(0);
    await onWindowGone({ reason: 'clean-exit', exitCode: 0 }, d);
    expect(d.ask).not.toHaveBeenCalled();
    expect(d.reload).not.toHaveBeenCalled();
    expect(d.quit).not.toHaveBeenCalled();
  });

  it('reloads the window when the user picks Reload window', async () => {
    const d = deps(0);
    await onWindowGone({ reason: 'crashed', exitCode: 1 }, d);
    expect(d.ask).toHaveBeenCalledWith(
      'The window stopped working: it crashed.',
      expect.stringContaining('Unsaved changes'),
      ['Reload window', 'Quit'],
    );
    expect(d.reload).toHaveBeenCalledOnce();
    expect(d.quit).not.toHaveBeenCalled();
  });

  it('quits when the user picks Quit (or closes the box)', async () => {
    const d = deps(1);
    await onWindowGone({ reason: 'oom' }, d);
    expect(d.quit).toHaveBeenCalledOnce();
    expect(d.reload).not.toHaveBeenCalled();
  });

  it('fails the self-test instead of asking', async () => {
    const failSelfTest = vi.fn();
    const d = deps(0, { failSelfTest });
    await onWindowGone({ reason: 'killed' }, d);
    expect(failSelfTest).toHaveBeenCalledWith(
      'The window process stopped: it was ended by the system or another program',
    );
    expect(d.ask).not.toHaveBeenCalled();
    expect(d.reload).not.toHaveBeenCalled();
  });
});

describe('describeGoneReason', () => {
  it('names known reasons and passes unknown ones on', () => {
    expect(describeGoneReason('launch-failed')).toBe('it could not start');
    expect(describeGoneReason('something-new')).toBe('reason: something-new');
  });
});
