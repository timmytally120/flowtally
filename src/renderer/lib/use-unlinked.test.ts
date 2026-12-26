import { describe, expect, it } from 'vitest';
import {
  hintsOf,
  MAX_CHECKED_NAMES,
  namesToCheck,
  outsideHint,
  unlinkedHint,
} from './use-unlinked';

describe('namesToCheck', () => {
  it('keeps distinct non-blank names in order, up to the cap', () => {
    expect(namesToCheck(['b', '', 'a', '  ', 'b', 'A'])).toEqual(['b', 'a', 'A']);
    const many = Array.from({ length: MAX_CHECKED_NAMES + 20 }, (_, i) => `n${i}`);
    expect(namesToCheck(many)).toHaveLength(MAX_CHECKED_NAMES);
  });

  it('names the missing provider in the hint', () => {
    expect(unlinkedHint('  Landfill ')).toBe(
      'No process, waste treatment or product stage named "Landfill" in this database',
    );
  });
});

describe('hints', () => {
  it('names the libraries outside the project that provide a name', () => {
    const hints = hintsOf({
      unlinked: ['Nothing'],
      elsewhere: [
        { name: ' Flakes ', libraries: ['ux-import'] },
        { name: 'Part', libraries: ['LibA', 'LibB'] },
      ],
    });
    expect(hints.get('Nothing')).toBe(unlinkedHint('Nothing'));
    expect(hints.get(' Flakes ')).toBe(
      '"Flakes" is in "ux-import", which isn’t in this project\'s libraries: add it under ' +
        'Explorer > project > Libraries, or it won’t link when you calculate',
    );
    expect(hints.get('Part')).toBe(outsideHint('Part', ['LibA', 'LibB']));
    expect(outsideHint('Part', ['LibA', 'LibB'])).toContain('"LibA", "LibB", which aren’t');
    expect(hintsOf({ unlinked: [] }).size).toBe(0);
  });
});
