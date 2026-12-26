import {
  createDiagnosticSink,
  type DiagnosticSink,
  type ElementaryExchange,
  type ElementaryFlow,
  type ImportSummary,
  type Process,
  type ProductOutput,
  type TechnosphereExchange,
  type Uncertainty,
  type WasteOutput,
} from '../../model';
import type { Detection, Importer } from '../importer';
import { throwIfAborted } from '../importer';
import { RepeatedNames } from '../repeated-names';
import { child, children, path, textAt, type XmlElement } from '../xml';
import {
  ECOINVENT_LIST,
  ELECTRICITY_HEAT,
  FlowCollector,
  elementaryContext,
  forEachElement,
  negate,
  negateUncertainty,
  num,
  openDocSource,
  projectName,
  readHead,
  rootInfo,
  sameNamespace,
  stableUuid,
  Suppliers,
} from './shared';

export const ECOSPOLD1_NAMESPACE = 'http://www.EcoInvent.org/EcoSpold01';

/**
 * EcoSpold1 uncertainty. Sources: the exchange documentation at
 * https://pyecospold.readthedocs.io/en/latest/_static/v1-schema/EcoSpold01FlowData.html
 *
 * `uncertaintyType`: 0 undefined, 1 lognormal (the default), 2 normal, 3 triangular, 4 uniform.
 * For lognormal, `standardDeviation95` is the squared geometric SD (97.5 % value = mean × SDg²),
 * which is the model's SD² as is. For normal it is 2 × SD, its convention as well, so it is
 * also kept as is. Triangular and uniform use `minValue` / `maxValue`.
 */
export function uncertaintyOf1(
  ex: XmlElement,
  sink: DiagnosticSink,
  item: string,
): Uncertainty | undefined {
  const a = ex.attrs;
  const sd = num(a.standardDeviation95);
  const type = a.uncertaintyType?.trim() ?? (sd !== undefined ? '1' : '0');
  const bad = (why: string): undefined => {
    sink.report({ severity: 'info', code: 'bad-value', message: why, item });
    return undefined;
  };
  switch (type) {
    case '0':
      return undefined;
    case '1':
      if (sd === undefined || sd < 1) return bad('Lognormal uncertainty without a usable SDg²');
      return { distribution: 'lognormal', sd2: sd };
    case '2':
      if (sd === undefined || sd < 0) return bad('Normal uncertainty without a usable SD');
      return { distribution: 'normal', sd2: sd };
    case '3':
    case '4': {
      const lo = num(a.minValue);
      const hi = num(a.maxValue);
      if (lo === undefined || hi === undefined) return bad('Uncertainty without min and max');
      return {
        distribution: type === '3' ? 'triangle' : 'uniform',
        min: Math.min(lo, hi),
        max: Math.max(lo, hi),
      };
    }
    default:
      return bad(`Unknown uncertaintyType "${type}"`);
  }
}

export interface ConvertedDataset {
  readonly process: Process;
  readonly flows: readonly ElementaryFlow[];
  /**
   * Indexes of the technosphere lines that were inputs with a negative amount. They hold the
   * positive amount and `wasteToTreatment`; whether one is a credit instead depends on its
   * supplier, so the importer decides once every data set is read (`Suppliers`).
   */
  readonly negativeInputs: readonly number[];
}

/** `<name> {<location>}` when a location is given: ecoinvent 2 names repeat across regions. */
export function productName(name: string, location: string | undefined): string {
  const loc = location?.trim();
  return loc ? `${name} {${loc}}` : name;
}

