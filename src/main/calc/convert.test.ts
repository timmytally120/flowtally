import { describe, expect, it } from 'vitest';
import {
  buildNetwork,
  calculate,
  expandTree,
  type EngineDiagnostic,
  type ProcessNetwork,
} from '../../core/engine';
import { loadFixture, setupOf } from '../../../test/helpers/golden-synthetic';
import { diagnosticsDto, MAX_DIAGNOSTICS, networkDto, treeDto } from './convert';

/**
 * Fixture B26: reference values with 3 digits. R uses 1 kg each of A, B and C; each of those uses 1
 * kWh of E, the only emitter. U and V form a loop.
 */
describe('networkDto against reference values (B26)', () => {
  const { model, cases, method } = loadFixture('b26');
  const networkOf = (product: string) => {
    const c = cases.find((x) => x.product === product)!;
    const setup = { ...setupOf(c, 'EXAMPLE'), method: { method: method!.name } };
    return buildNetwork(calculate(model, setup, method));
  };
  const boxes = (d: ReturnType<typeof networkDto>) =>
    Object.fromEntries(
      d.nodes.map((n) => [n.product.slice(4), [n.amount, n.cumulative, n.share].map(three)]),
    );
  const lines = (d: ReturnType<typeof networkDto>) => {
    const name = new Map(d.nodes.map((n) => [n.activity, n.product.slice(4)]));
    return d.edges.map((e) => `${name.get(e.from)}>${name.get(e.to)}`).sort();
  };
  const three = (v: number) => Number(v.toPrecision(3));
  const connectors = (d: ReturnType<typeof networkDto>) =>
    d.nodes.filter((n) => n.connector).map((n) => n.product);

  it('cut-off 0 %: five boxes and six lines', () => {
    const d = networkDto(networkOf('B26-R'));
    expect(boxes(d)).toEqual({
      R: [1, 3, 1],
      A: [1, 1, 0.333],
      B: [1, 1, 0.333],
      C: [1, 1, 0.333],
      E: [10.8, 3, 1],
    });
    expect(lines(d)).toEqual(['A>R', 'B>R', 'C>R', 'E>A', 'E>B', 'E>C']);
    expect(connectors(d)).toEqual([]);
    expect([d.hiddenByCutoff, d.hiddenByMaxNodes]).toEqual([0, 0]);
  });

  it.each([0.34, 0.5])('cut-off %f: A stays to link E to R', (cutoff) => {
    const d = networkDto(networkOf('B26-R'), { cutoff });
    expect(boxes(d)).toEqual({ R: [1, 3, 1], A: [1, 1, 0.333], E: [10.8, 3, 1] });
    expect(lines(d)).toEqual(['A>R', 'E>A']);
    expect(connectors(d)).toEqual(['B26-A']);
    expect([d.hiddenByCutoff, d.hiddenByMaxNodes]).toEqual([2, 0]);
  });

  it('a loop: each box holds its result without the feedback, next to its looped amount', () => {
    const d = networkDto(networkOf('B26-U'));
    expect(boxes(d)).toEqual({ U: [1.11, 2.22, 1], V: [0.556, 1.22, 0.55] });
    expect(lines(d)).toEqual(['U>V', 'V>U']);
    // The tree says the same for V.
    const net = networkOf('B26-U');
    expect(treeDto(net, expandTree(net), 0).root.children[0]!.value).toBeCloseTo(11 / 9, 12);
  });

  // The Max nodes limit has no reference value.
  it('Max nodes: counted apart from the cut-off, and links stay too', () => {
    const net = networkOf('B26-R');
    const two = networkDto(net, { maxNodes: 2 });
    expect(Object.keys(boxes(two)).sort()).toEqual(['A', 'E', 'R']);
    expect(connectors(two)).toEqual(['B26-A']);
    expect([two.hiddenByCutoff, two.hiddenByMaxNodes]).toEqual([0, 2]);
    const one = networkDto(net, { maxNodes: 1, cutoff: 0.5 });
    expect(Object.keys(boxes(one))).toEqual(['R']);
    expect([one.hiddenByCutoff, one.hiddenByMaxNodes]).toEqual([3, 1]);
  });

  it('keeps the path that carries the most when the paths differ', () => {
    const lib = model.libraries[0]!;
    // B26-B now needs 1.5 kWh of E: B carries 1.5 of 3.5, A and C 1 each.
    const uneven = {
      ...model,
      libraries: [
        {
          ...lib,
          processes: lib.processes.map((p) =>
            p.name === 'B26-B'
              ? { ...p, technosphere: p.technosphere.map((t) => ({ ...t, amount: 1.5 })) }
              : p,
          ),
        },
      ],
    };
    const c = cases.find((x) => x.product === 'B26-R')!;
    const setup = { ...setupOf(c, 'EXAMPLE'), method: { method: method!.name } };
    const d = networkDto(buildNetwork(calculate(uneven, setup, method)), { cutoff: 0.5 });
    expect(connectors(d)).toEqual(['B26-B']);
  });

  /** B26 with other inputs: `inputs` maps a process to its [input, amount] lines. */
  const variant = (product: string, inputs: Record<string, [string, number][]>, cutoff: number) => {
    const lib = model.libraries[0]!;
    const line = lib.processes.find((p) => p.name === 'B26-R')!.technosphere[0]!;
    const processes = lib.processes.map((p) => {
      const lines = inputs[p.name.slice(4)];
      if (!lines) return p;
      const technosphere = lines.map(([name, amount]) => ({
        ...line,
        name: `B26-${name}`,
        amount,
        unit: name === 'E' ? 'kWh' : 'kg',
      }));
      return { ...p, technosphere };
    });
    const c = cases.find((x) => x.product === product)!;
    const setup = { ...setupOf(c, 'EXAMPLE'), method: { method: method!.name } };
    const changed = { ...model, libraries: [{ ...lib, processes }] };
    return networkDto(buildNetwork(calculate(changed, setup, method)), { cutoff });
  };

  it('adds up an input given on several lines when it picks the path', () => {
    // A carries 2 of the 4.5 kg (two lines of 1), B 1.5 and C 1.
    const inputs: Record<string, [string, number][]> = {
      A: [
        ['E', 1],
        ['E', 1],
      ],
      B: [['E', 1.5]],
    };
    expect(connectors(variant('B26-R', inputs, 0.6))).toEqual(['B26-A']);
  });

  it('a line that leaves a loop holds the result of what it delivers', () => {
    const products = cases.flatMap((c) => setupOf(c, 'EXAMPLE').products);
    const setup = { ...setupOf(cases[0]!, 'EXAMPLE'), products, method: { method: method!.name } };
    const d = networkDto(buildNetwork(calculate(model, setup, method)));
    const into = d.edges.filter((e) => e.to === d.root).map((e) => e.cumulative);
    expect(into[0]).toBeCloseTo(3, 12);
    expect(into[1]).toBeCloseTo(20 / 9, 12);
    // Inside the loop, V's one line holds what V's box holds.
    const loop = networkDto(networkOf('B26-U'));
    const v = loop.nodes.find((n) => n.product === 'B26-V')!;
    expect(loop.edges.find((e) => e.from === v.activity)!.cumulative).toBeCloseTo(v.cumulative, 12);
  });

  it('several products: the Total box is on top, at 100 %', () => {
    const products = cases.flatMap((c) => setupOf(c, 'EXAMPLE').products);
    const setup = { ...setupOf(cases[0]!, 'EXAMPLE'), products, method: { method: method!.name } };
    const net = buildNetwork(calculate(model, setup, method));
    const d = networkDto(net);
    expect(d.nodes[0]).toMatchObject({ product: 'Total', share: 1, activity: d.root });
    expect(d.nodes[0]!.cumulative).toBeCloseTo(3 + 20 / 9, 12);
    expect(d.edges.filter((e) => e.to === d.root)).toHaveLength(2);
    expect(treeDto(net, expandTree(net), 0).root).toMatchObject({ product: 'Total', share: 1 });
  });
});

