import { describe, expect, it } from 'vitest';
import { deleteQuestion } from './library-text';

const c = (processes: number, stages: number, setups: number, methods: number) => ({
  processes,
  stages,
  setups,
  methods,
});

describe('deleteQuestion', () => {
  it('names what goes', () => {
    expect(deleteQuestion({ name: 'X', counts: c(12, 0, 0, 2) })).toBe(
      'Delete "X" with 12 processes and 2 methods? This cannot be undone.',
    );
    expect(deleteQuestion({ name: 'X', counts: c(1, 1, 3, 0) })).toBe(
      'Delete "X" with 1 process, 1 product stage and 3 setups? This cannot be undone.',
    );
    expect(deleteQuestion({ name: 'X', counts: c(0, 0, 0, 0) })).toBe(
      'Delete "X"? This cannot be undone.',
    );
  });
});