/**
 * Converts one EcoSpold1 `dataset`.
 *
 * - Product name (for linking): `<name> {<location>}`, the location being the exchange's
 *   `location` (inputs, co-products) or the dataset's `geography@location` (reference product).
 *   Process name = reference product name.
 * - `outputGroup` 0 reference product (negative amount: waste treatment), 1 avoided product, 2
 *   allocated by-product, 3 waste to treatment, 4 to nature; `inputGroup` 1 materials/fuels,
 *   2 electricity/heat, 3 services, 4 from nature, 5 from technosphere. A name containing
 *   `electricity` or `heat` also counts as electricity/heat.
 * - Co-product allocation uses the dataset's `allocation` fractions when every co-product has one
 *   and they add to 100 %; otherwise the reference product gets 100 % with a warning.
 * - An input with a negative amount is waste to treatment or an avoided product, depending on its
 *   supplier: `negativeInputs` lists them for the importer to decide.
 * - EcoSpold1 has no flow ids: elementary flows get a deterministic UUID-shaped id from name,
 *   category and sub-category.
 */
export function convertDataset(ds: XmlElement, sink: DiagnosticSink): ConvertedDataset | undefined {
  const rf = path(ds, 'metaInformation/processInformation/referenceFunction');
  const geo = path(ds, 'metaInformation/processInformation/geography');
  const datasetLocation = geo?.attrs.location?.trim() || undefined;
  const flowData = child(ds, 'flowData');
  const exchanges = children(flowData, 'exchange');
  const group = (e: XmlElement, g: 'inputGroup' | 'outputGroup'): string | undefined =>
    textAt(e, g);
  const refEx = exchanges.find((e) => group(e, 'outputGroup') === '0');
  const baseName = refEx?.attrs.name?.trim() || rf?.attrs.name?.trim() || '(unnamed dataset)';
  const refLoc = datasetLocation ?? (refEx?.attrs.location?.trim() || undefined);
  const refName = productName(baseName, refLoc);
  if (!refEx) {
    sink.report({
      severity: 'warning',
      code: 'bad-value',
      message: 'Dataset has no reference product (outputGroup 0); skipped',
      item: refName,
    });
    return undefined;
  }
  const item = refName;
  const amountOf = (e: XmlElement): number => {
    const raw = e.attrs.meanValue;
    const v = num(raw);
    if (v === undefined) {
      if (raw !== undefined && raw.trim() !== '') {
        sink.report({
          severity: 'warning',
          code: 'bad-number',
          message: `Bad meanValue "${raw}"`,
          item,
        });
      }
      return 0;
    }
    return v;
  };
  const unitOf = (e: XmlElement): string => e.attrs.unit?.trim() ?? '';
  const comment = (e: XmlElement): string | undefined =>
    e.attrs.generalComment?.trim() || undefined;
  const category = [rf?.attrs.category, rf?.attrs.subCategory]
    .map((s) => s?.trim() ?? '')
    .filter((s) => s !== '')
    .join('/');

  // Allocation fractions by co-product exchange number.
  const fractions = new Map<string, number>();
  for (const a of children(flowData, 'allocation')) {
    const key = a.attrs.referenceToCoProduct;
    const f = num(a.attrs.fraction);
    if (key !== undefined && f !== undefined && !fractions.has(key)) fractions.set(key, f);
  }

  const refAmount = amountOf(refEx);
  const treatment = refAmount < 0;
  const products: ProductOutput[] = [];
  let wasteOutput: WasteOutput | undefined;
  const coProducts: { ex: XmlElement; product: Omit<ProductOutput, 'allocation'> }[] = [];
  const technosphere: TechnosphereExchange[] = [];
  const negativeInputs: number[] = [];
  const elementary: ElementaryExchange[] = [];
  const flows: ElementaryFlow[] = [];

  for (const e of exchanges) {
    const out = group(e, 'outputGroup');
    const inp = group(e, 'inputGroup');
    const name = e.attrs.name?.trim() || '(unnamed)';
    const unit = unitOf(e);
    const note = comment(e);
    if (e === refEx) continue;
    const loc = e.attrs.location?.trim() || datasetLocation;
    const pName = productName(name, e.attrs.location?.trim() || undefined);
    const unc = uncertaintyOf1(e, sink, item);
    const base = {
      ...(unc && { uncertainty: unc }),
      ...(note && { comment: note }),
    };
    if (out === '4' || inp === '4') {
      const ctx = elementaryContext(e.attrs.category ?? '', e.attrs.subCategory ?? '', sink, item);
      const uuid = stableUuid(`es1|${name}|${ctx.context}`);
      const cas = e.attrs.CASNumber?.trim() || undefined;
      const formula = e.attrs.formula?.trim() || undefined;
      flows.push({
        uuid,
        name,
        ...(ctx.compartment && { compartment: ctx.compartment }),
        subCompartment: ctx.subCompartment,
        context: ctx.context,
        unit,
        ...(cas && { cas }),
        ...(formula && { formula }),
        synonyms: [],
        list: ECOINVENT_LIST,
      });
      elementary.push({
        section: ctx.section,
        substance: name,
        subCompartment: ctx.subCompartment,
        amount: amountOf(e),
        unit,
        ...base,
        flow: { uuid, context: ctx.context },
      });
      continue;
    }
    if (out !== undefined) {
      if (out === '2') {
        coProducts.push({
          ex: e,
          product: {
            name: productName(name, e.attrs.location?.trim() || loc),
            amount: amountOf(e),
            unit,
            wasteType: 'not defined',
            category,
            ...(note && { comment: note }),
          },
        });
      } else if (out === '1') {
        technosphere.push({
          section: 'avoidedProducts',
          name: pName,
          amount: amountOf(e),
          unit,
          ...base,
        });
      } else if (out === '3') {
        const neg = amountOf(e) < 0;
        const u = neg ? negateUncertainty(unc) : unc;
        technosphere.push({
          section: 'wasteToTreatment',
          name: pName,
          amount: neg ? negate(amountOf(e)) : amountOf(e),
          unit,
          ...(u && { uncertainty: u }),
          ...(note && { comment: note }),
        });
      } else {
        sink.report({
          severity: 'warning',
          code: 'bad-value',
          message: `Output "${name}" has unknown outputGroup "${out}"; skipped`,
          item,
        });
      }
      continue;
    }
    if (inp === undefined || !['1', '2', '3', '5'].includes(inp)) {
      sink.report({
        severity: 'warning',
        code: 'bad-value',
        message: `Exchange "${name}" has no usable inputGroup/outputGroup; skipped`,
        item,
      });
      continue;
    }
    const neg = amountOf(e) < 0;
    const u = neg ? negateUncertainty(unc) : unc;
    if (neg) negativeInputs.push(technosphere.length);
    technosphere.push({
      section: neg
        ? 'wasteToTreatment'
        : inp === '2' || ELECTRICITY_HEAT.test(name)
          ? 'electricityHeat'
          : 'materialsFuels',
      name: pName,
      amount: neg ? negate(amountOf(e)) : amountOf(e),
      unit,
      ...(u && { uncertainty: u }),
      ...(note && { comment: note }),
    });
  }

  // Products with allocation.
  const refProduct = {
    name: refName,
    amount: Math.abs(refAmount),
    unit: unitOf(refEx) || rf?.attrs.unit?.trim() || '',
    wasteType: 'not defined',
    category,
    ...(comment(refEx) && { comment: comment(refEx)! }),
  };
  const refKey = refEx.attrs.number;
  const keys = [refKey, ...coProducts.map((c) => c.ex.attrs.number)];
  const allocated = keys.map((k) => (k === undefined ? undefined : fractions.get(k)));
  const useFractions =
    coProducts.length > 0 &&
    allocated.every((f) => f !== undefined) &&
    Math.abs(allocated.reduce<number>((s, f) => s + (f ?? 0), 0) - 100) < 0.5;
  if (treatment) {
    wasteOutput = {
      kind: 'treatment',
      name: refProduct.name,
      amount: refProduct.amount,
      unit: refProduct.unit,
      wasteType: 'not defined',
      category,
    };
  } else {
    products.push({ ...refProduct, allocation: useFractions ? allocated[0]! : 100 });
  }
  coProducts.forEach((c, i) =>
    products.push({ ...c.product, allocation: useFractions ? allocated[i + 1]! : 0 }),
  );
  if (coProducts.length > 0 && !useFractions) {
    sink.report({
      severity: 'warning',
      code: 'unsupported-feature',
      message: `${coProducts.length} allocated by-product(s) without usable allocation fractions; the reference product gets 100 %`,
      item,
    });
  }

  const metadata: Record<string, string> = {};
  const set = (k: string, v: string | undefined): void => {
    if (v !== undefined && v.trim() !== '') metadata[k] = v.trim();
  };
  set('Geography', datasetLocation);
  set('Category', category);
  const tp = path(ds, 'metaInformation/processInformation/timePeriod');
  const start = textAt(tp, 'startDate') ?? textAt(tp, 'startYear') ?? tp?.attrs.startDate;
  const end = textAt(tp, 'endDate') ?? textAt(tp, 'endYear') ?? tp?.attrs.endDate;
  if (start || end) set('Time period', `${start ?? ''} to ${end ?? ''}`);
  set('Technology', path(ds, 'metaInformation/processInformation/technology')?.attrs.text);
  set('Comment', rf?.attrs.generalComment);
  set('Dataset number', ds.attrs.number);

  const process: Process = {
    kind: 'unit',
    categoryType: treatment ? 'Waste treatment' : 'Material',
    name: refName,
    infrastructure: rf?.attrs.infrastructureProcess?.trim().toLowerCase() === 'true',
    metadata,
    externalDocuments: [],
    literatureReferences: [],
    products,
    ...(wasteOutput && { wasteOutput }),
    technosphere,
    elementary,
    wasteFractions: [],
    parameters: [],
  };
  return { process, flows, negativeInputs };
}

