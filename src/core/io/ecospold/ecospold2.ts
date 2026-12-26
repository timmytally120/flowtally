import {
  createDiagnosticSink,
  type Amount,
  type DiagnosticSink,
  type ElementaryExchange,
  type ElementaryFlow,
  type ImportSummary,
  type Parameter,
  type Process,
  type ProductOutput,
  type TechnosphereExchange,
  type Uncertainty,
  type WasteOutput,
} from '../../model';
import type { Detection, Importer } from '../importer';
import { throwIfAborted } from '../importer';
import { child, children, parseXml, path, textAt, type XmlElement } from '../xml';
import {
  ECOINVENT_LIST,
  ELECTRICITY_HEAT,
  FlowCollector,
  elementaryContext,
  expressionNames,
  firstText,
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
  type DocSource,
} from './shared';

export const ECOSPOLD2_NAMESPACE = 'http://www.EcoInvent.org/EcoSpold02';

/** Whether a zip entry is an EcoSpold2 data set (`<activityId>_<productId>.spold`). */
const isSpold = (name: string): boolean => name.toLowerCase().endsWith('.spold');
const isMasterData = (name: string, file: string): boolean => {
  const n = name.toLowerCase().replaceAll('\\', '/');
  return n.endsWith(`/${file}`) || n === file;
};

// ---------------------------------------------------------------------------------------------
// Uncertainty
// ---------------------------------------------------------------------------------------------

/**
 * EcoSpold2 uncertainty → model uncertainty. Sources: the TUncertainty documentation at
 * https://pyecospold.readthedocs.io/en/latest/_static/v2-schema/EcoSpold02DataTypes.html
 *
 * - lognormal: `variance` is the variance of ln(x), so the geometric SD is exp(√v) and the
 *   squared geometric SD (the model's SD²) is exp(2·√v). `varianceWithPedigreeUncertainty` (the
 *   basic variance plus the pedigree contribution) is used when present.
 * - normal: `variance` is the variance, SD = √v, and the model's value is 2·SD.
 * - triangular / uniform: `minValue` and `maxValue` (the triangle's `mostLikelyValue` "must not be
 *   used in the ecoinvent context"; the amount is the mode).
 * - beta, gamma, binomial, undefined: not modelled.
 */
export function uncertaintyOf(
  el: XmlElement,
  sink: DiagnosticSink,
  item: string,
): Uncertainty | undefined {
  const u = child(el, 'uncertainty');
  const dist = u?.children.find((c) => c.name !== 'pedigreeMatrix' && c.name !== 'comment');
  if (!dist) return undefined;
  const a = dist.attrs;
  const variance = (): number | undefined =>
    num(a.varianceWithPedigreeUncertainty) ?? num(a.variance);
  const bad = (why: string): undefined => {
    sink.report({ severity: 'info', code: 'bad-value', message: why, item });
    return undefined;
  };
  switch (dist.name) {
    case 'lognormal': {
      const v = variance();
      if (v === undefined || v < 0) return bad('Lognormal uncertainty without a usable variance');
      return { distribution: 'lognormal', sd2: Math.exp(2 * Math.sqrt(v)) };
    }
    case 'normal': {
      const v = variance();
      if (v === undefined || v < 0) return bad('Normal uncertainty without a usable variance');
      return { distribution: 'normal', sd2: 2 * Math.sqrt(v) };
    }
    case 'triangular':
    case 'uniform': {
      const lo = num(a.minValue);
      const hi = num(a.maxValue);
      if (lo === undefined || hi === undefined)
        return bad(`${dist.name} uncertainty without limits`);
      return {
        distribution: dist.name === 'triangular' ? 'triangle' : 'uniform',
        min: Math.min(lo, hi),
        max: Math.max(lo, hi),
      };
    }
    case 'undefined': {
      // Carries legacy EcoSpold1 fields; silent unless it holds a real spread.
      const sd = num(a.standardDeviation95);
      if (sd !== undefined && sd > 0)
        bad('Undefined uncertainty with a legacy standardDeviation95');
      return undefined;
    }
    default:
      return bad(`Uncertainty distribution "${dist.name}" is not supported`);
  }
}

// ---------------------------------------------------------------------------------------------
// Master data
// ---------------------------------------------------------------------------------------------

