/**
 * `FLOWTALLY_AI_BASE_URL`: e2e points the assistant at a fake API on loopback. Main reads it only
 * in unpackaged test runs, and only an http(s) URL on 127.0.0.1 or localhost is honoured.
 */
export function aiTestBaseUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (!loopback || (url.protocol !== 'http:' && url.protocol !== 'https:')) return undefined;
  return url.origin;
}
