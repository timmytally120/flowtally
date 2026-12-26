import { describe, expect, it } from 'vitest';
import { parseAnswer } from './markup';

const known = new Map([
  [1, { id: 1 }],
  [2, { id: 2 }],
]);
const lookup = (id: number): { id: number } | undefined => known.get(id);

describe('parseAnswer', () => {
  it('splits text and process references', () => {
    const r = parseAnswer('A [[process:2]] then [[process:1]] and [[process:2]] again.', lookup);
    expect(r.segments.map((s) => s.type)).toEqual([
      'text',
      'process',
      'text',
      'process',
      'text',
      'process',
      'text',
    ]);
    expect(r.processes.map((p) => p.id)).toEqual([2, 1]);
  });

  it('turns unknown ids into text and merges neighbours', () => {
    const r = parseAnswer('x [[process:99]] y', lookup);
    expect(r.segments).toEqual([{ type: 'text', text: 'x (unlisted process) y' }]);
    expect(r.processes).toEqual([]);
  });

  it('handles plain text and empty input', () => {
    expect(parseAnswer('plain', lookup).segments).toEqual([{ type: 'text', text: 'plain' }]);
    expect(parseAnswer('', lookup).segments).toEqual([]);
    expect(parseAnswer('[[process:1]]', lookup).segments).toHaveLength(1);
  });
});
