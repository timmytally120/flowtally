import {
  COMPARTMENT_SECTION,
  type ElementaryExchange,
  type ElementarySection,
  type Parameter,
  type Process,
  type ProductOutput,
  type TechnosphereExchange,
  type Uncertainty,
  type WasteOutput,
} from '../../model';
import type { ContextClass } from '../../mapping/contexts';
import { categoryPathOf, enumKey, flag, num, obj, objs, refId, str, type Json } from './json';
import type { FlowInfo, ReferenceIndex, Report } from './reference';
import { mapParameter, mapUncertainty, scaledAmount } from './values';

/** What process mapping needs besides the process itself. */
export interface ProcessEnv {
  readonly ref: ReferenceIndex;
  readonly report: Report;
  readonly classify: (context: string) => ContextClass;
  /** Called for every `defaultProvider` id, with the consuming process's name. */
  readonly onProvider: (id: string, consumer: string) => void;
}

/**
 * Product flows under an electricity or heat category go to `electricityHeat`, the rest to
 * `materialsFuels`. openLCA has no such split, so this is a heuristic on the flow's category path
 * (e.g. `22: Utilities/2211: Electric Power Generation`, `Heat and steam`).
 */
const ELECTRICITY_HEAT = /electric|\bheat\b/i;

/** One exchange of a process after its flow, unit and direction are resolved. */
interface Exchange {
  readonly json: Json;
  readonly flow: FlowInfo;
  readonly isInput: boolean;
  readonly avoided: boolean;
  readonly qref: boolean;
  readonly unit: string;
  /** Multiplier from the olca amount to the amount in `unit` (1, or the property conversion). */
  readonly scale: number;
}

function readExchange(j: Json, env: ProcessEnv, item: string): Exchange | undefined {
  const flow = env.ref.flowOf(obj(j, 'flow'));
  if (!flow) {
    env.report('warning', 'unresolved-ref', 'Exchange without a flow reference; skipped', item);
    return undefined;
  }
  const unitName = str(obj(j, 'unit'), 'name');
  const propId = refId(obj(j, 'flowProperty'));
  const { unit, scale, converted } = env.ref.scaleFor(flow, propId, unitName);
  if (!converted) {
    env.report(
      'warning',
      'unresolved-ref',
      `Can't convert "${flow.name}" from ${unit} to its reference unit; amount kept as given`,
      item,
    );
  }
  return {
    json: j,
    flow,
    isInput: flag(j, 'isInput', 'input'),
    avoided: flag(j, 'isAvoidedProduct', 'avoidedProduct'),
    qref: flag(j, 'isQuantitativeReference', 'quantitativeReference'),
    unit,
    scale,
  };
}

/** Amount and uncertainty of an exchange, scaled by `k` times the unit conversion. */
function amountOf(
  x: Exchange,
  sign: number,
  env: ProcessEnv,
  item: string,
): { amount: number | string; uncertainty?: Uncertainty } {
  const base = num(x.json, 'amount') ?? 0;
  const k = x.scale * sign;
  const amount = scaledAmount(base, str(x.json, 'amountFormula'), k, env.report, item);
  const uncertainty = mapUncertainty(obj(x.json, 'uncertainty'), base, k, env.report, item);
  return { amount, ...(uncertainty && { uncertainty }) };
}

function commentOf(x: Exchange): { comment?: string } {
  const c = str(x.json, 'description');
  return c === undefined ? {} : { comment: c };
}

function providerOf(x: Exchange, env: ProcessEnv, consumer: string): { provider?: string } {
  const id = refId(obj(x.json, 'defaultProvider'));
  if (id === undefined) return {};
  env.onProvider(id, consumer);
  return { provider: id };
}

