/**
 * Library create, rename, delete and default method, and the import history
 * (`library:create|rename|dependents|delete|set-default-method`, `imports:*`).
 * Writes are refused while an import holds the database (the write gate).
 */
import * as api from '../../services/library-api';
import { getImport, listImportDiagnostics, listImports } from '../../services/repositories';
import { handle } from '../handle';
import type { HandlerDeps } from '../deps';

export function registerLibraryHandlers(deps: HandlerDeps): void {
  const { isTrustedSender, session } = deps;
  const db = () => session.database.db;

  handle('library:create', isTrustedSender, (r) => {
    deps.gate.assertOpen();
    const info = api.libraryCreate(db(), r);
    // Nothing on the undo stack can point at a new library, so the history stays.
    deps.emit('data:changed', { reason: 'library-created', libraryId: info.id });
    return info;
  });
  handle('library:rename', isTrustedSender, (r) => {
    deps.gate.assertOpen();
    const info = api.libraryRename(db(), r);
    // Undo snapshots of setups name their libraries; restoring one would bring the old name back.
    deps.history.clear();
    deps.emit('edit:changed', { state: deps.history.state(), changed: [] });
    deps.emit('data:changed', { reason: 'library-renamed', libraryId: info.id });
    return info;
  });
  handle('library:dependents', isTrustedSender, (r) => api.libraryDependentsOf(db(), r));
  handle('library:delete', isTrustedSender, (r) => {
    deps.gate.assertOpen();
    api.libraryDelete(db(), r);
    // Undo entries may point into the deleted library.
    deps.history.clear();
    deps.emit('edit:changed', { state: deps.history.state(), changed: [] });
    deps.emit('data:changed', { reason: 'library-deleted', libraryId: r.id });
  });
  handle('library:set-default-method', isTrustedSender, (r) => {
    deps.gate.assertOpen();
    const info = api.librarySetDefaultMethod(db(), r);
    deps.emit('data:changed', { reason: 'library-defaults', libraryId: info.id });
    return info;
  });
  handle('imports:list', isTrustedSender, () => listImports(db()));
  handle('imports:get', isTrustedSender, (r) => getImport(db(), r.id));
  handle('imports:diagnostics', isTrustedSender, (q) => listImportDiagnostics(db(), q));
}
