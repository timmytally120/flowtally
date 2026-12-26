import { describe, expect, it } from 'vitest';
import type { CategoryCount, StageSummary } from '../../../shared/dto';
import {
  categoryTypes,
  childFolders,
  directCount,
  isDirectCategory,
  splitCategory,
  stageGroups,
  stageTypeLabel,
} from './categories';

const cats: CategoryCount[] = [
  { categoryType: 'Material', category: 'Metals\\Steel', count: 3 },
  { categoryType: 'Material', category: 'metals/Aluminium', count: 2 },
  { categoryType: 'Material', category: 'Metals', count: 1 },
  { categoryType: 'Material', category: 'Plastics', count: 4 },
  { categoryType: 'Energy', category: '', count: 5 },
  { categoryType: 'energy', category: 'Electricity', count: 1 },
];

describe('splitCategory', () => {
  it('splits on either separator and drops empty segments', () => {
    expect(splitCategory('Metals\\Steel')).toEqual(['Metals', 'Steel']);
    expect(splitCategory(' Metals / Steel \\')).toEqual(['Metals', 'Steel']);
    expect(splitCategory('')).toEqual([]);
  });
});

describe('isDirectCategory', () => {
  it('compares whole paths case-insensitively', () => {
    expect(isDirectCategory('Metals/steel', ['metals', 'Steel'])).toBe(true);
    expect(isDirectCategory('Metals\\Steel\\Sheet', ['Metals', 'Steel'])).toBe(false);
    expect(isDirectCategory('', [])).toBe(true);
  });
});

describe('categoryTypes', () => {
  it('merges types that differ only in case and sorts them', () => {
    expect(categoryTypes(cats)).toEqual([
      { name: 'Energy', count: 6 },
      { name: 'Material', count: 10 },
    ]);
  });
});

describe('childFolders', () => {
  it('groups first segments with counts, merging case variants', () => {
    expect(childFolders(cats, 'Material', [])).toEqual([
      { name: 'Metals', count: 6 },
      { name: 'Plastics', count: 4 },
    ]);
  });
  it('descends into a prefix', () => {
    expect(childFolders(cats, 'Material', ['metals'])).toEqual([
      { name: 'Aluminium', count: 2 },
      { name: 'Steel', count: 3 },
    ]);
    expect(childFolders(cats, 'Material', ['Plastics'])).toEqual([]);
  });
});

describe('directCount', () => {
  it('counts only processes filed at the path itself', () => {
    expect(directCount(cats, 'Material', ['Metals'])).toBe(1);
    expect(directCount(cats, 'Material', [])).toBe(0);
    expect(directCount(cats, 'Energy', [])).toBe(5);
  });
});

describe('stageGroups', () => {
  it('counts per type in the usual order', () => {
    const st = (stageType: StageSummary['stageType']): StageSummary => ({
      id: 1,
      libraryId: 1,
      library: 'L',
      name: 'n',
      stageType,
      category: '',
      unverified: false,
    });
    expect(stageGroups([st('reuse'), st('assembly'), st('reuse')])).toEqual([
      { type: 'assembly', count: 1 },
      { type: 'reuse', count: 2 },
    ]);
    expect(stageTypeLabel('life cycle')).toBe('Life cycle');
  });
});
