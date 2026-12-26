import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { buildCsp } from './src/shared/csp.ts';

/** Injects the renderer CSP as a <meta> tag (the only way to apply it to file:// pages). */
function cspMeta(): Plugin {
  let dev = false;
  return {
    name: 'lca-csp-meta',
    configResolved(config) {
      dev = config.command === 'serve';
    },
    transformIndexHtml() {
      return [
        {
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: buildCsp(dev) },
          injectTo: 'head-prepend',
        },
      ];
    },
  };
}

// https://vitejs.dev/config
// The renderer lives in src/renderer; output stays where the Forge Vite plugin expects it.
export default defineConfig({
  root: path.resolve(import.meta.dirname, 'src/renderer'),
  build: {
    outDir: path.resolve(import.meta.dirname, '.vite/renderer/main_window'),
    emptyOutDir: true,
  },
  plugins: [react(), cspMeta()],
});
