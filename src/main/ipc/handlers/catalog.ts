/**
 * The open-database catalog and its downloads (`catalog:*`, `downloads:*`), and loading a
 * downloaded FEDEFL mapping entry as rules (`mapping:seedFedefl`). Pages open in the system
 * browser only with URLs looked up in the catalog, never ones from the renderer.
 */
import path from 'node:path';
import { shell } from 'electron';
import { handle } from '../handle';
import type { HandlerDeps } from '../deps';

export function registerCatalogHandlers(deps: HandlerDeps): void {
  const { session, isTrustedSender } = deps;
  handle('catalog:list', isTrustedSender, () => session.downloads.list());
  handle('downloads:list', isTrustedSender, () => session.downloads.list());
  handle('downloads:start', isTrustedSender, ({ id, licenceAccepted }) =>
    session.downloads.start(id, { licenceAccepted }),
  );
  handle('downloads:cancel', isTrustedSender, ({ id }) => session.downloads.cancel(id));

  handle('catalog:openPage', isTrustedSender, async (req) => {
    const entry = session.downloads.entry(String(req?.id));
    const url = req?.which === 'licence' ? entry.licence.url : entry.landingUrl;
    // The catalog only holds https URLs (validated on load); check again before leaving the app.
    if (!/^https:\/\//.test(url)) throw new Error('Only https pages are opened');
    await shell.openExternal(url);
  });

  handle('downloads:reveal', isTrustedSender, (req) => {
    const item = session.downloads.list().find((i) => i.entry.id === String(req?.id));
    const file = item?.files.find((f) => f.path)?.path;
    if (!file) throw new Error('Nothing has been downloaded for this entry yet');
    shell.showItemInFolder(path.resolve(file));
  });

  handle('mapping:seedFedefl', isTrustedSender, async (req) => {
    const item = session.downloads.list().find((i) => i.entry.id === String(req?.id));
    if (!item) throw new Error(`Unknown catalog entry "${String(req?.id)}"`);
    if (item.entry.format !== 'fedefl-csv') {
      throw new Error(`"${item.entry.name}" is not a set of FEDEFL mapping files`);
    }
    const files = item.files.filter((f) => f.status === 'complete' && f.path).map((f) => f.path!);
    if (files.length === 0) throw new Error('Download the mapping files first');
    const result = await deps.imports.seed(files);
    deps.emit('data:changed', { reason: 'rules' });
    return result;
  });
}
