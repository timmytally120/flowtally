import { describe, expect, it } from 'vitest';
import type { Dependents } from '../../shared/dto';
import { countLabel, refusal, setupEffect, usedByText } from './delete-text';

const used = (...libraries: Dependents['libraries']): Dependents => ({
  libraries,
  users: [],
  mutual: [],
  setups: [],
  defaultMethodOf: [],
});

describe('usedByText', () => {
  it('says how many use it, that only setups name it, or that nothing does', () => {
    const setups = [{ id: 1, name: 'Run', library: 'P' }];
    const two = used({ library: 'P', processes: 1, stages: 1 });
    expect(usedByText('Part', { ...two, setups })).toBe(
      '"Part" is used by 1 process and 1 product stage.',
    );
    expect(usedByText('Part', { ...used(), setups })).toBe(
      'No process or product stage uses "Part".',
    );
    expect(usedByText('Part', used())).toBe('Nothing uses "Part".');
    const usedBy = { kind: 'process' as const, id: 2, name: 'Twin' };
    expect(usedByText('Part', { ...used(), shared: [{ index: 0, name: 'Part', usedBy }] })).toBe(
      'No process or product stage uses "Part".',
    );
  });
});

describe('refusal', () => {
  it('says how many use it, over all libraries', () => {
    expect(refusal('Part', used({ library: 'P', processes: 0, stages: 1 }))).toBe(
      '"Part" can\'t be deleted: 1 product stage uses it.',
    );
    expect(
      refusal(
        'Part',
        used(
          { library: 'P', processes: 1200, stages: 0 },
          { library: 'Q', processes: 34, stages: 2 },
        ),
      ),
    ).toBe('"Part" can\'t be deleted: 1,234 processes and 2 product stages use it.');
  });

  it('is undefined when nothing links to it, also when a setup names it', () => {
    expect(refusal('Part', used())).toBeUndefined();
    expect(
      refusal('Part', { ...used(), setups: [{ id: 1, name: 'Run', library: 'P' }] }),
    ).toBeUndefined();
  });

  it('setupEffect says whether the setup stops or uses another product', () => {
    const setup = { id: 1, name: 'Run', library: 'P' };
    expect(setupEffect(setup)).toBe("can't be calculated without it");
    expect(setupEffect({ ...setup, instead: 'LibA' })).toMatch(
      /in LibA, so its results can change$/,
    );
  });

  it('countLabel leaves out what there is none of', () => {
    expect(countLabel({ processes: 1, stages: 0 })).toBe('1 process');
    expect(countLabel({ processes: 2, stages: 3 })).toBe('2 processes and 3 product stages');
  });
});
