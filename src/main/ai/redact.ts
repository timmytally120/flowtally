/** Keeps API keys out of messages, logs and the audit trail. */

const REDACTED = '[redacted]';

// Built from pieces so no key prefix appears literally in source.
const KEY_SHAPED = new RegExp('sk-' + 'ant' + '-[A-Za-z0-9_-]{8,}', 'g');
const KEY_HEADER = /(x-api-key|authorization)(["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[^\s"',;]+/gi;

export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const s of secrets) {
    if (s.length >= 8) out = out.split(s).join(REDACTED);
  }
  out = out.replace(KEY_SHAPED, REDACTED);
  out = out.replace(KEY_HEADER, (_m, name: string, sep: string) => `${name}${sep}${REDACTED}`);
  return out;
}

/** A new error with a redacted message (same name; the stack is dropped, it may echo the key). */
export function redactError(e: unknown, secrets: readonly string[] = []): Error {
  const message = e instanceof Error ? e.message : String(e);
  const out = new Error(redactSecrets(message, secrets));
  if (e instanceof Error) out.name = e.name;
  return out;
}
