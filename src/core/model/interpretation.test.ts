import { describe, expect, it } from 'vitest';
import { INTERPRETATION, INTERPRETATION_FIELDS } from './interpretation';
import { PROJECT_FIELD_MAX_TEXT } from './project-fields';

describe('interpretation fields', () => {
  it("has the general fields first, then ISO 14044's other points", () => {
    expect(INTERPRETATION_FIELDS.map((f) => [f.id, f.origin])).toEqual([
      ['general', 'study'],
      ['consistencyCheck', 'study'],
      ['contributionAnalysis', 'study'],
      ['anomalies', 'study'],
      ['mismatches', 'study'],
      ['summary', 'study'],
      ['goalScopeValidity', 'study'],
      ['methodAppropriateness', 'study'],
      ['uncertainties', 'study'],
      ['conclusions', 'study'],
      ['significantIssues', 'iso'],
      ['completenessCheck', 'iso'],
      ['sensitivityCheck', 'iso'],
      ['limitations', 'iso'],
    ]);
    expect(INTERPRETATION.fields.every((f) => f.input === 'text')).toBe(true);
    expect(new Set(INTERPRETATION_FIELDS.map((f) => f.label)).size).toBe(14);
  });

  it('checks untrusted input and drops blanks', () => {
    expect(INTERPRETATION.check({ summary: 'A\nB', anomalies: ' ' })).toEqual({ summary: 'A\nB' });
    expect(() => INTERPRETATION.check('x')).toThrow('Invalid interpretation: expected an object');
    expect(() => INTERPRETATION.check({ goal: 'x' })).toThrow(
      'Unknown interpretation field "goal"',
    );
    expect(() => INTERPRETATION.check({ summary: 1 })).toThrow(/Summary of results: expected text/);
    expect(() => INTERPRETATION.check({ summary: 'x'.repeat(PROJECT_FIELD_MAX_TEXT + 1) })).toThrow(
      /At most 20,000 characters/,
    );
  });
});
