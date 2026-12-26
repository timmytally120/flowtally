/**
 * Layered layout for the process network. Edges run supplier (`from`) to consumer (`to`); layers
 * are the longest path from the root along consumer-to-supplier steps, so the root sits on top.
 * Back-edges of cycles are ignored for layering. Order inside layers uses the barycentre heuristic.
 */

export interface LayoutEdge {
  from: number;
  to: number;
}

export interface LayoutOptions {
  nodeWidth: number;
  nodeHeight: number;
  gapX: number;
  gapY: number;
  /** Barycentre sweeps (down and up). */
  sweeps?: number;
}

export interface PlacedNode {
  id: number;
  layer: number;
  /** Position inside the layer. */
  order: number;
  x: number;
  y: number;
}

export interface LayoutResult {
  nodes: PlacedNode[];
  /** Indices (into the input edges) of edges dropped to break cycles or self-loops. */
  backEdges: number[];
  width: number;
  height: number;
}

export function layoutNetwork(
  ids: readonly number[],
  edges: readonly LayoutEdge[],
  root: number | undefined,
  opt: LayoutOptions,
): LayoutResult {
  const idSet = new Set(ids);
  // succ: consumer -> suppliers, pred: supplier -> consumers (edge indices).
  const succ = new Map<number, { edge: number; other: number }[]>();
  const pred = new Map<number, { edge: number; other: number }[]>();
  for (const id of ids) {
    succ.set(id, []);
    pred.set(id, []);
  }
  edges.forEach((e, i) => {
    if (idSet.has(e.from) && idSet.has(e.to) && e.from !== e.to) {
      succ.get(e.to)?.push({ edge: i, other: e.from });
      pred.get(e.from)?.push({ edge: i, other: e.to });
    }
  });

  // Roots: the given one first, then nodes without consumers, then anything left over.
  const starts: number[] = [];
  if (root !== undefined && idSet.has(root)) starts.push(root);
  for (const id of ids) if (id !== root && (pred.get(id)?.length ?? 0) === 0) starts.push(id);
  for (const id of ids) if (!starts.includes(id)) starts.push(id);

  // Iterative DFS: find back-edges and a stable visiting order.
  const state = new Map<number, 0 | 1 | 2>();
  const back = new Set<number>();
  const visitOrder: number[] = [];
  for (const s of starts) {
    if (state.get(s)) continue;
    state.set(s, 1);
    visitOrder.push(s);
    const stack: { id: number; i: number }[] = [{ id: s, i: 0 }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1] as { id: number; i: number };
      const out = succ.get(top.id) ?? [];
      if (top.i >= out.length) {
        state.set(top.id, 2);
        stack.pop();
        continue;
      }
      const { edge, other } = out[top.i++] as { edge: number; other: number };
      const st = state.get(other);
      if (st === 1) back.add(edge);
      else if (!st) {
        state.set(other, 1);
        visitOrder.push(other);
        stack.push({ id: other, i: 0 });
      }
    }
  }

  // Longest-path layering on the remaining DAG (Kahn).
  const layer = new Map<number, number>();
  const indeg = new Map<number, number>();
  for (const id of ids) indeg.set(id, 0);
  edges.forEach((e, i) => {
    if (!idSet.has(e.from) || !idSet.has(e.to) || e.from === e.to || back.has(i)) return;
    indeg.set(e.from, (indeg.get(e.from) ?? 0) + 1);
  });
  const queue = ids.filter((id) => indeg.get(id) === 0);
  for (const id of queue) layer.set(id, 0);
  for (let q = 0; q < queue.length; q++) {
    const id = queue[q] as number;
    for (const { edge, other } of succ.get(id) ?? []) {
      if (back.has(edge)) continue;
      layer.set(other, Math.max(layer.get(other) ?? 0, (layer.get(id) ?? 0) + 1));
      const d = (indeg.get(other) ?? 0) - 1;
      indeg.set(other, d);
      if (d === 0) queue.push(other);
    }
  }
  for (const id of ids) if (!layer.has(id)) layer.set(id, 0);

  const nLayers = Math.max(0, ...layer.values()) + 1;
  const layers: number[][] = Array.from({ length: nLayers }, () => []);
  for (const id of visitOrder) layers[layer.get(id) as number]?.push(id);

  // Barycentre ordering.
  const pos = new Map<number, number>();
  const refresh = () => layers.forEach((l) => l.forEach((id, i) => pos.set(id, i)));
  refresh();
  const bary = (id: number, links: { edge: number; other: number }[]): number => {
    const ps = links.filter((l) => !back.has(l.edge)).map((l) => pos.get(l.other) as number);
    return ps.length === 0 ? (pos.get(id) as number) : ps.reduce((a, b) => a + b, 0) / ps.length;
  };
  const sweeps = opt.sweeps ?? 4;
  for (let s = 0; s < sweeps; s++) {
    for (let l = 1; l < nLayers; l++) {
      reorder(layers[l] as number[], (id) => bary(id, pred.get(id) ?? []), pos);
      refresh();
    }
    for (let l = nLayers - 2; l >= 0; l--) {
      reorder(layers[l] as number[], (id) => bary(id, succ.get(id) ?? []), pos);
      refresh();
    }
  }

  // Coordinates: layers centred on the widest one.
  const stepX = opt.nodeWidth + opt.gapX;
  const widest = Math.max(1, ...layers.map((l) => l.length));
  const totalW = widest * stepX - opt.gapX;
  const nodes: PlacedNode[] = [];
  layers.forEach((l, li) => {
    const w = l.length * stepX - opt.gapX;
    const x0 = (totalW - w) / 2;
    l.forEach((id, oi) => {
      nodes.push({
        id,
        layer: li,
        order: oi,
        x: x0 + oi * stepX,
        y: li * (opt.nodeHeight + opt.gapY),
      });
    });
  });
  return {
    nodes,
    backEdges: [...back].sort((a, b) => a - b),
    width: ids.length === 0 ? 0 : totalW,
    height: ids.length === 0 ? 0 : nLayers * (opt.nodeHeight + opt.gapY) - opt.gapY,
  };
}

function reorder(layer: number[], key: (id: number) => number, pos: Map<number, number>): void {
  const keyed = layer.map((id) => ({ id, k: key(id), p: pos.get(id) as number }));
  keyed.sort((a, b) => a.k - b.k || a.p - b.p);
  keyed.forEach((e, i) => (layer[i] = e.id));
}

/** Cubic path from the supplier's top-centre to the consumer's bottom-centre. */
export function edgePath(
  supplier: { x: number; y: number },
  consumer: { x: number; y: number },
  nodeWidth: number,
  nodeHeight: number,
): string {
  const x1 = supplier.x + nodeWidth / 2;
  const y1 = supplier.y;
  const x2 = consumer.x + nodeWidth / 2;
  const y2 = consumer.y + nodeHeight;
  const dy = Math.max(20, Math.abs(y1 - y2) / 2);
  return `M ${x1} ${y1} C ${x1} ${y1 - dy}, ${x2} ${y2 + dy}, ${x2} ${y2}`;
}
