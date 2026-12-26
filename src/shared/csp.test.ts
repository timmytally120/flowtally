import { describe, expect, it } from 'vitest';
import { buildCsp } from './csp';

const directives = (csp: string) =>
  new Map(
    csp.split('; ').map((d) => {
      const [name, ...values] = d.split(' ');
      return [name, values] as const;
    }),
  );

describe('buildCsp', () => {
  it('allows only the app’s own files in production', () => {
    const csp = buildCsp(false);
    const d = directives(csp);
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toContain('ws:');
    for (const name of ['default-src', 'script-src', 'style-src', 'font-src', 'connect-src']) {
      expect(d.get(name), name).toEqual(["'self'"]);
    }
    expect(d.get('img-src')).toEqual(["'self'", 'data:']);
  });

  it('forbids frames, plugins, base URLs and form posts', () => {
    for (const dev of [false, true]) {
      const d = directives(buildCsp(dev));
      for (const name of ['frame-src', 'object-src', 'base-uri', 'form-action']) {
        expect(d.get(name), `${name} (dev ${dev})`).toEqual(["'none'"]);
      }
    }
  });

  it('adds only inline code and the HMR websocket in dev', () => {
    const d = directives(buildCsp(true));
    expect(d.get('script-src')).toEqual(["'self'", "'unsafe-inline'"]);
    expect(d.get('connect-src')).toEqual(["'self'", 'ws://localhost:*']);
  });
});
