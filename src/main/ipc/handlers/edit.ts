/**
 * Handlers for `edit:state`, `edit:undo` and `edit:redo`; undo and redo emit `edit:changed`.
 */
import { handle } from '../handle';
import type { HandlerDeps } from '../deps';

export function registerEditHandlers(deps: HandlerDeps): void {
  const { history, isTrustedSender, emit } = deps;
  handle('edit:state', isTrustedSender, () => history.state());
  handle('edit:undo', isTrustedSender, () => {
    deps.gate.assertOpen();
    const r = history.undo();
    emit('edit:changed', r);
    return r;
  });
  handle('edit:redo', isTrustedSender, () => {
    deps.gate.assertOpen();
    const r = history.redo();
    emit('edit:changed', r);
    return r;
  });
}
