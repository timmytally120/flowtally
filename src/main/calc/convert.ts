/**
 * Turns engine results (Maps, typed arrays) into the plain DTOs of `shared/dto.ts`.
 * Pure and Electron-free.
 */
import {
  hasIndicatorStep,
  INDICATOR_STEPS,
  indicatorCategories,
  type EngineDiagnostic,
  type NetworkNode,
  type ProcessNetwork,
  type TableSource,
  type TreeNode,
} from '../../core/engine';
import type {
  CalcSummary,
  DiagnosticDto,
  NetworkDto,
  NetworkEdgeDto,
  NetworkNodeDto,
  TreeDto,
  TreeNodeDto,
} from '../../shared/dto';

/** The indicators the calculation's method gives, with their categories. */
export function indicatorStepsOf(r: Pick<TableSource, 'method'>): CalcSummary['indicatorSteps'] {
  const m = r.method;
  if (!m) return [];
  return INDICATOR_STEPS.filter((step) => hasIndicatorStep(m, step)).map((step) => ({
    step,
    categories: indicatorCategories(m, step).map((c) => ({ name: c.name, unit: c.unit })),
  }));
}

export const MAX_DIAGNOSTICS = 200;

export function diagnosticsDto(list: readonly EngineDiagnostic[]): {
  diagnostics: DiagnosticDto[];
  diagnosticCounts: Record<string, number>;
} {
  const diagnosticCounts: Record<string, number> = {};
  for (const d of list) diagnosticCounts[d.code] = (diagnosticCounts[d.code] ?? 0) + 1;
  // Errors and warnings first, so the cap drops info rows (e.g. thousands of missing CFs).
  const rank = { error: 0, warning: 1, info: 2 } as const;
  const sorted = [...list].sort((a, b) => rank[a.severity] - rank[b.severity]);
  return {
    diagnostics: sorted.slice(0, MAX_DIAGNOSTICS).map((d) => ({
      severity: d.severity,
      code: d.code,
      message: d.message,
      ...(d.item !== undefined && { item: d.item }),
    })),
    diagnosticCounts,
  };
}

const share = (v: number, scale: number) => (scale === 0 ? 0 : v / scale);

/**
 * One indicator of a network, ready to draw. Shares are of the column's own result.
 *
 * Processes below the cut-off or past `maxNodes` are hidden, except where a shown process would
 * lose its link to the top: then the path that carries the most to it stays
 * (B26), marked `connector` and not counted in `maxNodes`.
 */
export function networkDto(
  network: ProcessNetwork,
  options: { indicator?: number; cutoff?: number; maxNodes?: number } = {},
): NetworkDto {
  const k = options.indicator ?? network.indicators.length - 1;
  const indicator = network.indicators[k];
  if (!indicator) throw new Error(`No indicator ${k}`);
  const scale = Math.abs(network.total[k] ?? 0);
  const threshold = scale * (options.cutoff ?? 0);
  const maxNodes = Math.max(1, options.maxNodes ?? 60);
  const valueOf = (n: NetworkNode) => (n.cumulative[k] ?? 0) * network.onceThrough(n.activity);

  const shown = new Set([network.root]);
  const belowCutoff = new Set<number>();
  // Largest first. The loop correction costs a solve, so only nodes that may be shown get it; it
  // makes values smaller (except in a loop of credits, where a node just under the cut-off stays
  // hidden).
  const bySize = [...network.nodes.values()].sort(
    (a, b) => Math.abs(b.cumulative[k] ?? 0) - Math.abs(a.cumulative[k] ?? 0),
  );
  for (const n of bySize) {
    if (n.activity === network.root) continue;
    if (Math.abs(n.cumulative[k] ?? 0) < threshold) belowCutoff.add(n.activity);
    else if (shown.size < maxNodes) {
      if (Math.abs(valueOf(n)) < threshold) belowCutoff.add(n.activity);
      else shown.add(n.activity);
    }
  }
  const connectors = connectorsOf(network, shown, k);

  const drawn = (activity: number) => shown.has(activity) || connectors.has(activity);
  const nodes: NetworkNodeDto[] = [...network.nodes.values()]
    .filter((n) => drawn(n.activity))
    .map((n) => {
      const value = valueOf(n);
      return {
        activity: n.activity,
        product: n.product,
        label: n.label,
        processName: n.processName,
        library: n.library,
        unit: n.unit,
        amount: n.amount,
        direct: n.direct[k] ?? 0,
        cumulative: value,
        share: share(value, scale),
        ...(connectors.has(n.activity) && { connector: true as const }),
      };
    })
    .sort((a, b) => {
      if (a.activity === network.root) return -1;
      if (b.activity === network.root) return 1;
      return Math.abs(b.cumulative) - Math.abs(a.cumulative);
    });
  const edges: NetworkEdgeDto[] = network.edges
    .filter((e) => drawn(e.from) && drawn(e.to))
    .map((e) => {
      const value = (e.cumulative[k] ?? 0) * network.onceThrough(e.from, e.to);
      return {
        from: e.from,
        to: e.to,
        amount: e.amount,
        cumulative: value,
        share: share(value, scale),
      };
    });
  const hiddenByCutoff = [...belowCutoff].filter((j) => !connectors.has(j)).length;
  return {
    indicator: { name: indicator.name, unit: indicator.unit },
    root: network.root,
    nodes,
    edges,
    hiddenByCutoff,
    hiddenByMaxNodes: network.nodes.size - nodes.length - hiddenByCutoff,
  };
}

