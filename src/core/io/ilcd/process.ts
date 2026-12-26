import {
  COMPARTMENT_SECTION,
  UNSPECIFIED,
  WASTE_TYPE_NOT_DEFINED,
  type DiagnosticSink,
  type ElementaryExchange,
  type Parameter,
  type Process,
  type ProductOutput,
  type TechnosphereExchange,
  type Uncertainty,
  type WasteOutput,
} from '../../model';
import { child, children, path, pathAll, textAt, type XmlElement } from '../xml';
import type { FlowInfo } from './reference';
import { classPath, joinName, langText, num } from './source';

export interface ProcessDeps {
  /** Every flow data set read, by lower-cased UUID. */
  readonly flows: ReadonlyMap<string, FlowInfo>;
  readonly sink: DiagnosticSink;
}

/**
 * Converts the uncertainty fields of an exchange or variable into the model's convention
 * (`Uncertainty`).
 *
 * ILCD 1.1 process documentation
 * (https://eplca.jrc.ec.europa.eu/LCDN/downloads/ILCD_Format_1.1_Documentation/ILCD_ProcessDataSet.html),
 * field `relativeStandardDeviation95In` ("Relative StdDev in %"): "For log-normal distribution the
 * square of the geometric standard deviation (SDg^2) is stated. For normal distribution the doubled
 * standard deviation value (2*SD) is entered", and the field "remains empty when uniform or
 * triangular uncertainty distribution is applied". `minimumAmount` / `maximumAmount` are "in case
 * the uncertainty distribution is uniform or triangular". So:
 * - log-normal: `sd2` = the value as written (SDg², the model's SD² slot); values below 1 are invalid;
 * - normal: the value is 2·SD in percent of the amount; `sd2` = value / 100 × |amount| (2·SD in the
 *   amount's unit);
 * - triangular, uniform: `min` / `max` from the amounts, scaled by `resultingAmount / meanAmount`
 *   when a variable, an allocation or a unit conversion changed the amount.
 * `amount` is in the stored unit, the file's own values in the package's: `unitFactor` converts them.
 * `sign` -1 mirrors the distribution (emissions are stored with the opposite sign).
 */
export function convertUncertainty(
  el: XmlElement,
  amount: number,
  meanAmount: number | undefined,
  sign: 1 | -1,
  sink: DiagnosticSink,
  item: string,
  unitFactor = 1,
): Uncertainty | undefined {
  const kind = textAt(el, 'uncertaintyDistributionType')
    ?.toLowerCase()
    .replace(/[\s_-]/g, '');
  if (kind === undefined || kind === 'undefined') return undefined;
  const bad = (what: string): undefined => {
    sink.report({
      severity: 'warning',
      code: 'bad-value',
      message: `Uncertainty "${kind}": ${what}; the amount is imported without uncertainty`,
      item,
    });
    return undefined;
  };
  const rsd = num(textAt(el, 'relativeStandardDeviation95In'));
  if (kind === 'lognormal') {
    if (rsd === undefined || rsd < 1) return bad('the squared geometric SD is missing or below 1');
    return { distribution: 'lognormal', sd2: rsd };
  }
  if (kind === 'normal') {
    if (rsd === undefined || rsd < 0) return bad('the relative SD is missing or negative');
    return { distribution: 'normal', sd2: (rsd / 100) * Math.abs(amount) };
  }
  if (kind === 'triangular' || kind === 'uniform') {
    const min = num(textAt(el, 'minimumAmount'));
    const max = num(textAt(el, 'maximumAmount'));
    if (min === undefined || max === undefined) return bad('minimum or maximum amount is missing');
    const scale =
      meanAmount !== undefined && meanAmount !== 0 && meanAmount !== amount
        ? amount / meanAmount
        : unitFactor;
    const lo = Math.min(min * scale, max * scale);
    const hi = Math.max(min * scale, max * scale);
    return {
      distribution: kind === 'uniform' ? 'uniform' : 'triangle',
      min: sign === 1 ? lo : -hi,
      max: sign === 1 ? hi : -lo,
    };
  }
  return bad('unknown distribution type');
}

