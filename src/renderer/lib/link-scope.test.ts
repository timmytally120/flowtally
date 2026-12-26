import { describe, expect, it } from 'vitest';
import { inScopeFirst } from './link-scope';

describe('inScopeFirst', () => {
  const refs = [
    { product: 'a', libraryId: 3 },
    { product: 'b', libraryId: 1 },
    { product: 'c', libraryId: 4 },
    { product: 'd', libraryId: 2 },
  ];
  it('puts the scope libraries first, keeping the order within each group', () => {
    expect(inScopeFirst(refs, new Set([1, 2])).map((r) => r.product)).toEqual(['b', 'd', 'a', 'c']);
  });
  it('keeps the order without a scope', () => {
    expect(inScopeFirst(refs, undefined).map((r) => r.product)).toEqual(['a', 'b', 'c', 'd']);
  });
});