async function detectEcoSpold1(file: string): Promise<Detection | undefined> {
  const head = await readHead(file);
  if (head === undefined) return undefined;
  const hit = {
    format: 'ecospold1',
    confidence: 'certain',
    details: { namespace: ECOSPOLD1_NAMESPACE },
  } as const;
  if (head.startsWith('PK')) {
    let src;
    try {
      src = await openDocSource(file);
      for (const name of src.names.filter((n) => n.toLowerCase().endsWith('.xml')).slice(0, 5)) {
        const r = rootInfo((await src.text(name)).slice(0, 64 * 1024));
        if (r?.name === 'ecoSpold' && sameNamespace(r.namespace, ECOSPOLD1_NAMESPACE)) return hit;
      }
    } catch {
      return undefined;
    } finally {
      await src?.close();
    }
    return undefined;
  }
  const root = rootInfo(head);
  return root?.name === 'ecoSpold' && sameNamespace(root.namespace, ECOSPOLD1_NAMESPACE)
    ? hit
    : undefined;
}

/**
 * What needs every data set of the import: EcoSpold1 processes are stored by name, so later ones
 * of the same name get their data set number after it, and an input with a negative amount becomes
 * waste to treatment or an avoided product by what supplies it.
 */
function finish(converted: readonly ConvertedDataset[], sink: DiagnosticSink): Process[] {
  const names = new RepeatedNames(new Set(converted.map((c) => c.process.name)));
  const byProducts = new RepeatedNames(
    new Set(converted.flatMap((c) => c.process.products.map((p) => p.name))),
  );
  const suppliers = new Suppliers();
  const named = converted.map(({ process, negativeInputs }) => {
    const number = process.metadata['Dataset number'];
    const name = names.take(process.name, number);
    if (name !== process.name) {
      sink.report({
        severity: 'warning',
        code: 'duplicate-name',
        message: `More than one data set in this file is named "${process.name}"; this one is stored as "${name}". Inputs of that name, or of a by-product both supply, use the first`,
        item: name,
      });
    }
    // The reference product (or treated waste) carries the process's name. A repeated data set's
    // by-products repeat too, and two suppliers of one name can't be linked.
    const { wasteOutput } = process;
    const [first, others] = wasteOutput
      ? [undefined, process.products]
      : [process.products[0], process.products.slice(1)];
    const rest = others.map((p) => {
      const own = byProducts.take(p.name, number);
      return name === process.name ? p : { ...p, name: own };
    });
    const renamed: Process =
      name === process.name
        ? process
        : {
            ...process,
            name,
            products: [...(first ? [{ ...first, name }] : []), ...rest],
            ...(wasteOutput && { wasteOutput: { ...wasteOutput, name } }),
          };
    if (renamed.wasteOutput) suppliers.add('treatment', renamed.wasteOutput.name);
    for (const p of renamed.products) suppliers.add('ordinary', p.name);
    return { process: renamed, negativeInputs };
  });
  return named.map(({ process, negativeInputs }) => {
    if (negativeInputs.length === 0) return process;
    const technosphere = [...process.technosphere];
    for (const i of negativeInputs) {
      const line = technosphere[i]!;
      technosphere[i] = {
        ...line,
        section: suppliers.negativeInputSection(line.name, undefined, sink, process.name),
      };
    }
    return { ...process, technosphere };
  });
}

