/**
 * Content-Security-Policy for the renderer. Used by the Vite renderer build (as a <meta> tag) and
 * by the main process (as a response header).
 *
 * Production allows only the app's own files. Dev additionally allows inline
 * scripts and styles (React Refresh preamble, Vite's injected styles) and the
 * Vite HMR websocket on localhost; it is never used in a packaged build.
 */
export function buildCsp(dev: boolean): string {
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': dev ? ["'self'", "'unsafe-inline'"] : ["'self'"],
    'style-src': dev ? ["'self'", "'unsafe-inline'"] : ["'self'"],
    'img-src': ["'self'", 'data:'],
    'font-src': ["'self'"],
    'connect-src': dev ? ["'self'", 'ws://localhost:*'] : ["'self'"],
    // The app uses no frames; a same-origin frame would otherwise be allowed by default-src.
    'frame-src': ["'none'"],
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');
}
