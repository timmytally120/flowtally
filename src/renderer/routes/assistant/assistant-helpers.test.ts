import { describe, expect, it } from 'vitest';
import {
  confidenceText,
  decisionText,
  proposalDetail,
  proposalSummary,
  splitLines,
  statusMessage,
  whenText,
} from './assistant-helpers';

describe('splitLines', () => {
  it('finds list items and blanks', () => {
    expect(splitLines('Intro\n- a\n2. b\n\nEnd')).toEqual([
      { kind: 'line', text: 'Intro' },
      { kind: 'item', text: 'a' },
      { kind: 'item', text: 'b' },
      { kind: 'blank', text: '' },
      { kind: 'line', text: 'End' },
    ]);
  });
  it('keeps markup as plain text', () => {
    expect(splitLines('<b>x</b>')[0]).toEqual({ kind: 'line', text: '<b>x</b>' });
  });
});

describe('proposal text', () => {
  const f = (name: string, context: string) => ({ list: 'l', name, context, unit: 'kg' });
  it('summarises', () => {
    expect(
      proposalSummary({
        sourceKey: 'k',
        source: f('CO2', 'air'),
        target: f('Carbon dioxide', ''),
        factor: 1,
        condition: '=',
        confidence: 0.8,
        rationale: '',
      }),
    ).toBe('CO2 (air) → Carbon dioxide (no compartment)');
  });
  it('details', () => {
    expect(proposalDetail({ factor: 2, condition: '~', confidence: 0.804 })).toBe(
      'factor 2 · proxy · 80% confident',
    );
    expect(confidenceText(3)).toBe('100% confident');
  });
});

describe('status and dates', () => {
  it('messages', () => {
    expect(statusMessage('ok')).toBe('');
    expect(statusMessage('limit')).toContain('limit');
    expect(statusMessage('error', 'boom')).toBe('boom');
  });
  it('decision', () => {
    expect(decisionText({})).toBe('Waiting for a decision');
    expect(decisionText({ decision: 'accepted', decidedBy: 'me' })).toBe('Accepted by me');
  });
  it('whenText falls back', () => {
    expect(whenText('nope')).toBe('nope');
  });
});
