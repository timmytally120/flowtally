import path from 'node:path';
import { app, session } from 'electron';
import { buildCsp } from '../shared/csp';
import type { RendererSource } from './sender-trust';

export { makeIsAppUrl, SenderTrust, type RendererSource } from './sender-trust';

export function rendererSource(): RendererSource {
  return {
    devServerUrl: MAIN_WINDOW_VITE_DEV_SERVER_URL,
    indexHtml: path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
  };
}

/** Session- and app-wide hardening; call once after `app` is ready. */
export function applySecurityPolicies(dev: boolean): void {
  const csp = buildCsp(dev);
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] },
    });
  });
  // No camera, microphone, notifications, etc.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) =>
    callback(false),
  );
  session.defaultSession.setPermissionCheckHandler(() => false);

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (e) => e.preventDefault());
  });
}
