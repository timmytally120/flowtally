import { describe, expect, it } from 'vitest';
import type { NetworkNodeDto } from '../../../../shared/dto';
import { hiddenNote } from './hidden-note';

const node = (connector?: true) => ({ ...(connector && { connector }) }) as NetworkNodeDto;

describe('hiddenNote', () => {
  it('names the real reason', () => {
    const nodes = [node()];
    expect(hiddenNote({ nodes, hiddenByCutoff: 0, hiddenByMaxNodes: 0 })).toBeUndefined();
    expect(hiddenNote({ nodes, hiddenByCutoff: 1, hiddenByMaxNodes: 0 })).toBe(
      '1 process hidden by the cut-off',
    );
    expect(hiddenNote({ nodes, hiddenByCutoff: 0, hiddenByMaxNodes: 3 })).toBe(
      '3 processes hidden by Max nodes',
    );
    expect(hiddenNote({ nodes, hiddenByCutoff: 6, hiddenByMaxNodes: 3 })).toBe(
      '9 processes hidden: 6 by the cut-off, 3 by Max nodes',
    );
  });

  it('explains the dashed boxes', () => {
    expect(
      hiddenNote({ nodes: [node(), node(true)], hiddenByCutoff: 2, hiddenByMaxNodes: 0 }),
    ).toBe(
      '2 processes hidden by the cut-off. 1 process with a dashed outline shown only to link the others to the top',
    );
  });
});
