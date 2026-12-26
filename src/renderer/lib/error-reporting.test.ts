import { describe, expect, it } from 'vitest';
import type { RendererLogEntry } from '../../shared/dto';
import { createReporter, createThrottle } from './error-reporting';

describe('createThrottle', () => {
  it('collapses identical consecutive messages', () => {
    const allow = createThrottle(() => 0);
    expect(allow('a')).toBe(true);
    expect(allow('a')).toBe(false);
    expect(allow('b')).toBe(true);
    expect(allow('a')).toBe(true);
  });
  it('allows 20 per minute, then resets', () => {
    let t = 0;
    const allow = createThrottle(() => t);
    for (let i = 0; i < 20; i++) expect(allow(`m${i}`)).toBe(true);
    expect(allow('x')).toBe(false);
    t = 60_000;
    expect(allow('x')).toBe(true);
  });
});

describe('createReporter', () => {
  const sent: RendererLogEntry[] = [];
  const report = createReporter(
    (e) => {
      sent.push(e);
    },
    createThrottle(() => 0),
    () => '#/explorer',
  );

  it('sends one entry per message and collapses a repeat (boundary + window report)', () => {
    report('Boom', 'at Screen');
    report('Boom', 'at Screen');
    expect(sent).toEqual([
      { level: 'error', message: 'Boom', stack: 'at Screen', source: '#/explorer' },
    ]);
  });

  it('cuts long messages and stacks', () => {
    report('m'.repeat(3000), 's'.repeat(9000));
    const last = sent.at(-1)!;
    expect(last.message).toHaveLength(2000);
    expect(last.stack).toHaveLength(8000);
  });

  it('never throws, whatever the sink does', async () => {
    const throwing = createReporter(() => {
      throw new Error('sink');
    });
    const rejecting = createReporter(() => Promise.reject(new Error('sink')));
    expect(() => throwing('a')).not.toThrow();
    expect(() => rejecting('a')).not.toThrow();
    await Promise.resolve();
  });
});
