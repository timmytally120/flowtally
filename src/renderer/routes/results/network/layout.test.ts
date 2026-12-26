import { describe, expect, it } from 'vitest';
import { edgePath, layoutNetwork } from './layout';

const OPT = { nodeWidth: 100, nodeHeight: 40, gapX: 10, gapY: 20 };
const byId = (r: ReturnType<typeof layoutNetwork>) => new Map(r.nodes.map((n) => [n.id, n]));

describe('layoutNetwork', () => {
  it('puts the root on top and suppliers by longest path', () => {
    // 1 <- 2 <- 3, and 1 <- 3 directly: 3 must be in layer 2.
    const r = layoutNetwork(
      [1, 2, 3],
      [
        { from: 2, to: 1 },
        { from: 3, to: 2 },
        { from: 3, to: 1 },
      ],
      1,
      OPT,
    );
    const n = byId(r);
    expect(n.get(1)?.layer).toBe(0);
    expect(n.get(2)?.layer).toBe(1);
    expect(n.get(3)?.layer).toBe(2);
    expect(r.backEdges).toEqual([]);
  });

  it('breaks cycles without hanging', () => {
    const r = layoutNetwork(
      [1, 2, 3],
      [
        { from: 2, to: 1 },
        { from: 3, to: 2 },
        { from: 1, to: 3 },
        { from: 2, to: 2 },
      ],
      1,
      OPT,
    );
    expect(r.nodes).toHaveLength(3);
    expect(r.backEdges).toContain(2);
    expect(byId(r).get(1)?.layer).toBe(0);
  });

  it('never overlaps nodes in a layer', () => {
    const ids = [0, 1, 2, 3, 4, 5, 6];
    const edges = ids.slice(1).map((i) => ({ from: i, to: 0 }));
    const r = layoutNetwork(ids, edges, 0, OPT);
    const sup = r.nodes.filter((n) => n.layer === 1).sort((a, b) => a.x - b.x);
    expect(sup).toHaveLength(6);
    for (let i = 1; i < sup.length; i++) {
      expect((sup[i]?.x ?? 0) - (sup[i - 1]?.x ?? 0)).toBeGreaterThanOrEqual(OPT.nodeWidth);
    }
    expect(r.width).toBe(6 * 110 - 10);
    expect(byId(r).get(0)?.x).toBeCloseTo((r.width - OPT.nodeWidth) / 2);
  });

  it('orders by barycentre to avoid a crossing', () => {
    // Root A has suppliers B, C; B's supplier is D, C's is E. Start order is visit order.
    const r = layoutNetwork(
      [1, 2, 3, 4, 5],
      [
        { from: 2, to: 1 },
        { from: 3, to: 1 },
        { from: 5, to: 3 },
        { from: 4, to: 2 },
      ],
      1,
      OPT,
    );
    const n = byId(r);
    const order2 = n.get(2)?.order as number;
    const order3 = n.get(3)?.order as number;
    expect(order2 < order3).toBe((n.get(4)?.order as number) < (n.get(5)?.order as number));
  });

  it('handles empty input and disconnected nodes', () => {
    expect(layoutNetwork([], [], undefined, OPT).nodes).toEqual([]);
    const r = layoutNetwork([1, 2], [], 1, OPT);
    expect(r.nodes.map((n) => n.layer)).toEqual([0, 0]);
  });
});

describe('edgePath', () => {
  it('starts at the supplier and ends at the consumer', () => {
    const p = edgePath({ x: 0, y: 100 }, { x: 0, y: 0 }, 100, 40);
    expect(p.startsWith('M 50 100')).toBe(true);
    expect(p.endsWith('50 40')).toBe(true);
  });
});