interface MasterFlow {
  readonly name?: string;
  readonly unit?: string;
  readonly compartment?: string;
  readonly subcompartment?: string;
  readonly cas?: string;
  readonly formula?: string;
  readonly synonyms: readonly string[];
}

interface MasterData {
  readonly elementary: ReadonlyMap<string, MasterFlow>;
  /** Intermediate exchange id → name and unit, used when a data set omits them. */
  readonly intermediate: ReadonlyMap<string, { name?: string; unit?: string }>;
}

function compartmentOf(el: XmlElement | undefined): { compartment: string; sub: string } {
  const c = child(el, 'compartment');
  // `<compartment><compartment>air</compartment><subcompartment>…</subcompartment></compartment>`
  if (el && c) {
    return {
      compartment: firstText(children(el, 'compartment')) ?? '',
      sub: firstText(children(el, 'subcompartment')) ?? '',
    };
  }
  return { compartment: el?.text.trim() ?? '', sub: '' };
}

/** A value written either as attribute or as child element text. */
function attrOrText(el: XmlElement, name: string): string | undefined {
  const a = el.attrs[name]?.trim();
  if (a) return a;
  return textAt(el, name);
}

function readMaster(elementaryXml?: string, intermediateXml?: string): MasterData {
  const elementary = new Map<string, MasterFlow>();
  const intermediate = new Map<string, { name?: string; unit?: string }>();
  if (elementaryXml !== undefined) {
    for (const e of children(parseXml(elementaryXml), 'elementaryExchange')) {
      const id = e.attrs.id;
      if (!id) continue;
      const { compartment, sub } = compartmentOf(child(e, 'compartment'));
      const name = firstText(children(e, 'name'));
      const unit = firstText(children(e, 'unitName'));
      const cas = attrOrText(e, 'casNumber');
      const formula = attrOrText(e, 'formula');
      elementary.set(id, {
        ...(name !== undefined && { name }),
        ...(unit !== undefined && { unit }),
        ...(compartment !== '' && { compartment }),
        ...(sub !== '' && { subcompartment: sub }),
        ...(cas !== undefined && { cas }),
        ...(formula !== undefined && { formula }),
        synonyms: children(e, 'synonym')
          .map((s) => s.text.trim())
          .filter((s) => s !== ''),
      });
    }
  }
  if (intermediateXml !== undefined) {
    for (const e of children(parseXml(intermediateXml), 'intermediateExchange')) {
      const id = e.attrs.id;
      if (!id) continue;
      const name = firstText(children(e, 'name'));
      const unit = firstText(children(e, 'unitName'));
      intermediate.set(id, {
        ...(name !== undefined && { name }),
        ...(unit !== undefined && { unit }),
      });
    }
  }
  return { elementary, intermediate };
}

// ---------------------------------------------------------------------------------------------
// One activity data set
// ---------------------------------------------------------------------------------------------

/** What converting one activity data set yields. */
export interface ConvertedActivity {
  readonly process: Process;
  readonly flows: readonly ElementaryFlow[];
}

interface Env {
  readonly sink: DiagnosticSink;
  readonly master: MasterData;
  /** What the import's data sets supply: decides what an input with a negative amount is. */
  readonly suppliers: Suppliers;
}

/** The amount source of an exchange or parameter: the numeric `amount` and the relation, if any. */
interface Quantity {
  readonly value: number;
  readonly relation?: string;
  readonly variable?: string;
}

function quantityOf(el: XmlElement, sink: DiagnosticSink, item: string): Quantity {
  const raw = el.attrs.amount;
  let value = num(raw);
  if (value === undefined) {
    if (raw !== undefined && raw.trim() !== '') {
      sink.report({
        severity: 'warning',
        code: 'bad-number',
        message: `Bad amount "${raw}"`,
        item,
      });
    }
    value = 0;
  }
  const relation = attrOrText(el, 'mathematicalRelation');
  const variable = attrOrText(el, 'variableName');
  return {
    value,
    ...(relation !== undefined && { relation }),
    ...(variable !== undefined && { variable }),
  };
}

const intermediateName = (e: XmlElement, env: Pick<Env, 'master'>): string =>
  firstText(children(e, 'name')) ??
  env.master.intermediate.get(e.attrs.intermediateExchangeId ?? '')?.name ??
  e.attrs.intermediateExchangeId ??
  '(unnamed)';