/**
 * Fixture B25: P (1 kg) uses 2 kg A and 4 kg B, and each box holds the result of the process with
 * its inputs.
 */
describe('network and tree at each indicator step (B25)', () => {
  const { model, cases, method } = loadFixture('b25');
  const setup = {
    ...setupOf(cases[0]!, model.libraries[0]!.name),
    method: { method: 'B25-M', nwSet: 'B25-NW' },
  };
  const r = calculate(model, setup, method);

  it.each([
    [{ step: 'Damage assessment', category: 'B25-E' }, 'B25-E', 'B25 e', [10.8, 2, 6]],
    [{ step: 'Single score' }, 'Single score', 'Pt', [21.6, 4, 12]],
  ] as const)('%o', (choice, name, unit, [p, a, b]) => {
    const net = buildNetwork(r, 0, [choice]);
    const d = networkDto(net);
    expect(d.indicator).toEqual({ name, unit });
    const box = (product: string) => d.nodes.find((n) => n.product === product)!;
    expect(d.nodes).toHaveLength(3);
    for (const [product, amount, value] of [
      ['B25-P', 1, p],
      ['B25-A', 2, a],
      ['B25-B', 4, b],
    ] as const) {
      expect(box(product).amount, product).toBeCloseTo(amount, 12);
      expect(box(product).cumulative, product).toBeCloseTo(value, 9);
      expect(box(product).share, product).toBeCloseTo(value / p, 9);
    }
    const tree = treeDto(net, expandTree(net), 0).root;
    expect(tree.value).toBeCloseTo(p, 9);
    expect(tree.children.map((c) => c.product)).toEqual(['B25-A', 'B25-B']);
    [a, b].forEach((v, i) => expect(tree.children[i]!.value).toBeCloseTo(v, 9));
  });
});