/** `mathematicalRelations/variableParameter` as process parameters. */
function readParameters(root: XmlElement, sink: DiagnosticSink, item: string): Parameter[] {
  const out: Parameter[] = [];
  for (const v of pathAll(root, 'processInformation/mathematicalRelations/variableParameter')) {
    const name = v.attrs.name?.trim();
    if (!name) continue;
    const comment = langText(v, 'comment');
    const formula = textAt(v, 'formula');
    const value = num(textAt(v, 'meanValue'));
    if (formula !== undefined) {
      out.push({
        kind: 'calculated',
        scope: 'process',
        name,
        expression: formula,
        ...(comment !== undefined && { comment }),
      });
    } else if (value !== undefined) {
      const uncertainty = convertUncertainty(v, value, value, 1, sink, item);
      out.push({
        kind: 'input',
        scope: 'process',
        name,
        value,
        ...(uncertainty && { uncertainty }),
        hidden: false,
        ...(comment !== undefined && { comment }),
      });
    }
  }
  return out;
}

interface Ex {
  readonly id: string;
  readonly flow: FlowInfo;
  readonly unit: string;
  readonly input: boolean;
  readonly amount: number;
  readonly mean: number | undefined;
  readonly el: XmlElement;
}

/** `allocations/allocation` entries of one exchange: co-product internal ID to percent. */
function allocationsOf(el: XmlElement): Map<string, number> {
  const out = new Map<string, number>();
  for (const a of pathAll(el, 'allocations/allocation')) {
    const id = a.attrs.internalReferenceToCoProduct?.trim();
    const f = num(a.attrs.allocatedFraction);
    if (id !== undefined && f !== undefined) out.set(id, f);
  }
  return out;
}

function flagged(el: XmlElement, ...names: string[]): boolean {
  return names.some((n) => el.attrs[n]?.trim().toLowerCase() === 'true');
}

/**
 * Maps a process data set. Rules:
 * - amount = `resultingAmount` when present, else `meanAmount`; the unit is the reference unit of
 *   the flow's reference flow property (ILCD exchange amounts are always in it; openLCA's own
 *   `olca:unitId` / `olca:amount` extension attributes are ignored);
 * - reference flows = `quantitativeReference/referenceToReferenceFlow` (internal IDs). Output
 *   reference flows are the products, the first is `products[0]`; other product-flow outputs are
 *   co-products. An input waste flow as reference makes a waste treatment, whose product outputs
 *   become avoided products (system expansion, as in JSON-LD; B21) with an
 *   info diagnostic. Other non-elementary outputs that are not wastes ("Other flow") are skipped
 *   with a warning: an output never becomes an input;
 * - allocation: each exchange may carry `allocations/allocation@internalReferenceToCoProduct` and
 *   `@allocatedFraction` (percent of that exchange given to that co-product). The product's
 *   percentage is read from the most common set of fractions over all exchanges; exchanges with a
 *   different set (causal allocation) are not modelled and give an `unsupported-feature` warning.
 *   Without allocation info the reference product gets 100 % and co-products 0 % (with a warning);
 * - openLCA extensions (attributes in `http://openlca.org/ilcd-extensions`): `defaultProvider` (a
 *   process UUID) becomes `provider` of an input; `isAvoidedProduct` / `avoidedProduct` = true puts
 *   the exchange in `avoidedProducts`.
 */
