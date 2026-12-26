import { describe, expect, it } from 'vitest';
import { WriteGate, WriteGateClosedError } from './write-gate';

describe('WriteGate', () => {
  it('runs writes at once while open', () => {
    const g = new WriteGate();
    const done: number[] = [];
    g.defer(() => done.push(1));
    expect(done).toEqual([1]);
    expect(() => g.assertOpen()).not.toThrow();
  });

  it('refuses user writes and queues bookkeeping writes while closed', () => {
    const g = new WriteGate();
    g.close('An import is being saved.');
    expect(g.closed).toBe(true);
    expect(() => g.assertOpen()).toThrow(WriteGateClosedError);
    expect(() => g.assertOpen()).toThrow(/An import is being saved\. Try again/);
    const done: string[] = [];
    g.defer(() => done.push('a'));
    g.defer(() => done.push('progress 1'), 'dl:x');
    g.defer(() => done.push('b'));
    g.defer(() => done.push('progress 2'), 'dl:x');
    expect(done).toEqual([]);
    expect(g.pending).toBe(3);
    g.open();
    // The keyed write keeps only its latest version, at its latest position.
    expect(done).toEqual(['a', 'b', 'progress 2']);
    expect(g.pending).toBe(0);
    expect(g.closed).toBe(false);
  });

  it('keeps flushing when one queued write fails', () => {
    const g = new WriteGate();
    g.close('busy.');
    const done: number[] = [];
    g.defer(() => {
      throw new Error('boom');
    });
    g.defer(() => done.push(2));
    const err = console.error;
    console.error = () => undefined;
    try {
      g.open();
    } finally {
      console.error = err;
    }
    expect(done).toEqual([2]);
  });
});
