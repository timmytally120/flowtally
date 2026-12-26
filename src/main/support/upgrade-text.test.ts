import { describe, expect, it } from 'vitest';
import { asksFirst, upgradeAnswer, upgradeQuestion } from './upgrade-text';

describe('messages about a database upgrade', () => {
  it('asks first only for a large database', () => {
    expect(asksFirst(395_878_400)).toBe(false);
    expect(asksFirst(500_000_000)).toBe(true);
  });

  it('says how much room the copy needs, and where it is afterwards', () => {
    expect(upgradeQuestion('work.db', 612_400_000, false).detail).toContain('612 MB of disk space');
    expect(upgradeQuestion('work.db', 1_660_000_000, false).detail).toContain(
      '1.7 GB of disk space',
    );
    expect(upgradeQuestion('work.db', 1e9, false).detail).not.toContain('Quit');
    expect(upgradeQuestion('work.db', 1e9, true).detail).toContain(
      'Quit leaves the database unchanged',
    );
    const copy = 'C:\\data\\work (before upgrade from schema 10, 2026-12-25 140312).db';
    expect(upgradeAnswer('work.db', copy)).toEqual({
      message: 'work.db was upgraded for this version of Flowtally.',
      detail: expect.stringContaining(copy) as string,
    });
  });
});
