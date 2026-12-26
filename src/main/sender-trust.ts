/**
 * Who may call the app's IPC. Electron-free, so it is unit-tested with plain objects:
 * the shapes below are the parts of `WebContents`, `WebFrameMain` and `IpcMainInvokeEvent` used.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Where the renderer is loaded from: the Vite dev server, or the built files. */
export interface RendererSource {
  devServerUrl: string | undefined;
  indexHtml: string;
}

/**
 * True only for URLs of the app's own renderer (dev server origin or built files). Packaged
 * `file://` URLs compare case-insensitively on Windows, where paths are (a drive letter or folder
 * spelt differently is the same file); a sibling folder such as `main_window_evil/` never matches.
 */
export function makeIsAppUrl(
  source: RendererSource,
  platform: NodeJS.Platform = process.platform,
): (url: string) => boolean {
  if (source.devServerUrl) {
    const origin = new URL(source.devServerUrl).origin;
    return (url) => {
      try {
        return new URL(url).origin === origin;
      } catch {
        return false;
      }
    };
  }
  const windows = platform === 'win32';
  const dir = (windows ? path.win32 : path.posix).dirname(source.indexHtml);
  const rendererDir = pathToFileURL(dir, { windows }).href + '/';
  if (!windows) return (url) => url.startsWith(rendererDir);
  const lower = rendererDir.toLowerCase();
  return (url) => url.toLowerCase().startsWith(lower);
}

export interface FrameLike {
  readonly url: string;
  /** `null` for a page's top frame. */
  readonly parent: unknown;
}

/** The parts of an `IpcMainInvokeEvent` the check reads. */
export interface SenderEventLike {
  readonly sender: object;
  readonly senderFrame: FrameLike | null;
}

/**
 * The app's own windows (each registered by `createMainWindow`) and the sender check built on
 * them. There can be more than one window: macOS opens a new one on `activate`.
 */
export class SenderTrust {
  private readonly contents = new WeakSet<object>();

  constructor(readonly isAppUrl: (url: string) => boolean) {}

  /** Called for each app window's `webContents`, before its page loads. */
  register(webContents: object): void {
    this.contents.add(webContents);
  }

  /** True for an app window's `webContents` (events go only to those). */
  isAppContents(webContents: object): boolean {
    return this.contents.has(webContents);
  }

  /**
   * A call is accepted only from the top frame of an app window showing the app's own page: not
   * from another `webContents`, a sub-frame, or a page that navigated elsewhere.
   */
  readonly isTrustedSender = (event: SenderEventLike): boolean => {
    const frame = event.senderFrame;
    return (
      this.contents.has(event.sender) &&
      frame !== null &&
      frame.parent === null &&
      this.isAppUrl(frame.url)
    );
  };
}
