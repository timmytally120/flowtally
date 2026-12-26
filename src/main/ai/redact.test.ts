import { describe, expect, it } from 'vitest';
import { redactError, redactSecrets } from './redact';

const sample = ['sk-', 'ant', '-api03-abcdefghijklmnop_QRST-1234'].join('');

describe('redactSecrets', () => {
  it('replaces given secrets and key-shaped tokens', () => {
    expect(redactSecrets('bad key my-secret-value here', ['my-secret-value'])).toBe(
      'bad key [redacted] here',
    );
    expect(redactSecrets(`oops ${sample} end`)).toBe('oops [redacted] end');
  });
  it('ignores short secrets', () => {
    expect(redactSecrets('abc abc', ['abc'])).toBe('abc abc');
  });
  it('redacts header echoes', () => {
    expect(redactSecrets('sent x-api-key: hunter2hunter2 ok')).toBe(
      'sent x-api-key: [redacted] ok',
    );
    expect(redactSecrets('{"authorization":"Bearer abc123xyz"}')).toContain('[redacted]');
    expect(redactSecrets('{"authorization":"Bearer abc123xyz"}')).not.toContain('abc123xyz');
  });
});

describe('redactError', () => {
  it('returns a new error with a redacted message and the same name', () => {
    const e = new TypeError(`failed with ${sample}`);
    const r = redactError(e);
    expect(r).not.toBe(e);
    expect(r.name).toBe('TypeError');
    expect(r.message).toBe('failed with [redacted]');
    expect(redactError('plain ' + sample).message).toBe('plain [redacted]');
  });
});
