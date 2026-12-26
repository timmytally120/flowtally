import type { LcaModel } from '../engine/model';
import type { MappingOutcome, MappingSession } from './apply';
import { descriptorKey, type FlowDescriptor } from './descriptors';

/**
 * How much of a library's elementary flows a method characterises (brief task 6): every distinct
 * flow and every exchange is classed by `MappingOutcome`. "Covered" counts flows characterised
 * directly, by UUID or through accepted rules; "covered with proposed" also counts proposed rules.
 */
export interface CoverageCount {
  readonly flows: number;
  readonly exchanges: number;
}

export interface UncoveredFlow {
  readonly list: string;
  readonly name: string;
  readonly uuid?: string;
  readonly context: string;
  readonly unit: string;
  readonly cas?: string;
  /** The flow as the mapping sees it (the assistant checks proposals against it). */
  readonly descriptor: FlowDescriptor;
  readonly outcome: Extract<MappingOutcome, 'no-cf' | 'unmapped'>;
  /** Exchanges using the flow. */
  readonly occurrences: number;
}

/**
 * The stable key of an uncovered flow for the assistant: descriptor identity plus unit, the same
 * scheme as the review's targets. Main uses it to find the flow again from a model's source_key.
 */
export function coverageKey(
  flow: Pick<FlowDescriptor, 'list' | 'uuid' | 'name' | 'context' | 'unit'>,
): string {
  return `${descriptorKey(flow as FlowDescriptor)}\t${flow.unit}`;
}

export interface CoverageReport {
  readonly method: string;
  readonly libraries: readonly string[];
  readonly methodLists: readonly { list: string; cfs: number }[];
  /** Flow lists of the library's exchanges, most flows first. */
  readonly sourceLists: readonly { list: string; flows: number }[];
  readonly total: CoverageCount;
  readonly byOutcome: Readonly<Record<MappingOutcome, CoverageCount>>;
  /** Shares (0-1) of flows and exchanges covered without and with proposed rules. */
  readonly covered: { readonly flows: number; readonly exchanges: number };
  readonly coveredWithProposed: { readonly flows: number; readonly exchanges: number };
  /** Flows the method can't characterise, most used first (input for the AI assistant). */
  readonly uncovered: readonly UncoveredFlow[];
}

const OUTCOMES: readonly MappingOutcome[] = [
  'direct',
  'uuid',
  'accepted',
  'proposed',
  'no-cf',
  'unmapped',
];

/** Coverage of the named libraries of `model` (all libraries when `libraries` is omitted). */
export function coverageReport(
  model: LcaModel,
  session: MappingSession,
  libraries?: readonly string[],
): CoverageReport {
  const wanted = libraries ?? model.libraries.map((l) => l.name);
  const byOutcome = new Map<MappingOutcome, { flows: number; exchanges: number }>(
    OUTCOMES.map((o) => [o, { flows: 0, exchanges: 0 }]),
  );
  const seen = new Map<string, { outcome: MappingOutcome; uncovered?: UncoveredFlow }>();
  const sourceLists = new Map<string, number>();
  let exchanges = 0;
  for (const lib of model.libraries) {
    if (!wanted.includes(lib.name)) continue;
    for (const p of lib.processes) {
      for (const ex of p.elementary) {
        const r = session.resolve(ex);
        const s = r.source;
        const key = [s.list, s.uuid ?? '', s.name.toLowerCase(), s.context.toLowerCase()].join(
          '\t',
        );
        exchanges++;
        byOutcome.get(r.outcome)!.exchanges++;
        let entry = seen.get(key);
        if (!entry) {
          entry = { outcome: r.outcome };
          byOutcome.get(r.outcome)!.flows++;
          sourceLists.set(s.list, (sourceLists.get(s.list) ?? 0) + 1);
          if (r.outcome === 'no-cf' || r.outcome === 'unmapped') {
            entry.uncovered = {
              list: s.list,
              name: s.name,
              ...(s.uuid !== undefined && { uuid: s.uuid }),
              context: s.context,
              unit: s.unit,
              ...(s.cas !== undefined && { cas: s.cas }),
              descriptor: s,
              outcome: r.outcome,
              occurrences: 0,
            };
          }
          seen.set(key, entry);
        }
        if (entry.uncovered) {
          entry.uncovered = { ...entry.uncovered, occurrences: entry.uncovered.occurrences + 1 };
        }
      }
    }
  }
  const flows = seen.size;
  const get = (o: MappingOutcome) => byOutcome.get(o)!;
  const share = (n: number, d: number) => (d === 0 ? 0 : n / d);
  const sum = (os: readonly MappingOutcome[], k: 'flows' | 'exchanges') =>
    os.reduce((a, o) => a + get(o)[k], 0);
  const base: MappingOutcome[] = ['direct', 'uuid', 'accepted'];
  const withProposed: MappingOutcome[] = [...base, 'proposed'];
  return {
    method: session.method.name,
    libraries: wanted,
    methodLists: session.methodLists,
    sourceLists: [...sourceLists.entries()]
      .map(([list, n]) => ({ list, flows: n }))
      .sort((a, b) => b.flows - a.flows),
    total: { flows, exchanges },
    byOutcome: Object.fromEntries(OUTCOMES.map((o) => [o, { ...get(o) }])) as Record<
      MappingOutcome,
      CoverageCount
    >,
    covered: {
      flows: share(sum(base, 'flows'), flows),
      exchanges: share(sum(base, 'exchanges'), exchanges),
    },
    coveredWithProposed: {
      flows: share(sum(withProposed, 'flows'), flows),
      exchanges: share(sum(withProposed, 'exchanges'), exchanges),
    },
    uncovered: [...seen.values()]
      .flatMap((e) => (e.uncovered ? [e.uncovered] : []))
      .sort((a, b) => b.occurrences - a.occurrences || a.name.localeCompare(b.name)),
  };
}
