import { describe, expect, it } from 'vitest';
import type { MethodFactorRow, MethodInfo, MethodSummary } from '../../../shared/dto';
import { filterFactors, groupMethods, methodSteps } from './method-groups';

const m = (id: number, name: string, library: string, category?: string): MethodSummary => ({
  id,
  libraryId: 1,
  library,
  name,
  ...(category !== undefined && { category }),
});
const list = [m(1, 'Zeta', 'B lib'), m(2, 'Alpha', 'B lib', 'Climate'), m(3, 'Mid', 'A lib')];

describe('groupMethods', () => {
  it('groups by library and sorts both levels', () => {
    const g = groupMethods(list, '');
    expect(g.map((x) => x.library)).toEqual(['A lib', 'B lib']);
    expect(g[1]!.methods.map((x) => x.name)).toEqual(['Alpha', 'Zeta']);
  });
  it('filters on name, category and library, dropping empty groups', () => {
    expect(groupMethods(list, 'alp').map((x) => x.library)).toEqual(['B lib']);
    expect(groupMethods(list, 'climate')[0]!.methods).toHaveLength(1);
    expect(groupMethods(list, 'a lib')[0]!.methods[0]!.name).toBe('Mid');
    expect(groupMethods(list, 'nothing')).toEqual([]);
  });
});

describe('methodSteps', () => {
  it('maps the use flags to labelled steps', () => {
    const info = {
      useDamage: true,
      useNormalization: false,
      useWeighting: true,
      useAddition: false,
    } as MethodInfo;
    expect(methodSteps(info)).toEqual([
      { label: 'Damage assessment', used: true },
      { label: 'Normalisation', used: false },
      { label: 'Weighting', used: true },
      { label: 'Single score', used: false },
    ]);
  });
});

describe('filterFactors', () => {
  const rows: MethodFactorRow[] = [
    {
      id: 1,
      substance: 'Carbon dioxide',
      compartment: 'air',
      subCompartment: '(unspecified)',
      cas: '000124-38-9',
      value: 1,
      unit: 'kg',
    },
    {
      id: 2,
      substance: 'Methane',
      compartment: 'air',
      subCompartment: 'low. pop.',
      value: 28,
      unit: 'kg',
    },
    {
      id: 3,
      substance: 'Methane',
      compartment: 'water',
      subCompartment: '(unspecified)',
      location: 'RER',
      value: 3,
      unit: 'kg',
    },
  ];
  it('matches every word against substance, CAS, compartments and location, keeping stored order', () => {
    expect(filterFactors(rows, '')).toEqual(rows);
    expect(filterFactors(rows, '  ')).toEqual(rows);
    expect(filterFactors(rows, 'METHANE')).toEqual([rows[1], rows[2]]);
    expect(filterFactors(rows, 'methane air')).toEqual([rows[1]]);
    expect(filterFactors(rows, '124-38')).toEqual([rows[0]]);
    expect(filterFactors(rows, 'rer')).toEqual([rows[2]]);
    expect(filterFactors(rows, 'nitrous')).toEqual([]);
  });
});
