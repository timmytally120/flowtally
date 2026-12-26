/**
 * `import:*` (the wizard's session, run by `ImportService` in a worker thread) and
 * `templates:save`. File paths from the renderer are honoured only for files chosen with
 * `import:choose`, finished downloads, or in test runs.
 */
import path from 'node:path';
import { BrowserWindow, dialog, type IpcMainInvokeEvent } from 'electron';
import type { TemplateKind } from '../../../shared/dto';
import { checkCommitRequest } from '../../import/validate';
import { saveTemplate, templateFileName } from '../../services/templates';
import { handle } from '../handle';
import type { HandlerDeps } from '../deps';

const IMPORT_FILTERS = [
  {
    name: 'Supported files',
    extensions: ['zip', 'xlsx', 'spold', 'xml'],
  },
  { name: 'All files', extensions: ['*'] },
];

function windowOf(event: IpcMainInvokeEvent): BrowserWindow | undefined {
  return BrowserWindow.fromWebContents(event.sender) ?? undefined;
}

/** Same file, whatever the spelling (Windows paths are case-insensitive). */
function sameFile(a: string, b: string): boolean {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

export function registerImportHandlers(deps: HandlerDeps): void {
  const { session, imports, isTrustedSender } = deps;
  /** Files the user picked in this app run (newest kept). */
  const chosen = new Set<string>();
  const MAX_CHOSEN = 100;

  const finishedDownloads = (): string[] =>
    session.downloads
      .list()
      .flatMap((i) => i.files.filter((f) => f.status === 'complete' && f.path).map((f) => f.path!));

  handle('import:choose', isTrustedSender, async (_req, event) => {
    const win = windowOf(event);
    const opts = {
      title: 'Choose a file to import',
      filters: IMPORT_FILTERS,
      properties: ['openFile' as const],
    };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    const file = r.canceled ? undefined : r.filePaths[0];
    if (file !== undefined) {
      chosen.add(path.resolve(file));
      if (chosen.size > MAX_CHOSEN) chosen.delete(chosen.values().next().value!);
    }
    return file;
  });

  handle('import:preview', isTrustedSender, (req) => {
    if (typeof req?.path !== 'string' || req.path === '') throw new Error('Choose a file first');
    const file = path.resolve(req.path);
    const allowed =
      deps.testMode ||
      [...chosen].some((c) => sameFile(c, file)) ||
      finishedDownloads().some((d) => sameFile(d, file));
    if (!allowed) throw new Error('Choose the file with the Open dialog');
    let catalog: { id: string; name: string } | undefined;
    if (req.catalogId !== undefined) {
      const entry = session.downloads.entry(String(req.catalogId));
      catalog = { id: entry.id, name: entry.name };
    }
    return { sessionId: imports.preview(file, catalog) };
  });

  handle('import:state', isTrustedSender, () => imports.state());
  handle('import:review', isTrustedSender, (req) => {
    if (!Number.isInteger(req?.methodId)) throw new Error('Choose a method');
    return imports.query(String(req.sessionId), { kind: 'review', methodId: req.methodId });
  });
  handle('import:targets', isTrustedSender, (req) =>
    imports.query(String(req?.sessionId), {
      kind: 'targets',
      text: typeof req?.text === 'string' ? req.text.slice(0, 200) : '',
      ...(typeof req?.limit === 'number' && { limit: req.limit }),
    }),
  );
  handle('import:replacements', isTrustedSender, (req) => {
    if (typeof req?.library !== 'string') throw new Error('Choose a library');
    return imports.query(String(req.sessionId), {
      kind: 'replacements',
      library: req.library.slice(0, 200),
    });
  });
  handle('import:database-parameters', isTrustedSender, (req) =>
    imports.query(String(req?.sessionId), { kind: 'databaseParameters' }),
  );
  handle('import:commit', isTrustedSender, (req) => {
    imports.commit(checkCommitRequest(req));
  });
  handle('import:cancel', isTrustedSender, (req) => imports.cancel(String(req?.sessionId)));

  handle('templates:save', isTrustedSender, async (req, event) => {
    const kind: TemplateKind = req?.kind === 'cf' ? 'cf' : 'process';
    let dest = req?.path;
    if (dest !== undefined && !deps.testMode)
      throw new Error('Choose the file with the Save dialog');
    if (dest === undefined) {
      const win = windowOf(event);
      const opts = {
        title: 'Save blank template',
        defaultPath: templateFileName(kind),
        filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }],
      };
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
      if (r.canceled || !r.filePath) return undefined;
      dest = r.filePath;
    }
    return saveTemplate(deps.resourcesDir, kind, path.resolve(dest));
  });
}
