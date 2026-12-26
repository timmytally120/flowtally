/**
 * Handlers for libraries, units, processes, product stages, methods, setups, parameters, goal and
 * scope, and search. Saves, creates and deletes record an `EditHistory` entry and emit
 * `edit:changed`.
 * The logic lives in `services/data-api.ts`.
 */
import * as api from '../../services/data-api';
import { handle } from '../handle';
import type { HandlerDeps } from '../deps';

export function registerDataHandlers(deps: HandlerDeps): void {
  const { session, isTrustedSender } = deps;
  const db = () => session.database.db;
  /** Context of a write: refused while an import holds the database. */
  const ctx = (): api.DataContext => {
    deps.gate.assertOpen();
    return {
      db: db(),
      history: deps.history,
      changed: (payload) => deps.emit('edit:changed', payload),
    };
  };

  handle('library:list', isTrustedSender, () => api.libraryList(db()));
  handle('units:list', isTrustedSender, () => api.unitList(db()));
  handle('data:exists', isTrustedSender, (r) => api.objectsExist(db(), r.refs));

  handle('process:list', isTrustedSender, (q) => api.processList(db(), q));
  handle('process:categories', isTrustedSender, (r) => api.processCategoryList(db(), r.libraryId));
  handle('process:get', isTrustedSender, (r) => api.processGet(db(), r.id));
  handle('process:save', isTrustedSender, (r) => api.processSave(ctx(), r.id, r.process));
  handle('process:create', isTrustedSender, (r) =>
    api.processCreate(ctx(), r.libraryId, r.process),
  );
  handle('process:copy', isTrustedSender, (r) => api.processCopy(ctx(), r.id, r.toLibraryId));
  handle('process:dependents', isTrustedSender, (r) => api.processDependents(db(), r.id));
  handle('process:delete', isTrustedSender, (r) => api.processDelete(ctx(), r.id));

  handle('stage:list', isTrustedSender, (q) => api.stageList(db(), q));
  handle('stage:get', isTrustedSender, (r) => api.stageGet(db(), r.id));
  handle('stage:save', isTrustedSender, (r) => api.stageSave(ctx(), r.id, r.stage));
  handle('stage:create', isTrustedSender, (r) => api.stageCreate(ctx(), r.libraryId, r.stage));
  handle('waste-types:list', isTrustedSender, () => api.wasteTypeList(db()));
  handle('stage:copy', isTrustedSender, (r) => api.stageCopy(ctx(), r.id, r.toLibraryId));
  handle('names:taken', isTrustedSender, (r) => api.namesTaken(db(), r));
  handle('stage:dependents', isTrustedSender, (r) => api.stageDependents(db(), r.id));
  handle('stage:delete', isTrustedSender, (r) => api.stageDelete(ctx(), r.id));

  handle('method:list', isTrustedSender, () => api.methodList(db()));
  handle('method:get', isTrustedSender, (r) => api.methodGet(db(), r.id));
  handle('method:factors', isTrustedSender, (r) => api.methodFactors(db(), r));
  handle('method:copy', isTrustedSender, (r) => api.methodCopy(ctx(), r.id, r.toLibraryId, r.name));
  handle('method:delete', isTrustedSender, (r) => api.methodDelete(ctx(), r.id));
  handle('method:save-factor', isTrustedSender, (r) =>
    api.methodFactorSave(ctx(), r.id, r.impactCategory, r.factor, r.factorId),
  );
  handle('method:delete-factor', isTrustedSender, (r) =>
    api.methodFactorDelete(ctx(), r.id, r.impactCategory, r.factorId),
  );

  handle('setup:list', isTrustedSender, (r) => api.setupList(db(), r?.libraryId));
  handle('setup:get', isTrustedSender, (r) => api.setupGet(db(), r.id));
  handle('setup:save', isTrustedSender, (r) => api.setupSave(ctx(), r));
  handle('setup:delete', isTrustedSender, (r) => api.setupDelete(ctx(), r.id));

  handle('parameters:get', isTrustedSender, (r) => api.parametersGet(db(), r.libraryId));
  handle('parameters:stored', isTrustedSender, (r) => api.parametersStored(db(), r.refs));
  handle('parameters:save', isTrustedSender, (r) =>
    api.parametersSave(ctx(), r.libraryId, r.parameters),
  );
  handle('database-parameters:get', isTrustedSender, () => api.databaseParametersGet(db()));
  handle('database-parameters:save', isTrustedSender, (r) =>
    api.databaseParametersSave(ctx(), r.parameters),
  );

  handle('goal-scope:get', isTrustedSender, (r) => api.goalScopeGet(db(), r.libraryId));
  handle('goal-scope:save', isTrustedSender, (r) =>
    api.goalScopeSave(ctx(), r.libraryId, r.fields),
  );
  handle('interpretation:get', isTrustedSender, (r) => api.interpretationGet(db(), r.libraryId));
  handle('interpretation:save', isTrustedSender, (r) =>
    api.interpretationSave(ctx(), r.libraryId, r.fields),
  );

  handle('project-libraries:get', isTrustedSender, (r) =>
    api.projectLibrariesGet(db(), r.libraryId),
  );
  handle('project-libraries:save', isTrustedSender, (r) =>
    api.projectLibrariesSave(ctx(), r.libraryId, r.libraryIds),
  );

  handle('search:processes', isTrustedSender, (r) => api.searchProcessList(db(), r));
  handle('search:substances', isTrustedSender, (r) => api.searchSubstanceList(db(), r));
  handle('search:products', isTrustedSender, (r) => api.searchProductList(db(), r));
  handle('search:explorer', isTrustedSender, (r) => api.searchExplorer(db(), r));
  handle('search:resolve', isTrustedSender, (r) => api.resolveNameList(db(), r));
}
