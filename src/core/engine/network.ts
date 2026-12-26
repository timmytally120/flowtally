import type { CalculationResult } from './calculate';
import { activityLabels } from './labels';
import {
  hasIndicatorStep,
  indicatorCategories,
  resolveIndicator,
  type IndicatorChoice,
  type ResolvedIndicator,
} from './lcia/indicators';
import type { CompiledMethod } from './lcia/types';
import { blockStructure } from './solver';

/** The `activity` of the made-up "Total" node on top of an Analyze of several products. */
export const TOTAL_ACTIVITY = -1;

export interface NetworkNode {
  readonly activity: number;
  readonly product: string;
  /** The product, with the process's name added where that alone is ambiguous (`activityLabels`). */
  readonly label: string;
  readonly processName: string;
  readonly library: string;
  readonly unit: string;
  /** Total output of the activity in this column (its scaling). */
  readonly amount: number;
  /** Per indicator: the activity's own direct contribution. */
  readonly direct: Float64Array;
  /**
   * Per indicator: everything needed to supply `amount`, upstream included. Inside a loop this
   * counts the loop's feedback again; `ProcessNetwork.onceThrough` takes that out.
   */
  readonly cumulative: Float64Array;
}

export interface NetworkEdge {
  /** Supplying activity. */
  readonly from: number;
  /** Consuming activity. */
  readonly to: number;
  /** Product flowing along the edge, in the provider's unit; negative for avoided products. */
  readonly amount: number;
  /** Per indicator: the provider's cumulative result for `amount`. */
  readonly cumulative: Float64Array;
}

/** The process network of one result column (the Network and Tree views). */
export interface ProcessNetwork {
  readonly indicators: readonly ResolvedIndicator[];
  /** Activities with non-zero scaling, keyed by activity index. */
  readonly nodes: ReadonlyMap<number, NetworkNode>;
  readonly edges: readonly NetworkEdge[];
  /** The activity the column was calculated for; `TOTAL_ACTIVITY` when there are several. */
  readonly root: number;
  /** The amount of `root` asked for (inside a loop, `root` makes more than this). */
  readonly rootAmount: number;
  /** Per indicator: the column's result, as in the impact tables (the 100 % of network and tree). */
  readonly total: Float64Array;
  /**
   * The part of an activity's cumulative results to show for it: 1 outside loops. Inside a loop its
   * output includes what its own supply chain uses, so its cumulative results hold that part twice.
   * What is left is what the column would lose without the activity (B26: 1.22, not 1.36). Costs
   * one solve per activity inside a loop; cached.
   *
   * With `consumer`: the same for the line to that consumer. A line that leaves the loop already
   * holds the result of just what it delivers, so it is 1.
   */
  onceThrough(activity: number, consumer?: number): number;
}

/**
 * Builds the network of a result column for the indicators asked for (default: every impact
 * category, plus `Single score` when the method has one). Each costs one transposed solve and a
 * value per box and line, so ask only for what is shown. Per-unit cumulative results are `y =
 * A⁻ᵀ·m`, where `m` holds each activity's direct flows per unit, taken through the steps to the
 * indicator.
 *
 * The network starts at what the column was calculated for: its product, one input, or a
 * "Total" node over several products. The product's own column is that one node, without inputs.
 */
export function buildNetwork(
  r: CalculationResult,
  column = 0,
  choices?: readonly IndicatorChoice[],
): ProcessNetwork {
  const m = r.method;
  const perUnit = r.perUnitImpacts;
  if (!m || !perUnit) throw new Error('The process network needs a method');
  const col = r.columns[column];
  if (!col) throw new Error(`No result column ${column}`);
  const sys = r.system;
  const n = sys.activities.length;
  const indicators = (choices ?? impactsAndScore(m)).map((c) => resolveIndicator(m, c));
  const h = new Float64Array(perUnit.length);
  const rows = indicators.map((ind) => {
    const row = new Float64Array(n);
    for (let j = 0; j < n; j++) {
      for (let c = 0; c < perUnit.length; c++) h[c] = perUnit[c]![j]!;
      row[j] = ind.valueFor(h);
    }
    return row;
  });
  const perUnitCumulative = rows.map((row) => r.factorization.solveTransposed(row));
  const at = (vectors: readonly Float64Array[], j: number, scale: number) =>
    Float64Array.from(vectors, (v) => v[j]! * scale);

  const nodes = new Map<number, NetworkNode>();
  const label = activityLabels(r);
  const edges: NetworkEdge[] = [];
  const demanded = new Set(col.demand.map((d) => d.activity));
  for (let j = 0; j < n; j++) {
    const s = col.scaling[j]!;
    if (s === 0 && !demanded.has(j)) continue;
    const a = sys.activities[j]!;
    nodes.set(j, {
      activity: j,
      product: a.product,
      label: label(j),
      processName: a.processName,
      library: a.library,
      unit: a.unit,
      amount: s,
      direct: at(rows, j, s),
      cumulative: at(col.ownOnly ? rows : perUnitCumulative, j, s),
    });
    if (col.ownOnly || s === 0) continue;
    for (const link of sys.links[j]!) {
      const amount = -link.amount * s;
      edges.push({
        from: link.provider,
        to: j,
        amount,
        cumulative: at(perUnitCumulative, link.provider, amount),
      });
    }
  }
  const total = new Float64Array(indicators.length);
  for (const d of col.demand) {
    const part = at(col.ownOnly ? rows : perUnitCumulative, d.activity, d.amount);
    part.forEach((v, k) => (total[k]! += v));
    if (col.demand.length > 1) {
      edges.push({ from: d.activity, to: TOTAL_ACTIVITY, amount: d.amount, cumulative: part });
    }
  }
  const [only] = col.demand;
  const single = only !== undefined && col.demand.length === 1;
  if (!single) {
    nodes.set(TOTAL_ACTIVITY, {
      activity: TOTAL_ACTIVITY,
      product: 'Total',
      label: 'Total',
      processName: '',
      library: '',
      unit: '',
      amount: 1,
      direct: new Float64Array(indicators.length),
      cumulative: total,
    });
  }
  return {
    indicators,
    nodes,
    edges,
    root: single ? only.activity : TOTAL_ACTIVITY,
    rootAmount: single ? only.amount : 1,
    total,
    onceThrough: col.ownOnly ? () => 1 : loopCorrection(r),
  };
}