async function importEcoSpold1(
  file: string,
  ctx: Parameters<Importer['import']>[1],
): Promise<ImportSummary> {
  const sink = createDiagnosticSink(ctx.maxDiagnosticsPerCode);
  const src = await openDocSource(file);
  try {
    const names = src.names.filter((n) => n.toLowerCase().endsWith('.xml'));
    const isV1 = (xml: string): boolean => {
      const r = rootInfo(xml.slice(0, 64 * 1024));
      return r?.name === 'ecoSpold' && sameNamespace(r.namespace, ECOSPOLD1_NAMESPACE);
    };
    // Flows must precede processes, so the data sets are converted once and held (the converted
    // processes are small next to the XML).
    const converted: ConvertedDataset[] = [];
    const flows = new FlowCollector();
    let done = 0;
    for (const name of names) {
      throwIfAborted(ctx.signal);
      try {
        const xml = await src.text(name);
        if (!isV1(xml)) continue;
        forEachElement(xml, 'dataset', (el) => {
          const c = convertDataset(el, sink);
          if (!c) return;
          converted.push(c);
          for (const f of c.flows) flows.add(f);
        });
      } catch (e) {
        sink.report({
          severity: 'warning',
          code: 'missing-entry',
          message: `Cannot read "${name}": ${(e as Error).message}`,
          item: name,
        });
      }
      ctx.onProgress?.(++done, names.length);
    }
    const processes = finish(converted, sink);
    for (const flow of flows.flows.values()) await ctx.onRecord({ type: 'flow', flow });
    for (const process of processes) {
      throwIfAborted(ctx.signal);
      await ctx.onRecord({ type: 'process', process });
    }
    return {
      format: 'ecospold1',
      frontEnd: src.kind,
      kind: 'processes',
      project: projectName(file),
      details: { namespace: ECOSPOLD1_NAMESPACE, datasets: String(processes.length) },
      counts: { flow: flows.flows.size, process: processes.length },
      truncated: false,
      lastRow: 0,
      diagnosticCounts: sink.counts,
      diagnostics: sink.kept,
    };
  } finally {
    await src.close();
  }
}

/** EcoSpold1 XML files (several data sets per file are fine) and zips of them. */
export const ecospold1Importer: Importer = {
  format: 'ecospold1',
  label: 'EcoSpold1 (.xml)',
  extensions: ['.xml', '.zip'],
  detect: detectEcoSpold1,
  import: importEcoSpold1,
};
