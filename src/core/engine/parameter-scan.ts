import {
  parameterKey,
  parameterRefKey,
  type Amount,
  type CalculationSetup,
  type Parameter,
  type ParameterRef,
  type Process,
  type ProductStage,
} from '../model';
import { parseCached, referencedNames } from './expressions/evaluate';
import { ProductIndex, productKey, type Linkable } from './link';
import type { LcaModel, LibraryData } from './model';

/** An input parameter a calculation uses, with its stored value. */
export interface UsedParameter {
  readonly ref: ParameterRef;
  readonly value: number;
}

/** What the scan needs of a process or product stage. */
interface Item {
  readonly library: number;
  readonly level: 'process' | 'stage';
  /** The name its parameters are found by: its first product, or its waste output. */
  readonly owner: string;
  /** Tells processes with the same product name apart; only when it has an identifier. */
  readonly process?: ParameterRef['process'];
  readonly parameters: readonly Parameter[];
  readonly infrastructure: boolean;
  readonly amounts: () => Amount[];
  readonly links: () => { readonly name: string; readonly provider?: string }[];
}

type Parameters = ReadonlyMap<string, Parameter>;
const byName = (list: readonly Parameter[]): Parameters => {
  const out = new Map<string, Parameter>();
  for (const p of list) if (!out.has(parameterKey(p.name))) out.set(parameterKey(p.name), p);
  return out;
};

/**
 * The input parameters the setup's products use, directly or through calculated ones: those of the
 * processes and stages in the first product's tree first, then the project's, then the database's.
 * It follows names, not amounts, so an input that is 0 now, or a model that can't be calculated
 * yet, hides nothing: a set may be what turns such an input on.
 */
export function usedParameters(
  model: LcaModel,
  setup: Pick<CalculationSetup, 'products' | 'excludeInfrastructure'>,
): UsedParameter[] {
  const items: Item[] = [];
  const linkables: Linkable[] = [];
  /** How many processes of a library supply each product. */
  const suppliers = model.libraries.map(() => new Map<string, number>());
  const add = (item: Item, product: string, processId?: string) => {
    items.push(item);
    linkables.push({
      product,
      library: model.libraries[item.library]!.name,
      ...(processId !== undefined && { processId }),
    });
  };
  model.libraries.forEach((lib, library) => {
    for (const p of lib.processes) {
      const names = [
        ...p.products.map((x) => x.name),
        ...(p.wasteOutput ? [p.wasteOutput.name] : []),
      ];
      const item = processItem(p, library, names[0] ?? '');
      for (const name of names) add(item, name, p.identifier);
      const count = suppliers[library]!;
      for (const key of new Set(names.map(productKey))) count.set(key, (count.get(key) ?? 0) + 1);
    }
    for (const s of lib.stages) {
      const name = s.products[0]?.name;
      if (name !== undefined) add(stageItem(s, library, name), name);
    }
  });
  const index = new ProductIndex(
    linkables,
    model.libraries.map((l) => l.name),
  );

  const databaseList = [
    ...(model.databaseParameters ?? []),
    ...model.libraries.flatMap((l) => l.parameters.filter((p) => p.scope === 'database')),
  ];
  const database = byName(databaseList);
  const projects = model.libraries.map((l: LibraryData) =>
    byName(l.parameters.filter((p) => p.scope === 'project')),
  );
  const found = {
    items: [] as UsedParameter[],
    project: [] as UsedParameter[],
    database: [] as UsedParameter[],
  };
  const seen = new Set<string>();
  const shared = (item: Item) =>
    item.process !== undefined && suppliers[item.library]!.get(productKey(item.owner))! > 1;
  /** Follows a name from the innermost scope out, and a calculated parameter into its formula. */
  const use = (name: string, item: Item, from: 'item' | 'project' | 'database'): void => {
    const key = parameterKey(name);
    const library = model.libraries[item.library]!.name;
    const own = from === 'item' ? ownOf(item).get(key) : undefined;
    const project = own || from === 'database' ? undefined : projects[item.library]!.get(key);
    const p = own ?? project ?? database.get(key);
    if (!p) return;
    const ref: ParameterRef = own
      ? {
          level: item.level,
          library,
          owner: item.owner,
          ...(shared(item) && { process: item.process! }),
          name: p.name,
        }
      : project
        ? { level: 'project', library, name: p.name }
        : { level: 'database', name: p.name };
    const id = parameterRefKey(ref);
    if (seen.has(id)) return;
    seen.add(id);
    if (p.kind === 'input') {
      found[own ? 'items' : project ? 'project' : 'database'].push({ ref, value: p.value });
    } else {
      for (const n of namesIn(p.expression)) {
        use(n, item, own ? 'item' : project ? 'project' : 'database');
      }
    }
  };
  const ownMaps = new Map<Item, Parameters>();
  const ownOf = (item: Item): Parameters => {
    let map = ownMaps.get(item);
    if (!map) ownMaps.set(item, (map = byName(item.parameters)));
    return map;
  };

  // Breadth first, so the product's own parameters and those near it come first.
  const queue: Item[] = [];
  const reached = new Set<Item>();
  const reach = (name: string, library?: string, provider?: string, linked = true) => {
    const r = index.resolve(name, library, provider);
    if (!r.ok) return;
    const item = items[r.activity]!;
    if (reached.has(item) || (linked && setup.excludeInfrastructure && item.infrastructure)) return;
    reached.add(item);
    queue.push(item);
  };
  for (const p of setup.products) reach(p.product, p.project || undefined, undefined, false);
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i]!;
    for (const a of item.amounts()) {
      if (typeof a === 'string') for (const n of namesIn(a)) use(n, item, 'item');
    }
    const library = model.libraries[item.library]!.name;
    for (const l of item.links()) reach(l.name, library, l.provider);
  }
  return [...found.items, ...found.project, ...found.database];
}

/** The parameter names in an expression; none when it can't be read. */
function namesIn(expression: string): string[] {
  try {
    return referencedNames(parseCached(expression));
  } catch {
    return [];
  }
}

function processItem(p: Process, library: number, owner: string): Item {
  return {
    library,
    level: 'process',
    owner,
    ...(p.identifier !== undefined && { process: { identifier: p.identifier, name: p.name } }),
    parameters: p.parameters,
    infrastructure: p.infrastructure,
    amounts: () => [
      ...p.products.flatMap((x) => [x.amount, x.allocation]),
      ...(p.wasteOutput ? [p.wasteOutput.amount] : []),
      ...p.technosphere.map((x) => x.amount),
      ...p.elementary.map((x) => x.amount),
      ...p.wasteFractions.map((x) => x.percentage),
    ],
    links: () => [
      ...p.technosphere.map((x) => ({
        name: x.name,
        ...(x.provider !== undefined && { provider: x.provider }),
      })),
      ...p.wasteFractions.map((x) => ({ name: x.destination })),
    ],
  };
}

function stageItem(s: ProductStage, library: number, owner: string): Item {
  return {
    library,
    level: 'stage',
    owner,
    parameters: s.parameters,
    infrastructure: false,
    amounts: () => [
      ...s.products.slice(0, 1).map((x) => x.amount),
      // A life cycle's end of life takes the whole assembly, whatever its amount says (B10).
      ...s.lines.flatMap((l) =>
        s.stageType === 'life cycle' && l.section === 'wasteOrDisposalScenario' ? [] : [l.amount],
      ),
    ],
    links: () => s.lines.map((l) => ({ name: l.name })),
  };
}