const unitOf = (e: XmlElement, fallback?: string): string =>
  firstText(children(e, 'unitName')) ?? fallback ?? '';

const text = (el: XmlElement | undefined, name: string): string | undefined =>
  firstText(children(el, name));

/**
 * Converts one `activityDataset` / `childActivityDataset` (EcoSpold 2.0.13). Returns undefined,
 * with a diagnostic, when the data set has no reference product.
 *
 * Mapping decisions:
 * - identifier `<activityId>_<referenceProduct intermediateExchangeId>` (the release names the
 *   file `<activityId>_<productId>.spold`); a technosphere input with `activityLinkId` gets
 *   provider `<activityLinkId>_<intermediateExchangeId>`, which is that identifier;
 * - outputGroup 0 is the reference product; a negative amount means the activity is a waste
 *   treatment (the treated waste is the "product", counted negative), written as the waste output
 *   with the absolute amount;
 * - outputGroup 2 by-products become co-products with allocation 0 % (reference 100 %); allocation
 *   by property is out of scope (`unsupported-feature` warning);
 * - outputGroup 3 ("material for treatment") becomes `wasteToTreatment`; so does a technosphere
 *   input with a negative amount that a waste treatment supplies (how a waste-producing activity
 *   demands the treatment service). One that an ordinary activity supplies is a by-product credit
 *   and goes to `avoidedProducts`. Both hold the positive amount;
 * - inputs of inputGroup 2, or whose product name contains `electricity` or `heat`, go to
 *   `electricityHeat`; inputGroups 1, 3 and 5 to `materialsFuels`; outputGroup 5 (stock
 *   additions) is dropped with an info diagnostic.
 */