function elementary(x: Exchange, env: ProcessEnv, item: string): ElementaryExchange {
  const c = env.classify(x.flow.category);
  if (c.compartment === undefined) {
    env.report(
      'warning',
      'unknown-context',
      `Flow "${x.flow.name}": context "${x.flow.category}" is not recognised; kept as a non-material emission`,
      item,
    );
  }
  const compartment = c.compartment ?? 'non-material';
  // Resources are inputs and emissions outputs; the opposite direction is negative.
  const sign = x.isInput === (compartment === 'raw') ? 1 : -1;
  const { amount, uncertainty } = amountOf(x, sign, env, item);
  const section: ElementarySection = COMPARTMENT_SECTION[compartment];
  return {
    section,
    substance: x.flow.name,
    subCompartment: c.subCompartment,
    amount,
    unit: x.unit,
    ...(uncertainty && { uncertainty }),
    ...commentOf(x),
    flow: { uuid: x.flow.id, context: x.flow.category },
  };
}

function technosphere(x: Exchange, env: ProcessEnv, item: string): TechnosphereExchange {
  const { amount, uncertainty } = amountOf(x, 1, env, item);
  const section = x.avoided
    ? 'avoidedProducts'
    : !x.isInput
      ? 'wasteToTreatment'
      : ELECTRICITY_HEAT.test(x.flow.category)
        ? 'electricityHeat'
        : 'materialsFuels';
  return {
    section,
    name: x.flow.name,
    amount,
    unit: x.unit,
    ...(uncertainty && { uncertainty }),
    ...commentOf(x),
    ...providerOf(x, env, item),
  };
}

/** Allocation percentages of the process's products, in order, from the default allocation method. */
function allocations(
  p: Json,
  products: readonly Exchange[],
  env: ProcessEnv,
  item: string,
): number[] {
  const n = products.length;
  const fallback = (reason: string): number[] => {
    env.report(
      'warning',
      'unsupported-feature',
      `${reason}; reference product 100 %, others 0 %`,
      item,
    );
    return products.map((_, i) => (i === 0 ? 100 : 0));
  };
  if (n <= 1) return [100];
  const method = enumKey(p['defaultAllocationMethod']);
  if (method === 'PHYSICAL' || method === 'ECONOMIC') {
    const factors = new Map<string, number>();
    for (const f of objs(p, 'allocationFactors')) {
      if (enumKey(f['allocationType']) !== method) continue;
      const id = refId(obj(f, 'product'));
      const v = num(f, 'value');
      if (id !== undefined && v !== undefined) factors.set(id, v);
    }
    const values = products.map((x) => factors.get(x.flow.id));
    if (values.some((v) => v === undefined))
      return fallback(`${method.toLowerCase()} allocation factors are incomplete`);
    const pct = values.map((v) => (v ?? 0) * 100);
    if (!(pct.reduce((a, b) => a + b, 0) > 0)) return fallback('Allocation factors are all zero');
    return pct;
  }
  if (method === 'CAUSAL') return fallback('Causal allocation is not supported');
  return fallback('The process has several products and no physical or economic allocation');
}

function parametersOf(p: Json, env: ProcessEnv, item: string): Parameter[] {
  const out: Parameter[] = [];
  for (const q of objs(p, 'parameters')) {
    const m = mapParameter(q, 'process', env.report, item);
    if (m) out.push(m);
  }
  return out;
}

function dateRange(d: Json | undefined): string | undefined {
  const from = str(d, 'validFrom');
  const until = str(d, 'validUntil');
  if (from === undefined && until === undefined) return undefined;
  return `${from ?? ''} - ${until ?? ''}`;
}

/** Documentation fields as metadata labels; blank values are left out. */
function metadataOf(p: Json, env: ProcessEnv, categories: string): Record<string, string> {
  const d = obj(p, 'processDocumentation');
  const loc = env.ref.locations.get(refId(obj(p, 'location')) ?? '');
  const locName = str(obj(p, 'location'), 'name');
  const geography = loc
    ? loc.code !== undefined && loc.code !== loc.name
      ? `${loc.name} (${loc.code})`
      : loc.name
    : (locName ?? str(d, 'geographyDescription'));
  const time = [dateRange(d), str(d, 'timeDescription')].filter((s) => s !== undefined).join('; ');
  const entries: [string, string | undefined][] = [
    ['Category', categories],
    ['Comment', str(p, 'description')],
    ['Version', str(p, 'version')],
    ['Geography', geography],
    ['Time period', time],
    ['Technology', str(d, 'technologyDescription')],
    ['Representativeness', str(d, 'samplingDescription')],
    ['Collection method', str(d, 'dataCollectionDescription')],
    ['Data treatment', str(d, 'dataTreatmentDescription')],
    ['Date', str(d, 'creationDate')],
    ['Generator', str(obj(d, 'dataGenerator'), 'name')],
    ['Record', str(obj(d, 'dataDocumentor'), 'name')],
  ];
  const out: Record<string, string> = {};
  for (const [k, v] of entries) if (v !== undefined && v.trim() !== '') out[k] = v;
  return out;
}

