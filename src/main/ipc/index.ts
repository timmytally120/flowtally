import type { HandlerDeps } from './deps';
import { registerAiHandlers } from './handlers/ai';
import { registerCalcHandlers } from './handlers/calc';
import { registerCatalogHandlers } from './handlers/catalog';
import { registerChartHandlers } from './handlers/chart';
import { registerDataHandlers } from './handlers/data';
import { registerDbHandlers } from './handlers/db';
import { registerEditHandlers } from './handlers/edit';
import { registerImportHandlers } from './handlers/import';
import { registerLibraryHandlers } from './handlers/library';
import { registerSupportHandlers } from './handlers/support';

export type { HandlerDeps } from './deps';

/** Registers every handler in the shared IPC contract. */
export function registerIpcHandlers(deps: HandlerDeps): void {
  registerCatalogHandlers(deps);
  registerDbHandlers(deps);
  registerDataHandlers(deps);
  registerEditHandlers(deps);
  registerCalcHandlers(deps);
  registerChartHandlers(deps);
  registerImportHandlers(deps);
  registerLibraryHandlers(deps);
  registerAiHandlers(deps);
  registerSupportHandlers(deps);
}