export function convertActivity(ds: XmlElement, env: Env): ConvertedActivity | undefined {
  const { sink } = env;
  const desc = child(ds, 'activityDescription');
  const activity = child(desc, 'activity');
  const activityId = activity?.attrs.id ?? '';
  const activityName = text(activity, 'activityName') ?? '(unnamed activity)';
  const flowData = child(ds, 'flowData');
  const inter = children(flowData, 'intermediateExchange');
  const group = (e: XmlElement, dir: 'inputGroup' | 'outputGroup'): string | undefined =>
    textAt(e, dir);

  const refEx = inter.find((e) => group(e, 'outputGroup') === '0');
  if (!refEx) {
    sink.report({
      severity: 'warning',
      code: 'bad-value',
      message: 'Activity has no reference product (outputGroup 0); skipped',
      item: activityName,
    });
    return undefined;
  }
  const item = activityName;
  const refId = refEx.attrs.intermediateExchangeId ?? '';
  const identifier = `${activityId}_${refId}`;

  // Variables usable in formulas: dataset parameters and exchange variable names.
  const paramEls = children(flowData, 'parameter');
  const elementaryEls = children(flowData, 'elementaryExchange');
  const quantities = new Map<XmlElement, Quantity>();
  for (const e of [...inter, ...elementaryEls, ...paramEls]) {
    quantities.set(e, quantityOf(e, sink, item));
  }
  const declared = new Set<string>();
  for (const q of quantities.values()) if (q.variable) declared.add(q.variable.toLowerCase());

  /** Relation text if it parses and only uses declared variables. */
  const usableRelation = (q: Quantity, report: boolean): string | undefined => {
    if (q.relation === undefined) return undefined;
    const names = expressionNames(q.relation);
    if (names && [...names].every((n) => declared.has(n))) return q.relation;
    if (report) {
      sink.report({
        severity: 'info',
        code: 'formula-unparsed',
        message: `Formula "${q.relation}" is not readable here; the numeric amount is used`,
        item,
      });
    }
    return undefined;
  };
  const amountOf = (e: XmlElement): Amount => {
    const q = quantities.get(e)!;
    return usableRelation(q, true) ?? q.value;
  };
  const numeric = (e: XmlElement): number => quantities.get(e)!.value;

  // --- parameters: all `parameter` elements, plus exchange variables a usable formula refers to
  const inputUnc = (e: XmlElement): Uncertainty | undefined => uncertaintyOf(e, sink, item);
  const toParameter = (e: XmlElement, q: Quantity, name: string): Parameter => {
    const rel = usableRelation(q, false);
    if (rel !== undefined && (e.attrs.isCalculatedAmount === 'true' || e.name !== 'parameter')) {
      return { kind: 'calculated', scope: 'process', name, expression: rel };
    }
    const unc = inputUnc(e);
    return {
      kind: 'input',
      scope: 'process',
      name,
      value: q.value,
      hidden: false,
      ...(unc && { uncertainty: unc }),
    };
  };
  const parameters: Parameter[] = [];
  const emitted = new Set<string>();
  for (const e of paramEls) {
    const q = quantities.get(e)!;
    if (!q.variable || emitted.has(q.variable.toLowerCase())) continue;
    emitted.add(q.variable.toLowerCase());
    parameters.push(toParameter(e, q, q.variable));
  }
  const byVariable = new Map<string, XmlElement>();
  for (const [e, q] of quantities) {
    if (q.variable && e.name !== 'parameter') byVariable.set(q.variable.toLowerCase(), e);
  }
  const queue: XmlElement[] = [...inter, ...elementaryEls, ...paramEls];
  while (queue.length > 0) {
    const e = queue.pop()!;
    const q = quantities.get(e)!;
    const rel = usableRelation(q, false);
    if (rel === undefined) continue;
    for (const n of expressionNames(rel) ?? []) {
      const src = byVariable.get(n);
      if (!src || emitted.has(n)) continue;
      emitted.add(n);
      const sq = quantities.get(src)!;
      parameters.push(toParameter(src, sq, sq.variable!));
      queue.push(src);
    }
  }

  // --- products, co-products, waste output
  const category = (e: XmlElement): string => textAt(e, 'classification/classificationValue') ?? '';
  const refNumeric = numeric(refEx);
  const refName = intermediateName(refEx, env);
  const refUnit = unitOf(refEx, env.master.intermediate.get(refId)?.unit);
  const products: ProductOutput[] = [];
  let wasteOutput: WasteOutput | undefined;
  const treatment = refNumeric < 0;
  if (treatment) {
    wasteOutput = {
      kind: 'treatment',
      name: refName,
      amount: -refNumeric,
      unit: refUnit,
      wasteType: 'not defined',
      category: category(refEx),
    };
  } else {
    products.push({
      name: refName,
      amount: refNumeric,
      unit: refUnit,
      allocation: 100,
      wasteType: 'not defined',
      category: category(refEx),
    });
  }

  const technosphere: TechnosphereExchange[] = [];
  let byProducts = 0;
  for (const e of inter) {
    if (e === refEx) continue;
    const out = group(e, 'outputGroup');
    const inp = group(e, 'inputGroup');
    const name = intermediateName(e, env);
    const unit = unitOf(e, env.master.intermediate.get(e.attrs.intermediateExchangeId ?? '')?.unit);
    const unc = inputUnc(e);
    const comment = text(e, 'comment');
    if (out !== undefined) {
      if (out === '0' || out === '2') {
        // A second reference product is treated like a by-product.
        byProducts++;
        products.push({
          name,
          amount: amountOf(e),
          unit,
          allocation: 0,
          wasteType: 'not defined',
          category: category(e),
          ...(comment && { comment }),
        });
      } else if (out === '3') {
        const neg = numeric(e) < 0;
        const u = neg ? negateUncertainty(unc) : unc;
        technosphere.push({
          section: 'wasteToTreatment',
          name,
          amount: neg ? negate(amountOf(e)) : amountOf(e),
          unit,
          ...(u && { uncertainty: u }),
          ...(comment && { comment }),
        });
      } else {
        sink.report({
          severity: 'info',
          code: 'unsupported-feature',
          message: `Output "${name}" (outputGroup ${out}, stock addition) is not imported`,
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
    const provider =
      e.attrs.activityLinkId && e.attrs.intermediateExchangeId
        ? `${e.attrs.activityLinkId}_${e.attrs.intermediateExchangeId}`
        : undefined;
    const neg = numeric(e) < 0;
    const u = neg ? negateUncertainty(unc) : unc;
    technosphere.push({
      section: neg
        ? env.suppliers.negativeInputSection(name, provider, sink, item)
        : inp === '2' || ELECTRICITY_HEAT.test(name)
          ? 'electricityHeat'
          : 'materialsFuels',
      name,
      amount: neg ? negate(amountOf(e)) : amountOf(e),
      unit,
      ...(u && { uncertainty: u }),
      ...(comment && { comment }),
      ...(provider !== undefined && { provider }),
    });
  }
  if (byProducts > 0) {
    sink.report({
      severity: 'warning',
      code: 'unsupported-feature',
      message: `${byProducts} by-product(s): allocation by properties is not imported; the reference product gets 100 %`,
      item,
    });
  }

  // --- elementary exchanges
  const flows: ElementaryFlow[] = [];
  const elementary: ElementaryExchange[] = [];
  for (const e of elementaryEls) {
    const id = e.attrs.elementaryExchangeId;
    const m = id ? env.master.elementary.get(id) : undefined;
    const name = text(e, 'name') ?? m?.name ?? id ?? '(unnamed flow)';
    const own = compartmentOf(child(e, 'compartment'));
    const compartment = own.compartment || m?.compartment || '';
    const sub = own.compartment ? own.sub : (m?.subcompartment ?? '');
    const ctx = elementaryContext(compartment, sub, sink, item);
    const unit = unitOf(e, m?.unit);
    const uuid = id ?? stableUuid(`es2|${name}|${ctx.context}`);
    const cas = attrOrText(e, 'casNumber') ?? m?.cas;
    const formula = attrOrText(e, 'formula') ?? m?.formula;
    const own_syn = children(e, 'synonym')
      .map((s) => s.text.trim())
      .filter((s) => s !== '');
    flows.push({
      uuid,
      name,
      ...(ctx.compartment && { compartment: ctx.compartment }),
      subCompartment: ctx.subCompartment,
      context: ctx.context,
      unit,
      ...(cas !== undefined && { cas }),
      ...(formula !== undefined && { formula }),
      synonyms: m?.synonyms.length ? m.synonyms : own_syn,
      list: ECOINVENT_LIST,
    });
    const unc = inputUnc(e);
    const comment = text(e, 'comment');
    elementary.push({
      section: ctx.section,
      substance: name,
      subCompartment: ctx.subCompartment,
      amount: amountOf(e),
      unit,
      ...(unc && { uncertainty: unc }),
      ...(comment && { comment }),
      flow: { uuid, context: ctx.context },
    });
  }

  // --- documentation
  const metadata: Record<string, string> = {};
  const set = (k: string, v: string | undefined): void => {
    if (v !== undefined && v !== '') metadata[k] = v;
  };
  set('Geography', text(path(desc, 'geography'), 'shortname'));
  const classes = children(desc, 'classification').map((c) => ({
    system: text(c, 'classificationSystem') ?? '',
    value: text(c, 'classificationValue') ?? '',
  }));
  const main = classes.find((c) => /isic/i.test(c.system)) ?? classes[0];
  set('Category', main?.value);
  set('Classifications', classes.map((c) => `${c.system}: ${c.value}`).join('; '));
  const tp = child(desc, 'timePeriod');
  if (tp?.attrs.startDate || tp?.attrs.endDate) {
    set('Time period', `${tp.attrs.startDate ?? ''} to ${tp.attrs.endDate ?? ''}`);
  }
  set('Technology level', child(desc, 'technology')?.attrs.technologyLevel);
  set('Special activity type', activity?.attrs.specialActivityType);
  set('Activity type', activity?.attrs.activityType);
  set('Activity ID', activityId);
  set('Comment', firstText(children(child(activity, 'generalComment'), 'text')));

  const process: Process = {
    kind: 'unit',
    categoryType: treatment ? 'Waste treatment' : 'Material',
    identifier,
    name: activityName,
    infrastructure: false,
    metadata,
    externalDocuments: [],
    literatureReferences: [],
    products,
    ...(wasteOutput && { wasteOutput }),
    technosphere,
    elementary,
    wasteFractions: [],
    parameters,
  };
  return { process, flows };
}

// ---------------------------------------------------------------------------------------------
// Importer
// ---------------------------------------------------------------------------------------------

/** The data set elements of a `.spold` document. */
function datasetsOf(xml: string): XmlElement[] {
  const root = parseXml(xml);
  return [...children(root, 'activityDataset'), ...children(root, 'childActivityDataset')];
}

/** What an activity supplies: its reference product (or treated waste) and its by-products. */
function addSupplies(
  suppliers: Suppliers,
  activityId: string,
  outputs: readonly XmlElement[],
  env: Pick<Env, 'master'>,
): void {
  const isGroup = (e: XmlElement, g: string): boolean => textAt(e, 'outputGroup') === g;
  const refEx = outputs.find((e) => isGroup(e, '0'));
  if (!refEx) return; // the data set is skipped
  for (const e of outputs) {
    if (e !== refEx && !isGroup(e, '0') && !isGroup(e, '2')) continue;
    const treatment = e === refEx && (num(e.attrs.amount) ?? 0) < 0;
    suppliers.add(
      treatment ? 'treatment' : 'ordinary',
      intermediateName(e, env),
      e === refEx ? `${activityId}_${e.attrs.intermediateExchangeId ?? ''}` : undefined,
    );
  }
}

const ACTIVITY_TAG = /<activity\s[^>]*?\bid="([^"]*)"/g;
const EXCHANGE = /<intermediateExchange\s[\s\S]*?<\/intermediateExchange>/g;
const OUTPUT_GROUP = /<outputGroup>\s*[02]\s*</;

/**
 * Collects what one `.spold` text supplies. A release holds thousands of large data sets, so only
 * the few exchanges that are outputs are parsed; a text of another shape (several activities,
 * namespace prefixes) is parsed whole.
 */
export function collectSuppliers(suppliers: Suppliers, xml: string, master: MasterData): void {
  const activities = [...xml.matchAll(ACTIVITY_TAG)];
  const outputs = (xml.match(EXCHANGE) ?? []).filter((e) => OUTPUT_GROUP.test(e));
  if (activities.length === 1 && outputs.some((e) => /<outputGroup>\s*0\s*</.test(e))) {
    addSupplies(
      suppliers,
      activities[0]![1]!,
      outputs.map((e) => parseXml(e)),
      { master },
    );
    return;
  }
  for (const ds of datasetsOf(xml)) {
    addSupplies(
      suppliers,
      path(ds, 'activityDescription/activity')?.attrs.id ?? '',
      children(child(ds, 'flowData'), 'intermediateExchange'),
      { master },
    );
  }
}

async function detectEcoSpold2(path: string): Promise<Detection | undefined> {
  const head = await readHead(path);
  if (head === undefined) return undefined;
  if (head.startsWith('PK')) {
    let src: DocSource | undefined;
    try {
      src = await openDocSource(path);
      const n = src.names.filter(isSpold).length;
      return n > 0
        ? { format: 'ecospold2', confidence: 'certain', details: { datasets: String(n) } }
        : undefined;
    } catch {
      return undefined;
    } finally {
      await src?.close();
    }
  }
  const root = rootInfo(head);
  if (root?.name === 'ecoSpold' && sameNamespace(root.namespace, ECOSPOLD2_NAMESPACE)) {
    return {
      format: 'ecospold2',
      confidence: 'certain',
      details: { namespace: ECOSPOLD2_NAMESPACE },
    };
  }
  return undefined;
}

async function importEcoSpold2(
  file: string,
  ctx: Parameters<Importer['import']>[1],
): Promise<ImportSummary> {
  const sink = createDiagnosticSink(ctx.maxDiagnosticsPerCode);
  const src = await openDocSource(file);
  const counts: Record<string, number> = {};
  try {
    const names =
      src.kind === 'xml'
        ? [...src.names]
        : src.names.filter((n) => isSpold(n) && !/(^|[/\\])masterdata[/\\]/i.test(n));
    const find = (f: string): string | undefined =>
      src.names.find((n) => isMasterData(n, f.toLowerCase()));
    const elName = find('elementaryexchanges.xml');
    const intName = find('intermediateexchanges.xml');
    const readOptional = async (name: string | undefined): Promise<string | undefined> => {
      if (name === undefined) return undefined;
      try {
        return await src.text(name);
      } catch (e) {
        sink.report({
          severity: 'warning',
          code: 'missing-entry',
          message: `Master data "${name}" cannot be read: ${(e as Error).message}`,
        });
        return undefined;
      }
    };
    let master: MasterData;
    try {
      master = readMaster(await readOptional(elName), await readOptional(intName));
    } catch (e) {
      sink.report({
        severity: 'warning',
        code: 'missing-entry',
        message: `Master data cannot be parsed: ${(e as Error).message}`,
      });
      master = { elementary: new Map(), intermediate: new Map() };
    }

    const flows = new FlowCollector();
    // Master data first: one flow record per master entry.
    for (const [id, m] of master.elementary) {
      if (!m.name || !m.compartment) continue;
      const c = elementaryContext(
        m.compartment,
        m.subcompartment ?? '',
        createDiagnosticSink(0),
        '',
      );
      flows.add({
        uuid: id,
        name: m.name,
        ...(c.compartment && { compartment: c.compartment }),
        subCompartment: c.subCompartment,
        context: c.context,
        unit: m.unit ?? '',
        ...(m.cas !== undefined && { cas: m.cas }),
        ...(m.formula !== undefined && { formula: m.formula }),
        synonyms: m.synonyms,
        list: ECOINVENT_LIST,
      });
    }
    const fromMaster = new Set(flows.flows.keys());

    // First what every data set supplies: an input's sign alone doesn't say whether it is waste
    // sent to treatment or a by-product credit. Files that can't be read are reported below.
    const suppliers = new Suppliers();
    const passes = master.elementary.size === 0 ? 3 : 2;
    let read = 0;
    const tick = (): void => ctx.onProgress?.(++read, names.length * passes);
    for (const name of names) {
      throwIfAborted(ctx.signal);
      try {
        collectSuppliers(suppliers, await src.text(name), master);
      } catch {
        // reported by the pass that converts the data sets
      }
      tick();
    }

    const each = async (
      pass: (c: ConvertedActivity) => Promise<void> | void,
      passSink: DiagnosticSink,
    ): Promise<void> => {
      for (const name of names) {
        throwIfAborted(ctx.signal);
        let sets: XmlElement[];
        try {
          sets = datasetsOf(await src.text(name));
        } catch (e) {
          passSink.report({
            severity: 'warning',
            code: 'missing-entry',
            message: `Cannot read "${name}": ${(e as Error).message}`,
            item: name,
          });
          tick();
          continue;
        }
        for (const ds of sets) {
          const c = convertActivity(ds, { sink: passSink, master, suppliers });
          if (c) await pass(c);
        }
        tick();
      }
    };

    // Without master data the flow list is only known after reading every data set: read once
    // for the flows (diagnostics dropped), then again for the processes.
    const lateFlows = new FlowCollector();
    if (master.elementary.size === 0) {
      await each((c) => {
        for (const f of c.flows) flows.add(f);
      }, createDiagnosticSink(0));
      fromMaster.clear();
      for (const k of flows.flows.keys()) fromMaster.add(k);
    }
    for (const f of flows.flows.values()) {
      await ctx.onRecord({ type: 'flow', flow: f });
      counts.flow = (counts.flow ?? 0) + 1;
    }
    let processes = 0;
    await each(async (c) => {
      for (const f of c.flows) {
        if (!fromMaster.has(f.uuid)) {
          lateFlows.add(f);
          fromMaster.add(f.uuid);
          sink.report({
            severity: 'info',
            code: 'unresolved-ref',
            message: `Elementary exchange "${f.name}" (${f.uuid}) is not in the master data`,
            item: c.process.name,
          });
        }
      }
      await ctx.onRecord({ type: 'process', process: c.process });
      processes++;
    }, sink);
    // Flows missing from the master data arrive after the processes that use them.
    for (const f of lateFlows.flows.values()) {
      await ctx.onRecord({ type: 'flow', flow: f });
      counts.flow = (counts.flow ?? 0) + 1;
    }
    counts.process = processes;
    return {
      format: 'ecospold2',
      frontEnd: src.kind,
      kind: 'processes',
      project: projectName(file),
      details: { namespace: ECOSPOLD2_NAMESPACE, datasets: String(processes) },
      counts,
      truncated: false,
      lastRow: 0,
      diagnosticCounts: sink.counts,
      diagnostics: sink.kept,
    };
  } finally {
    await src.close();
  }
}

/** EcoSpold2 `.spold` files, zips of them and ecoinvent release zips (`datasets/`, `MasterData/`). */
export const ecospold2Importer: Importer = {
  format: 'ecospold2',
  label: 'EcoSpold2 (.spold)',
  extensions: ['.spold', '.zip', '.xml'],
  detect: detectEcoSpold2,
  import: importEcoSpold2,
};
