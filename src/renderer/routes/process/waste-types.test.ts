import { describe, expect, it } from 'vitest';
import { wasteTypesOf } from './waste-types';

describe('wasteTypesOf', () => {
  const t = wasteTypesOf(['Aluminium', 'Glass']);
  it('knows the listed types and the special values, in any case', () => {
    for (const n of ['Aluminium', ' glass ', 'NOT defined', 'All waste types', 'others', '']) {
      expect(t.knows(n), n).toBe(true);
    }
    expect(t.knows('Alumnium')).toBe(false);
  });

  it('suggests "All waste types" only where waste is treated, and "Others" for a row', () => {
    expect(t.ofProduct.map((s) => s.label)).toEqual(['not defined', 'Aluminium', 'Glass']);
    expect(t.ofWaste.map((s) => s.label)).toEqual([
      'All waste types',
      'not defined',
      'Aluminium',
      'Glass',
    ]);
    expect(t.ofRow.map((s) => s.label)).toEqual([
      'All waste types',
      'not defined',
      'Others',
      'Aluminium',
      'Glass',
    ]);
    expect(wasteTypesOf(['others']).ofRow).toHaveLength(3);
  });

  it('flags nothing until the list has loaded', () => {
    expect(wasteTypesOf(undefined).knows('Anything')).toBe(true);
  });
});
