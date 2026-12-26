import { describe, expect, it } from 'vitest';
import { DraftStash } from './draft-stash';

const blank = { name: '', lines: [] as string[] };
const stored = { name: 'Bottle', lines: ['PET'] };

describe('DraftStash', () => {
  it('keeps a new object’s draft until its editor opens again', () => {
    const s = new DraftStash();
    const edited = { name: 'Half-typed', lines: ['a'] };
    s.keep('process:new:3', edited, blank, s.generation);
    expect(s.size).toBe(1);
    // A fresh blank (another object, same content) still matches.
    expect(s.peek('process:new:3', { name: '', lines: [] })).toEqual({
      value: edited,
      stale: false,
    });
    expect(s.size).toBe(1);
    expect(s.take('process:new:3', blank)).toEqual({ value: edited, stale: false });
    expect(s.size).toBe(0);
    expect(s.peek('process:new:4', blank)).toBeUndefined();
  });

  it('leaves a draft alone for an editor that mounts with a placeholder, then restores it on load', () => {
    const s = new DraftStash();
    const edited = { ...stored, lines: ['PET', 'Cap'] };
    s.keep('stage:5', edited, stored, s.generation);
    // The stage editor mounts with a blank stage before the stored one has loaded.
    expect(s.peek('stage:5', blank)).toBeUndefined();
    expect(s.size).toBe(1);
    expect(s.take('stage:5', stored)).toEqual({ value: edited, stale: false });
  });

  it('restores a draft made on another stored value, marked stale', () => {
    const s = new DraftStash();
    const mine = { ...stored, name: 'Mine' };
    const changed = { ...stored, name: 'Changed elsewhere' };
    s.keep('stage:5', mine, stored, s.generation);
    // A placeholder still doesn't match; an editor mounting with the loaded value does.
    expect(s.peek('stage:5', changed)).toBeUndefined();
    expect(s.peek('stage:5', changed, true)).toEqual({ value: mine, stale: true });
    expect(s.take('stage:5', changed)).toEqual({ value: mine, stale: true });
    expect(s.size).toBe(0);
  });

  it('drops the drafts of deleted objects and refuses them later, until the object is back', () => {
    const s = new DraftStash();
    s.keep('process:12', { name: 'Steel' }, stored, s.generation);
    s.keep('process:13', { name: 'Glass' }, stored, s.generation);
    expect(s.gone(['process:12', 'stage:9'])).toEqual([
      { key: 'process:12', value: { name: 'Steel' } },
    ]);
    expect(s.size).toBe(1);
    expect(s.keys()).toEqual(['process:13']);
    // An editor still open on the deleted object leaves it when its reload fails.
    expect(s.keep('process:12', { name: 'Steel 2' }, stored, s.generation)).toBe(false);
    expect(s.has('process:12')).toBe(false);
    // An Undo of the delete (or a reused id) brings the object back.
    s.revive('process:12');
    expect(s.keep('process:12', { name: 'Steel 3' }, stored, s.generation)).toBe(true);
    expect(s.size).toBe(2);
  });

  it('drops the drafts made in a deleted library', () => {
    const s = new DraftStash();
    s.keep('process:12', { name: 'Steel' }, stored, s.generation, 3);
    s.keep('parameters:3', [], [], s.generation, 3);
    s.keep('process:20', { name: 'Glass' }, stored, s.generation, 4);
    s.keep('stage:7', { name: 'Bottle' }, stored, s.generation);
    expect(s.goneLibrary(3).map((d) => d.key)).toEqual(['process:12', 'parameters:3']);
    expect(s.keys()).toEqual(['process:20', 'stage:7']);
    expect(s.keep('goal-scope:3', {}, {}, s.generation, 3)).toBe(false);
    s.revive(undefined, 3);
    expect(s.keep('goal-scope:3', {}, {}, s.generation, 3)).toBe(true);
  });

  it('forgets deleted marks when another database is opened', () => {
    const s = new DraftStash();
    s.gone(['process:12']);
    s.goneLibrary(3);
    s.clear();
    expect(s.keep('process:12', stored, blank, s.generation, 3)).toBe(true);
  });

  it('forgets everything when another database is opened, including drafts still open then', () => {
    const s = new DraftStash();
    const before = s.generation;
    s.keep('process:new:3', stored, blank, before);
    s.clear();
    expect(s.size).toBe(0);
    expect(s.peek('process:new:3', blank)).toBeUndefined();
    // An editor of the old database stashing on unmount after the switch is ignored.
    s.keep('process:new:3', stored, blank, before);
    expect(s.size).toBe(0);
  });

  it('drops one key', () => {
    const s = new DraftStash();
    s.keep('a', stored, blank, s.generation);
    s.keep('b', stored, blank, s.generation);
    expect(s.has('a')).toBe(true);
    s.drop('a');
    expect(s.has('a')).toBe(false);
    expect(s.has('b')).toBe(true);
    expect(s.peek('a', blank)).toBeUndefined();
    expect(s.peek('b', blank)).toEqual({ value: stored, stale: false });
  });
});
