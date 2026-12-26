import { describe, expect, it } from 'vitest';
import { describeDropped, droppedDraftsMessage } from './draft-notice';

describe('dropped draft notice', () => {
  it('names stored and new objects', () => {
    expect(describeDropped({ key: 'process:12', value: { name: 'Steel sheet' } })).toBe(
      'process "Steel sheet"',
    );
    expect(describeDropped({ key: 'stage:5', value: { name: ' ' } })).toBe('product stage');
    expect(describeDropped({ key: 'setup:new:3', value: { name: 'Bottle analysis' } })).toBe(
      'new calculation setup "Bottle analysis"',
    );
    expect(describeDropped({ key: 'stage:new:3:assembly', value: { name: '' } })).toBe(
      'a new product stage',
    );
    expect(describeDropped({ key: 'parameters:3', value: [] })).toBe('the library parameters');
    expect(describeDropped({ key: 'database-parameters', value: [] })).toBe(
      'the database parameters',
    );
  });

  it('names a project’s pages', () => {
    expect(describeDropped({ key: 'interpretation:3', value: {} })).toBe('the Interpretation');
  });

  it('says one or many', () => {
    expect(droppedDraftsMessage([{ key: 'process:12', value: { name: 'Steel' } }])).toBe(
      'Dropped your unsaved edits to process "Steel": it no longer exists.',
    );
    expect(
      droppedDraftsMessage([
        { key: 'process:12', value: { name: 'Steel' } },
        { key: 'goal-scope:3', value: {} },
      ]),
    ).toBe(
      'Dropped your unsaved edits to 2 objects that no longer exist: process "Steel", the Goal and scope.',
    );
  });
});
