/**
 * Support (`support:*`) and renderer error logging (`log:renderer`). The report never contains
 * data files; a save path from the renderer is honoured only in unpackaged test runs.
 */
import { BrowserWindow } from 'electron';
import { handle } from '../handle';
import type { HandlerDeps } from '../deps';
import { openLogsFolder, saveIssueReport, supportInfo } from '../../support/actions';
import { sanitizeRendererEntry } from '../../support/log';

const RENDERER_LOG_PER_MINUTE = 60;

export function registerSupportHandlers(deps: HandlerDeps): void {
  const { isTrustedSender } = deps;
  handle('support:info', isTrustedSender, () => supportInfo());
  handle('support:openLogs', isTrustedSender, () => openLogsFolder());
  handle('support:saveReport', isTrustedSender, (req, event) => {
    if (req?.path !== undefined && !deps.testMode) {
      throw new Error('Choose where to save the report with the Save dialog');
    }
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    return saveIssueReport(deps.session, win, {
      ...(req?.path !== undefined && { filePath: req.path }),
      includeCrashDumps: req?.includeCrashDumps === true,
    });
  });
  // The renderer throttles too; this keeps a runaway renderer from rotating the log away.
  let windowStart = 0;
  let count = 0;
  handle('log:renderer', isTrustedSender, (req) => {
    const entry = sanitizeRendererEntry(req);
    if (!entry) return;
    const now = Date.now();
    if (now - windowStart >= 60_000) {
      windowStart = now;
      count = 0;
    }
    if (++count > RENDERER_LOG_PER_MINUTE) return;
    const where = entry.source ? ` (${entry.source})` : '';
    deps.log.write(
      entry.level,
      `Renderer: ${entry.message}${where}`,
      ...(entry.stack ? [entry.stack] : []),
    );
  });
}