function impactsAndScore(m: CompiledMethod): IndicatorChoice[] {
  const out: IndicatorChoice[] = indicatorCategories(m, 'Characterization').map((c) => ({
    step: 'Characterization',
    category: c.name,
  }));
  if (hasIndicatorStep(m, 'Single score')) out.push({ step: 'Single score' });
  return out;
}

/** One per calculation: it doesn't depend on the column or the indicator, and costs solves. */
const loopCorrections = new WeakMap<CalculationResult, ProcessNetwork['onceThrough']>();

function loopCorrection(r: CalculationResult): ProcessNetwork['onceThrough'] {
  let f = loopCorrections.get(r);
  if (!f) loopCorrections.set(r, (f = newLoopCorrection(r)));
  return f;
}

function newLoopCorrection(r: CalculationResult): ProcessNetwork['onceThrough'] {
  const { blockOf, count } = blockStructure(r.system.a);
  const size = new Int32Array(count);
  for (const b of blockOf) size[b]!++;
  const cache = new Map<number, number>();
  return (j, consumer = j) => {
    if (j === TOTAL_ACTIVITY || consumer === TOTAL_ACTIVITY) return 1;
    if (blockOf[consumer] !== blockOf[j]) return 1;
    const inLoop = size[blockOf[j]!]! > 1 || r.system.links[j]!.some((l) => l.provider === j);
    if (!inLoop) return 1;
    let part = cache.get(j);
    if (part === undefined) {
      const unit = new Float64Array(blockOf.length);
      unit[j] = 1;
      // What the activity makes in total to deliver one unit out of the loop.
      const made = r.factorization.solve(unit)[j]!;
      part = made === 0 ? 1 : 1 / made;
      cache.set(j, part);
    }
    return part;
  };
}

export interface TreeNode {
  readonly activity: number;
  readonly product: string;
  readonly library: string;
  /** Amount supplied to the parent (the root: the demanded amount). */
  readonly amount: number;
  /** Per indicator, for `amount`. */
  readonly cumulative: Float64Array;
  readonly children: readonly TreeNode[];
  /** The activity already appears on the path from the root: not expanded further. */
  readonly loop?: boolean;
  /** Children left out because the tree reached `maxNodes`. */
  readonly truncated?: boolean;
}

export interface TreeOptions {
  readonly maxDepth?: number;
  /** Hide branches below this share of the root's |cumulative| for `indicator` (display only). */
  readonly cutoff?: number;
  /** Index into `network.indicators` used for the cut-off; defaults to the last (single score). */
  readonly indicator?: number;
  /**
   * Stop expanding after this many nodes: a shared supplier is repeated on every path, so the tree
   * of a large system grows exponentially without a cut-off. Default: no limit.
   */
  readonly maxNodes?: number;
}

/** Unfolds the network into a tree from its root, guarding against loops. */
export function expandTree(network: ProcessNetwork, options: TreeOptions = {}): TreeNode {
  const { maxDepth = 10, cutoff = 0, maxNodes = Infinity } = options;
  let budget = maxNodes - 1;
  const k = options.indicator ?? network.indicators.length - 1;
  const byConsumer = new Map<number, NetworkEdge[]>();
  for (const e of network.edges) {
    const list = byConsumer.get(e.to);
    if (list) list.push(e);
    else byConsumer.set(e.to, [e]);
  }
  const threshold = Math.abs(network.total[k] ?? 0) * cutoff;
  const perUnit = (j: number) => {
    const node = network.nodes.get(j);
    return node && node.amount !== 0
      ? Float64Array.from(node.cumulative, (v) => v / node.amount)
      : undefined;
  };

  const visit = (
    j: number,
    amount: number,
    cumulative: Float64Array,
    path: Set<number>,
    depth: number,
  ): TreeNode => {
    const a = network.nodes.get(j);
    const base = {
      activity: j,
      product: a?.product ?? '',
      library: a?.library ?? '',
      amount,
      cumulative,
    };
    if (path.has(j)) return { ...base, children: [], loop: true };
    if (depth >= maxDepth) return { ...base, children: [] };
    const node = network.nodes.get(j);
    const scale = node && node.amount !== 0 ? amount / node.amount : 0;
    path.add(j);
    const children: TreeNode[] = [];
    for (const e of byConsumer.get(j) ?? []) {
      const childAmount = e.amount * scale;
      const unit = perUnit(e.from);
      const childCum = unit
        ? Float64Array.from(unit, (v) => v * childAmount)
        : e.cumulative.map((v) => v * scale);
      if (Math.abs(childCum[k] ?? 0) < threshold) continue;
      if (budget <= 0) {
        path.delete(j);
        return { ...base, children, truncated: true };
      }
      budget -= 1;
      children.push(visit(e.from, childAmount, childCum, path, depth + 1));
    }
    path.delete(j);
    return { ...base, children };
  };
  return visit(network.root, network.rootAmount, network.total, new Set(), 0);
}