/** Maps one olca `Process` to the model (see the importer's header for the rules). */
export function mapProcess(p: Json, env: ProcessEnv): Process {
  const name = str(p, 'name') ?? refId(p) ?? '(unnamed process)';
  const item = `Process "${name}"`;
  const exchanges: Exchange[] = [];
  for (const j of objs(p, 'exchanges')) {
    const x = readExchange(j, env, item);
    if (x) exchanges.push(x);
  }
  const ref = exchanges.find((x) => x.qref);
  // A waste input as the reference makes a waste-treatment process; a product output, a product
  // one.
  const treatment = ref !== undefined && ref.isInput;

  const productXs: Exchange[] = [];
  const technosphereOut: TechnosphereExchange[] = [];
  const elementaryOut: ElementaryExchange[] = [];
  let wasteOutput: WasteOutput | undefined;

  for (const x of exchanges) {
    if (x.flow.kind === 'elementary') {
      elementaryOut.push(elementary(x, env, item));
    } else if (x === ref && treatment) {
      const { amount } = amountOf(x, 1, env, item);
      wasteOutput = {
        kind: 'treatment',
        name: x.flow.name,
        amount,
        unit: x.unit,
        wasteType: 'not defined',
        category: '',
      };
    } else if (x.avoided) {
      technosphereOut.push(technosphere(x, env, item));
    } else if (!x.isInput && x.flow.kind === 'waste') {
      technosphereOut.push(technosphere(x, env, item));
    } else if (!x.isInput) {
      // A product output. In a waste-treatment process it is a by-product, treated as credited.
      if (treatment) {
        env.report(
          'info',
          'unsupported-feature',
          `By-product "${x.flow.name}" of a waste-treatment process is imported as an avoided product`,
          item,
        );
        technosphereOut.push({ ...technosphere({ ...x, avoided: true }, env, item) });
      } else if (x === ref) productXs.unshift(x);
      else productXs.push(x);
    } else if (x.flow.kind === 'waste') {
      env.report(
        'warning',
        'unsupported-feature',
        `Waste input "${x.flow.name}" is not the reference; skipped`,
        item,
      );
    } else {
      technosphereOut.push(technosphere(x, env, item));
    }
  }

  if (ref === undefined) {
    env.report(
      'warning',
      'unresolved-ref',
      'No quantitative reference; the first product output is used',
      item,
    );
  }
  const alloc = treatment ? [] : allocations(p, productXs, env, item);
  const products: ProductOutput[] = productXs.map((x, i) => ({
    name: x.flow.name,
    amount: amountOf(x, 1, env, item).amount,
    unit: x.unit,
    allocation: alloc[i] ?? 0,
    wasteType: 'not defined',
    category: x.flow.category,
    ...commentOf(x),
  }));

  const category = categoryPathOf(p);
  const docs = obj(p, 'processDocumentation');
  const sources = objs(docs, 'sources')
    .map((s) => str(s, 'name'))
    .filter((s): s is string => s !== undefined);
  return {
    kind: enumKey(p['processType']) === 'LCIRESULT' ? 'system' : 'unit',
    categoryType: treatment ? 'Waste treatment' : 'Material',
    identifier: refId(p) ?? name,
    name,
    infrastructure: flag(p, 'isInfrastructureProcess', 'infrastructureProcess'),
    metadata: metadataOf(p, env, category),
    externalDocuments: [],
    literatureReferences: sources.map((s) => ({ name: s })),
    products,
    ...(wasteOutput && { wasteOutput }),
    technosphere: technosphereOut,
    elementary: elementaryOut,
    wasteFractions: [],
    parameters: parametersOf(p, env, item),
  };
}