export function readProcess(root: XmlElement, deps: ProcessDeps): Process | undefined {
  const { flows, sink } = deps;
  const pInfo = path(root, 'processInformation');
  const dsi = path(pInfo, 'dataSetInformation');
  const identifier = textAt(dsi, 'UUID');
  const name = joinName(child(dsi, 'name'), 'functionalUnitFlowProperties') || identifier || '';
  if (!identifier) return undefined;
  const typeOfDataSet = textAt(root, 'modellingAndValidation/LCIMethodAndAllocation/typeOfDataSet');
  const kind =
    typeOfDataSet !== undefined && /^(lci result|partly terminated system)$/i.test(typeOfDataSet)
      ? 'system'
      : 'unit';

  // Exchanges.
  const exs: Ex[] = [];
  let variableRefs = 0;
  for (const el of pathAll(root, 'exchanges/exchange')) {
    const id = el.attrs.dataSetInternalID?.trim() ?? '';
    const ref = child(el, 'referenceToFlowDataSet');
    const flowId = ref?.attrs.refObjectId?.trim().toLowerCase();
    const label =
      (ref ? langText(ref, 'shortDescription') : undefined) ?? flowId ?? `exchange ${id}`;
    const flow = flowId === undefined ? undefined : flows.get(flowId);
    if (!flow) {
      sink.report({
        severity: 'warning',
        code: 'unresolved-ref',
        message: `Process "${name}": flow "${label}" (${flowId ?? 'no reference'}) is not in the package; exchange skipped`,
        item: name,
      });
      continue;
    }
    if (flow.unit === undefined) {
      sink.report({
        severity: 'warning',
        code: 'missing-unit',
        message: `Process "${name}": flow "${flow.name}" has no resolvable reference unit; exchange skipped`,
        item: name,
      });
      continue;
    }
    const resulting = num(textAt(el, 'resultingAmount'));
    const mean = num(textAt(el, 'meanAmount'));
    const amount = resulting ?? mean;
    if (amount === undefined) {
      sink.report({
        severity: 'warning',
        code: 'bad-number',
        message: `Process "${name}": exchange of "${flow.name}" has no readable amount; skipped`,
        item: name,
      });
      continue;
    }
    if (child(el, 'referenceToVariable')) variableRefs++;
    const dir = textAt(el, 'exchangeDirection')?.toLowerCase();
    const k = flow.unitFactor;
    exs.push({
      id,
      flow,
      unit: flow.unit,
      input: dir === 'input',
      amount: amount * k,
      mean,
      el,
    });
  }
  if (variableRefs > 0) {
    sink.report({
      severity: 'info',
      code: 'unsupported-feature',
      message: `Process "${name}": ${variableRefs} exchange(s) refer to variables; the resulting numeric amounts are used and the exchanges are not linked to the parameters`,
      item: name,
    });
  }

  // Reference flows.
  const refIds = children(child(pInfo, 'quantitativeReference'), 'referenceToReferenceFlow')
    .map((e) => e.text.trim())
    .filter((s) => s !== '');
  const refEx = refIds.map((id) => exs.find((e) => e.id === id)).filter((e): e is Ex => !!e);
  if (refIds.length > 0 && refEx.length === 0) {
    sink.report({
      severity: 'warning',
      code: 'unresolved-ref',
      message: `Process "${name}": reference flow ${refIds.join(', ')} is not among the readable exchanges`,
      item: name,
    });
  }
  const first = refEx[0];
  const treatment = first !== undefined && first.input && first.flow.type === 'waste';

  const isOutProduct = (e: Ex): boolean =>
    !e.input && e.flow.type === 'product' && !flagged(e.el, 'isAvoidedProduct', 'avoidedProduct');
  const productEx: Ex[] = treatment
    ? []
    : [
        ...refEx.filter((e) => !e.input),
        ...exs.filter((e) => isOutProduct(e) && !refEx.includes(e)),
      ];

  // Allocation.
  const vectors = new Map<string, { count: number; map: Map<string, number> }>();
  for (const e of exs) {
    const a = allocationsOf(e.el);
    if (a.size === 0) continue;
    const k = [...a].sort(([x], [y]) => x.localeCompare(y)).join(';');
    const v = vectors.get(k) ?? { count: 0, map: a };
    v.count++;
    vectors.set(k, v);
  }
  let alloc: Map<string, number> | undefined;
  let best = 0;
  for (const v of vectors.values()) {
    if (v.count > best) {
      best = v.count;
      alloc = v.map;
    }
  }
  if (vectors.size > 1) {
    sink.report({
      severity: 'warning',
      code: 'unsupported-feature',
      message: `Process "${name}": exchanges carry ${vectors.size} different allocation sets (causal allocation); the most common set is used for the products`,
      item: name,
    });
  }
  if (!alloc && productEx.length > 1) {
    sink.report({
      severity: 'warning',
      code: 'unsupported-feature',
      message: `Process "${name}": ${productEx.length} product outputs without allocation fractions; the reference product gets 100 %, the others 0 %`,
      item: name,
    });
  }

  const products: ProductOutput[] = productEx.map((e, i) => ({
    name: e.flow.name,
    amount: e.amount,
    unit: e.unit,
    // A single product carries everything, whatever fraction the file gives it: any
    // other percentage would be refused (B16). JSON-LD import does the same.
    allocation: productEx.length === 1 ? 100 : alloc ? (alloc.get(e.id) ?? 0) : i === 0 ? 100 : 0,
    wasteType: WASTE_TYPE_NOT_DEFINED,
    category: e.flow.category,
  }));
  let wasteOutput: WasteOutput | undefined;
  if (treatment && first) {
    wasteOutput = {
      kind: 'treatment',
      name: first.flow.name,
      amount: first.amount,
      unit: first.unit,
      wasteType: WASTE_TYPE_NOT_DEFINED,
      category: first.flow.category,
    };
  }
  if (products.length === 0 && !wasteOutput) {
    sink.report({
      severity: 'warning',
      code: 'unresolved-ref',
      message: `Process "${name}": no reference product or waste treatment could be determined`,
      item: name,
    });
  }

  // Technosphere and elementary exchanges.
  const technosphere: TechnosphereExchange[] = [];
  const elementary: ElementaryExchange[] = [];
  const consumed = new Set<Ex>([...productEx, ...(treatment && first ? [first] : [])]);
  for (const e of exs) {
    if (consumed.has(e)) continue;
    if (e.flow.type === 'elementary') {
      const comp = e.flow.compartment;
      const raw = comp === 'raw';
      const sign: 1 | -1 = raw === e.input ? 1 : -1;
      const uncertainty = convertUncertainty(
        e.el,
        e.amount,
        e.mean,
        sign,
        sink,
        name,
        e.flow.unitFactor,
      );
      elementary.push({
        section: comp ? COMPARTMENT_SECTION[comp] : 'nonMaterialEmissions',
        substance: e.flow.name,
        subCompartment: comp ? e.flow.subCompartment : e.flow.context || UNSPECIFIED,
        amount: sign * e.amount,
        unit: e.unit,
        ...(uncertainty && { uncertainty }),
        flow: { uuid: e.flow.uuid, context: e.flow.context },
      });
      continue;
    }
    let avoided = flagged(e.el, 'isAvoidedProduct', 'avoidedProduct');
    const wasteOut = !e.input && e.flow.type === 'waste';
    // An output is never an input: a waste treatment's product outputs are credited (B21), and
    // an output of an ILCD "Other flow" has no section in the model, so it is left out.
    if (!e.input && !avoided && !wasteOut) {
      if (treatment && e.flow.type === 'product') {
        sink.report({
          severity: 'info',
          code: 'unsupported-feature',
          message: `Process "${name}": by-product "${e.flow.name}" of a waste-treatment process is imported as an avoided product`,
          item: name,
        });
        avoided = true;
      } else {
        sink.report({
          severity: 'warning',
          code: 'unsupported-feature',
          message: `Process "${name}": output "${e.flow.name}" is neither a product, a waste nor an elementary flow; skipped`,
          item: name,
        });
        continue;
      }
    }
    const uncertainty = convertUncertainty(
      e.el,
      e.amount,
      e.mean,
      1,
      sink,
      name,
      e.flow.unitFactor,
    );
    const provider = e.input ? e.el.attrs.defaultProvider?.trim() : undefined;
    technosphere.push({
      section: avoided ? 'avoidedProducts' : wasteOut ? 'wasteToTreatment' : 'materialsFuels',
      name: e.flow.name,
      amount: e.amount,
      unit: e.unit,
      ...(uncertainty && { uncertainty }),
      ...(provider && { provider }),
    });
  }

  const metadata: Record<string, string> = {};
  const geography = path(pInfo, 'geography/locationOfOperationSupplyOrProduction')?.attrs.location;
  if (geography?.trim()) metadata.Geography = geography.trim();
  const category = classPath(dsi);
  if (category) metadata.Category = category;
  if (typeOfDataSet) metadata['Type of data set'] = typeOfDataSet;
  const licence = textAt(root, 'administrativeInformation/publicationAndOwnership/licenseType');
  if (licence) metadata['Licence type'] = licence;
  const version = textAt(root, 'administrativeInformation/publicationAndOwnership/dataSetVersion');
  if (version) metadata.Version = version;
  const comment = langText(dsi, 'generalComment');
  if (comment) metadata.Comment = comment;

  return {
    kind,
    categoryType: treatment ? 'Waste treatment' : 'Material',
    identifier: identifier.trim(),
    name,
    infrastructure: false,
    metadata,
    externalDocuments: [],
    literatureReferences: [],
    products,
    ...(wasteOutput && { wasteOutput }),
    technosphere,
    elementary,
    wasteFractions: [],
    parameters: readParameters(root, sink, name),
  };
}