describe('networkDto connectors', () => {
  it('stops once everything shown is linked', () => {
    const size = { R: 10, A: 3, B: 4, E: 9, F: 8 };
    const names = Object.keys(size) as (keyof typeof size)[];
    const id = (n: keyof typeof size) => names.indexOf(n);
    const v = (x: number) => Float64Array.of(x);
    const edge = (from: keyof typeof size, to: keyof typeof size, x: number) => ({
      from: id(from),
      to: id(to),
      amount: 1,
      cumulative: v(x),
    });
    const network: ProcessNetwork = {
      indicators: [{ step: 'Single score', name: 'S', unit: 'pt', valueFor: () => 0 }],
      nodes: new Map(
        names.map((n) => [
          id(n),
          {
            activity: id(n),
            product: n,
            label: n,
            processName: n,
            library: '',
            unit: 'kg',
            amount: 1,
            direct: v(0),
            cumulative: v(size[n]),
          },
        ]),
      ),
      // A's path is the wider one to E, B's to F; E links F once A links E.
      edges: [
        edge('A', 'R', 3),
        edge('B', 'R', 4),
        edge('E', 'A', 9),
        edge('F', 'E', 2),
        edge('F', 'B', 6),
      ],
      root: 0,
      rootAmount: 1,
      total: v(10),
      onceThrough: () => 1,
    };
    const d = networkDto(network, { cutoff: 0.5 });
    expect(d.nodes.map((n) => n.product)).toEqual(['R', 'E', 'F', 'A']);
    expect(d.hiddenByCutoff).toBe(1);
  });
});

describe('diagnosticsDto', () => {
  it('counts every code and keeps errors and warnings when the list is cut', () => {
    const list: EngineDiagnostic[] = Array.from({ length: MAX_DIAGNOSTICS + 5 }, (_, i) => ({
      severity: 'info',
      code: 'missing-cf',
      message: `${i}`,
    }));
    list.push({ severity: 'warning', code: 'self-use', message: 'w', item: 'X' });
    const d = diagnosticsDto(list);
    expect(d.diagnostics).toHaveLength(MAX_DIAGNOSTICS);
    expect(d.diagnostics[0]).toEqual({
      severity: 'warning',
      code: 'self-use',
      message: 'w',
      item: 'X',
    });
    expect(d.diagnosticCounts).toEqual({ 'missing-cf': MAX_DIAGNOSTICS + 5, 'self-use': 1 });
  });
});
