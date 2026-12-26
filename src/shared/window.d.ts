import type { LcaBridge } from './ipc';

declare global {
  interface Window {
    /** Typed bridge exposed by the preload script; the renderer's only route to main. */
    readonly lca: LcaBridge;
  }
}
