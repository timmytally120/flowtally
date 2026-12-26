import { describe, expect, it } from 'vitest';
import { cscColumn, cscFromTriplets, cscMulVec, cscMulVecTransposed, TripletBuilder } from './csc';

describe('CSC', () => {
  it('sums duplicates, sorts rows and drops exact zeros', () => {
    const m = cscFromTriplets(3, 2, [2, 0, 2, 1, 1], [0, 0, 0, 1, 1], [1, 5, 2, 4, -4]);
    expect(Array.from(m.colPtr)).toEqual([0, 2, 2]);
    expect(Array.from(m.rowIdx)).toEqual([0, 2]);
    expect(Array.from(m.values)).toEqual([5, 3]);
  });

  it('keeps columns independent when a row repeats across columns', () => {
    const t = new TripletBuilder(2, 3);
    t.add(0, 0, 1);
    t.add(0, 0, -1);
    t.add(0, 1, 2);
    t.add(1, 2, 3);
    t.add(0, 2, 4);
    const m = t.toCsc();
    expect(Array.from(m.colPtr)).toEqual([0, 0, 1, 3]);
    expect(Array.from(cscColumn(m, 2))).toEqual([4, 3]);
  });

  it('multiplies by a vector and its transpose', () => {
    const m = cscFromTriplets(2, 2, [0, 1, 0], [0, 0, 1], [1, 2, 3]);
    expect(Array.from(cscMulVec(m, [1, 1]))).toEqual([4, 2]);
    expect(Array.from(cscMulVecTransposed(m, [1, 1]))).toEqual([3, 3]);
  });

  it('rejects entries outside the matrix', () => {
    expect(() => new TripletBuilder(1, 1).add(1, 0, 1)).toThrow(RangeError);
  });
});
