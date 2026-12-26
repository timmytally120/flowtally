import { describe, expect, it } from 'vitest';
import { GOAL_SCOPE, GOAL_SCOPE_FIELDS } from './goal-scope';
import { PROJECT_FIELD_MAX_LINE, PROJECT_FIELD_MAX_TEXT, isIsoDate } from './project-fields';

describe('goal and scope fields', () => {
  it('has unique ids, every group, and the general fields in order', () => {
    const ids = GOAL_SCOPE_FIELDS.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(GOAL_SCOPE_FIELDS.map((f) => f.group))).toEqual(
      new Set(['study', 'goal', 'scope']),
    );
    expect(GOAL_SCOPE_FIELDS.filter((f) => f.origin === 'study').map((f) => f.id)).toEqual([
      'date',
      'author',
      'lcaType',
      'comment',
      'goal',
      'reason',
      'commissioner',
      'interestedParty',
      'practitioner',
      'functionalUnit',
      'referenceFlows',
      'alternativeScenarios',
    ]);
    expect(GOAL_SCOPE.field('nope')).toBeUndefined();
  });

  it('checks dates', () => {
    expect(isIsoDate('2026-11-07')).toBe(true);
    expect(isIsoDate('2024-02-29')).toBe(true);
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('2026-13-01')).toBe(false);
    expect(isIsoDate('7-11-2026')).toBe(false);
  });

  it('reports problems per field and allows blanks', () => {
    expect(
      GOAL_SCOPE.problems({
        date: 'soon',
        author: 'x'.repeat(PROJECT_FIELD_MAX_LINE + 1),
        goal: 'x'.repeat(PROJECT_FIELD_MAX_TEXT),
        commissioner: 'two\nlines',
        comparativeAssertion: '',
        practitioner: '',
      }),
    ).toEqual([
      { field: 'date', message: 'Enter a date as YYYY-MM-DD' },
      { field: 'author', message: 'At most 1,000 characters' },
      { field: 'commissioner', message: 'One line only' },
    ]);
  });

  it('compacts and checks untrusted input', () => {
    expect(GOAL_SCOPE.compact({ goal: ' ', author: 'A' })).toEqual({ author: 'A' });
    expect(GOAL_SCOPE.check({ goal: 'G', reason: '' })).toEqual({ goal: 'G' });
    expect(() => GOAL_SCOPE.check(null)).toThrow(/expected an object/);
    expect(() => GOAL_SCOPE.check({ goal: null })).toThrow(/Goal: expected text/);
    expect(() => GOAL_SCOPE.check(JSON.parse('{"__proto__": "a"}'))).toThrow(/Unknown/);
  });

  it('offers the LCA types, Unspecified first as the empty value', () => {
    const f = GOAL_SCOPE.field('lcaType')!;
    expect(f.input).toBe('choice');
    expect(f.choices!.map((c) => [c.value, c.label])).toEqual([
      ['', 'Unspecified'],
      ['Screening for internal use', 'Screening for internal use'],
      ['Full study for internal use', 'Full study for internal use'],
      ['Published product declaration', 'Published product declaration'],
      ['Published comparison', 'Published comparison'],
    ]);
    expect(GOAL_SCOPE.check({ lcaType: 'Published comparison' })).toEqual({
      lcaType: 'Published comparison',
    });
    expect(() => GOAL_SCOPE.check({ lcaType: 'Screening' })).toThrow(
      /LCA type: Not one of the choices/,
    );
  });

  it('reads free-text LCA types from an older database: list names match, other text is kept', () => {
    expect(GOAL_SCOPE.read({ lcaType: ' full study for INTERNAL use ' })).toEqual({
      lcaType: 'Full study for internal use',
    });
    expect(GOAL_SCOPE.read({ lcaType: 'Unspecified' })).toEqual({});
    expect(GOAL_SCOPE.read({ lcaType: 'Cradle-to-gate screening' })).toEqual({
      lcaType: 'Cradle-to-gate screening',
    });
    expect(GOAL_SCOPE.read({ comparativeAssertion: 'Yes' })).toEqual({
      comparativeAssertion: 'yes',
    });
  });

  it('accepts the saved free text unchanged, and only that', () => {
    const saved = { lcaType: 'Cradle-to-gate screening' };
    expect(GOAL_SCOPE.check({ lcaType: 'Cradle-to-gate screening' }, saved)).toEqual(saved);
    expect(GOAL_SCOPE.problems({ lcaType: 'Cradle-to-gate' }, saved)).toEqual([
      { field: 'lcaType', message: 'Not one of the choices' },
    ]);
  });
});