/** The hidden processes that link `shown` ones to the root, when no shown process does. */
function connectorsOf(
  network: ProcessNetwork,
  shown: ReadonlySet<number>,
  k: number,
): ReadonlySet<number> {
  const connectors = new Set<number>();
  // Per consumer: each supplier and what it delivers there, adding up its lines.
  const suppliers = new Map<number, Map<number, number>>();
  for (const e of network.edges) {
    let from = suppliers.get(e.to);
    if (!from) suppliers.set(e.to, (from = new Map<number, number>()));
    from.set(e.from, (from.get(e.from) ?? 0) + (e.cumulative[k] ?? 0));
  }
  // What is linked to the root through drawn nodes only.
  const linked = new Set<number>();
  const link = (from: number) => {
    const stack = [from];
    while (stack.length > 0) {
      const j = stack.pop()!;
      if (linked.has(j)) continue;
      linked.add(j);
      for (const s of suppliers.get(j)?.keys() ?? []) {
        if (shown.has(s) || connectors.has(s)) stack.push(s);
      }
    }
  };
  link(network.root);
  if (linked.size === shown.size) return connectors;

  const consumer = widestPaths(network.root, suppliers);
  for (const j of shown) {
    if (linked.has(j)) continue;
    // Up to the first process that is linked already; `top` is the one just below it.
    let top = j;
    for (let up = consumer.get(j); up !== undefined && !linked.has(up); up = consumer.get(up)) {
      if (!shown.has(up)) connectors.add(up);
      top = up;
    }
    link(top);
  }
  return connectors;
}

/**
 * For each activity, the consumer it is reached from on its best path from the root: the path whose
 * smallest link is the largest (the first in the inputs' order when equal). Dijkstra's algorithm
 * with "smallest link" in place of the distance.
 */
function widestPaths(
  root: number,
  suppliers: ReadonlyMap<number, ReadonlyMap<number, number>>,
): ReadonlyMap<number, number> {
  const consumer = new Map<number, number>();
  const width = new Map<number, number>([[root, Infinity]]);
  const done = new Set<number>();
  // Binary heap of [width, sequence, activity], widest (then oldest) on top.
  const heap: [number, number, number][] = [];
  const before = (a: (typeof heap)[0], b: (typeof heap)[0]) =>
    a[0] > b[0] || (a[0] === b[0] && a[1] < b[1]);
  let sequence = 0;
  const push = (w: number, j: number) => {
    let i = heap.push([w, sequence++, j]) - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!before(heap[i]!, heap[p]!)) break;
      [heap[i], heap[p]] = [heap[p]!, heap[i]!];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1;
        let best = i;
        if (l < heap.length && before(heap[l]!, heap[best]!)) best = l;
        if (l + 1 < heap.length && before(heap[l + 1]!, heap[best]!)) best = l + 1;
        if (best === i) break;
        [heap[i], heap[best]] = [heap[best]!, heap[i]!];
        i = best;
      }
    }
    return top;
  };
  push(Infinity, root);
  while (heap.length > 0) {
    const [w, , j] = pop();
    if (done.has(j)) continue;
    done.add(j);
    for (const [s, delivered] of suppliers.get(j) ?? []) {
      if (done.has(s)) continue;
      // Single precision: rounding noise must not decide between equal paths.
      const next = Math.min(w, Math.fround(Math.abs(delivered)));
      const known = width.get(s);
      if (known !== undefined && next <= known) continue;
      width.set(s, next);
      consumer.set(s, j);
      push(next, s);
    }
  }
  return consumer;
}

export function treeDto(network: ProcessNetwork, tree: TreeNode, indicator: number): TreeDto {
  const ind = network.indicators[indicator];
  if (!ind) throw new Error(`No indicator ${indicator}`);
  const scale = Math.abs(tree.cumulative[indicator] ?? 0);
  let truncated = false;
  const visit = (t: TreeNode): TreeNodeDto => {
    const value = t.cumulative[indicator] ?? 0;
    const node = network.nodes.get(t.activity);
    return {
      activity: t.activity,
      product: t.product,
      label: node?.label ?? t.product,
      processName: node?.processName ?? '',
      library: t.library,
      unit: node?.unit ?? '',
      amount: t.amount,
      value,
      share: share(value, scale),
      ...(t.loop && { loop: true }),
      ...(t.truncated && { truncated: (truncated = true) }),
      children: t.children.map(visit),
    };
  };
  const root = visit(tree);
  return { indicator: { name: ind.name, unit: ind.unit }, root, truncated };
}
