import path from 'node:path';
import { BrowserWindow, clipboard, ClipboardItem, dialog, nativeImage } from 'electron';
import { chartFileName, checkPng, checkSvg, writeChart } from '../../services/chart-image';
import { handle } from '../handle';
import type { HandlerDeps } from '../deps';

/**
 * `chart:*`: a chart's picture to the clipboard or to a file. Main does both, because the
 * window has no clipboard or file permission (`security.ts`). The file is always chosen in the
 * Save dialog.
 */
export function registerChartHandlers({ isTrustedSender }: HandlerDeps): void {
  handle('chart:copy', isTrustedSender, async (req) => {
    const png = checkPng(req?.png);
    if (nativeImage.createFromBuffer(png).isEmpty()) throw new Error('The picture is damaged');
    const picture = new Blob([new Uint8Array(png)], { type: 'image/png' });
    await clipboard.write([new ClipboardItem({ 'image/png': picture })]);
  });
  handle('chart:save', isTrustedSender, async (req, event) => {
    const chart = { png: checkPng(req?.png), svg: checkSvg(req?.svg) };
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const opts = {
      title: 'Save chart',
      defaultPath: chartFileName(req.name),
      filters: [
        { name: 'PNG picture', extensions: ['png'] },
        { name: 'SVG drawing', extensions: ['svg'] },
      ],
    };
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    if (r.canceled || !r.filePath) return {};
    const file = path.resolve(r.filePath);
    writeChart(file, chart);
    return { path: file };
  });
}
