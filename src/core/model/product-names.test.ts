import { describe, expect, it } from 'vitest';
import type { Process } from './process';
import { copyNames, providedNames, takenMessage } from './product-names';

const taken =
  (...names: string[]) =>
  (n: string) =>
    names.map((x) => x.toLowerCase()).includes(n.trim().toLowerCase());

describe('names of a copy', () => {
  it('keeps names that are free, and numbers the others', () => {
    expect(copyNames(['PET'], taken())).toEqual(['PET']);
    expect(copyNames(['PET'], taken('pet'))).toEqual(['PET (copy)']);
    expect(copyNames(['PET'], taken('PET', 'PET (copy)'))).toEqual(['PET (copy 2)']);
  });

  it('a copy of a copy counts on instead of repeating the suffix', () => {
    expect(copyNames(['PET (copy)'], taken('PET', 'PET (copy)'))).toEqual(['PET (copy 2)']);
    expect(copyNames(['PET (copy 2)'], taken('PET (copy 2)'))).toEqual(['PET (copy)']);
  });

  it('gives all products of one process the same number', () => {
    expect(copyNames(['Heat', 'Power', 'Ash'], taken('Heat', 'Power', 'Power (copy)'))).toEqual([
      'Heat (copy 2)',
      'Power (copy 2)',
      'Ash',
    ]);
  });

  it('never gives two products of one process the same name', () => {
    expect(copyNames(['A', 'A (copy)'], taken('A', 'A (copy)'))).toEqual([
      'A (copy 2)',
      'A (copy) (copy 2)',
    ]);
    expect(copyNames(['A', 'A (copy)'], taken('A'))).toEqual(['A (copy 2)', 'A (copy)']);
  });

  it('ends for names that differ only in the case of the suffix', () => {
    const names = ['X (Copy)', 'X (copy)'];
    expect(copyNames(names, taken('X (copy)'))).toEqual(['X (copy 2)', 'X (copy 2)']);
    expect(copyNames([...names, 'x'], taken('X', 'X (copy)'))).toEqual([
      'X (Copy) (copy 2)',
      'X (copy) (copy 2)',
      'x (copy 2)',
    ]);
  });

  it('copies a process that already has the same name twice', () => {
    expect(copyNames(['A', 'A'], taken('A'))).toEqual(['A (copy)', 'A (copy)']);
  });
});

describe('the names a process provides', () => {
  const base = { categoryType: 'Material', products: [{ name: 'P' }, { name: 'Q' }] };
  const names = (p: object) => providedNames({ ...base, ...p } as unknown as Process);

  it('are its products, its waste treatment, or its waste scenario', () => {
    expect(names({})).toEqual([
      { path: 'products.0.name', name: 'P' },
      { path: 'products.1.name', name: 'Q' },
    ]);
    const treatment = { products: [], wasteOutput: { kind: 'treatment', name: 'W' } };
    expect(names(treatment)).toEqual([{ path: 'wasteOutput.name', name: 'W' }]);
    expect(
      names({ categoryType: 'Waste scenario', wasteOutput: { kind: 'scenario', name: 'S' } }),
    ).toEqual([{ path: 'wasteOutput.name', name: 'S' }]);
  });
});

describe('takenMessage', () => {
  it('names what uses the name', () => {
    const t = { index: 0, name: ' PET ' };
    const by = (kind: 'process' | 'stage', name: string) =>
      takenMessage({ ...t, usedBy: { kind, id: 1, name } });
    expect(by('process', 'PET, at plant')).toMatch(
      /^"PET" is already used by the process "PET, at/,
    );
    expect(by('process', 'PET')).toMatch(/^"PET" is already used by another process in this/);
    expect(by('stage', 'PET')).toMatch(/^"PET" is already used by a product stage in this/);
    expect(takenMessage(t)).toMatch(/^Two products here are named "PET"/);
  });
});
