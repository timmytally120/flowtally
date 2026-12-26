import { describe, expect, it } from 'vitest';
import { makeIsAppUrl, SenderTrust, type FrameLike } from './sender-trust';

describe('makeIsAppUrl', () => {
  it('accepts only the dev server’s origin in dev', () => {
    const isApp = makeIsAppUrl({ devServerUrl: 'http://localhost:5173/', indexHtml: '' }, 'win32');
    expect(isApp('http://localhost:5173/#/explorer')).toBe(true);
    expect(isApp('http://localhost:5174/')).toBe(false);
    expect(isApp('https://localhost:5173/')).toBe(false);
    expect(isApp('not a url')).toBe(false);
  });

  it('on Windows, accepts the renderer folder in any letter case and nothing beside it', () => {
    const isApp = makeIsAppUrl(
      {
        devServerUrl: undefined,
        indexHtml:
          'C:\\Users\\me\\AppData\\Local\\flowtally\\app-0.1.0\\resources\\app.asar\\.vite\\renderer\\main_window\\index.html',
      },
      'win32',
    );
    const base =
      'file:///C:/Users/me/AppData/Local/flowtally/app-0.1.0/resources/app.asar/.vite/renderer/main_window';
    expect(isApp(`${base}/index.html#/explorer`)).toBe(true);
    expect(isApp(`${base.replace('file:///C:', 'file:///c:')}/index.html`)).toBe(true);
    expect(isApp(`${base.replace('/Users/me/', '/USERS/ME/')}/index.html`)).toBe(true);
    expect(isApp(`${base}_evil/index.html`)).toBe(false);
    expect(isApp(`${base}`)).toBe(false);
    expect(isApp('file:///C:/Windows/index.html')).toBe(false);
  });

  it('elsewhere, compares the renderer folder exactly', () => {
    const isApp = makeIsAppUrl(
      {
        devServerUrl: undefined,
        indexHtml:
          '/Applications/My Apps/Flowtally.app/Contents/Resources/app.asar/.vite/renderer/main_window/index.html',
      },
      'darwin',
    );
    const base =
      'file:///Applications/My%20Apps/Flowtally.app/Contents/Resources/app.asar/.vite/renderer/main_window';
    expect(isApp(`${base}/index.html`)).toBe(true);
    expect(isApp(`${base.toLowerCase()}/index.html`)).toBe(false);
    expect(isApp(`${base}_evil/index.html`)).toBe(false);
  });
});

describe('SenderTrust', () => {
  const trust = new SenderTrust((url) => url.startsWith('app://renderer/'));
  const appWindow = {};
  trust.register(appWindow);
  const top: FrameLike = { url: 'app://renderer/index.html', parent: null };

  it('accepts the top frame of an app window showing the app’s page', () => {
    expect(trust.isTrustedSender({ sender: appWindow, senderFrame: top })).toBe(true);
    expect(trust.isAppContents(appWindow)).toBe(true);
  });

  it('rejects another webContents, even with the app’s URL', () => {
    expect(trust.isTrustedSender({ sender: {}, senderFrame: top })).toBe(false);
    expect(trust.isAppContents({})).toBe(false);
  });

  it('rejects a sub-frame, a missing frame and a page that is not the app’s', () => {
    const sub: FrameLike = { url: 'app://renderer/index.html', parent: top };
    expect(trust.isTrustedSender({ sender: appWindow, senderFrame: sub })).toBe(false);
    expect(trust.isTrustedSender({ sender: appWindow, senderFrame: null })).toBe(false);
    const away: FrameLike = { url: 'https://example.org/', parent: null };
    expect(trust.isTrustedSender({ sender: appWindow, senderFrame: away })).toBe(false);
  });
});
