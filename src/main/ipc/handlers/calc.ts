import path from 'node:path';
import { BrowserWindow, dialog } from 'electron';
import { checkCalcRequest, checkExportRequest, checkScanRequest } from '../../calc/validate';
import { defaultLibraries } from '../../services/model-loader';
import { handle } from '../handle';
import type { HandlerDeps } from '../deps';

/** `calc:*` and `results:*`: calculations run in worker threads owned by `CalcService`. */
export function registerCalcHandlers(deps: HandlerDeps): void {
  const { calc, session, isTrustedSender } = deps;
  handle('calc:libraries', isTrustedSender, ({ setup }) =>
    defaultLibraries(session.database.db, setup),
  );
  handle('calc:parameters', isTrustedSender, (request) =>
    calc.usedParameters(checkScanRequest(request)),
  );
  handle('calc:run', isTrustedSender, (request) => ({
    calcId: calc.run(checkCalcRequest(request)),
  }));
  handle('calc:cancel', isTrustedSender, ({ calcId }) => calc.cancel(calcId));
  handle('results:table', isTrustedSender, (query) =>
    calc.query(query.calcId, { kind: 'table', query }),
  );
  handle('results:network', isTrustedSender, (query) =>
    calc.query(query.calcId, { kind: 'network', query }),
  );
  handle('results:tree', isTrustedSender, (query) =>
    calc.query(query.calcId, { kind: 'tree', query }),
  );
  handle('results:export', isTrustedSender, async (request, event) => {
    const req = checkExportRequest(request);
    let file = req.path;
    if (file !== undefined && !deps.testMode) {
      throw new Error('Choose the file with the Save dialog');
    }
    if (file === undefined) {
      const summary = calc.summary(req.calcId);
      const ext = req.format;
      const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
      const opts = {
        title: 'Export results',
        defaultPath: `${(summary?.setupName ?? 'results').replace(/[\\/:*?"<>|]/g, '_')} results.${ext}`,
        filters: [
          ext === 'xlsx'
            ? { name: 'Excel workbook', extensions: ['xlsx'] }
            : { name: 'CSV', extensions: ['csv'] },
        ],
      };
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
      if (r.canceled || !r.filePath) return { files: [] };
      file = r.filePath;
    }
    return calc.query(req.calcId, {
      kind: 'export',
      query: { ...req, path: path.resolve(file) },
    });
  });
}
