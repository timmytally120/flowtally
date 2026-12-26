import type { Compartment, DiagnosticSink, ElementaryFlow } from '../../model';
import { UNSPECIFIED } from '../../model';
import { classifyContext, STYLE_LIST } from '../../mapping/contexts';
import { child, children, path, pathAll, textAt, type XmlElement } from '../xml';
import type { PackageUnits } from '../unit-clash';
import { classPath, joinName, langText, num, refAt } from './source';

/** A unit group as read: its reference unit and every unit's factor to it. */
export interface UnitGroupInfo {
  readonly uuid: string;
  readonly name: string;
  readonly referenceUnit: string;
  /** `meanValue` of each unit divided by the reference unit's own `meanValue`. */
  readonly units: readonly { readonly name: string; readonly factor: number }[];
}

export interface FlowPropertyInfo {
  readonly uuid: string;
  readonly name: string;
  /** UUID (lower case) of the reference unit group. */
  readonly unitGroup?: string;
}

export type FlowType = 'elementary' | 'product' | 'waste' | 'other';

/** What exchanges and characterisation factors need from a flow data set. */
export interface FlowInfo {
  readonly uuid: string;
  readonly name: string;
  readonly type: FlowType;
  /** Name of the reference unit of the reference flow property; undefined when unresolved. */
  readonly unit?: string;
  /** Multiplier from the package's amounts to `unit`: 1 unless the unit's name clashes. */
  readonly unitFactor: number;
  /** Classification path of a product or waste flow. */
  readonly category: string;
  /** Elementary flows: the categorisation levels joined with `/`. */
  readonly context: string;
  readonly compartment?: Compartment;
  readonly subCompartment: string;
  readonly cas?: string;
}

/** Lower-cased UUID, the key of every index. */
export function key(uuid: string): string {
  return uuid.trim().toLowerCase();
}

export function readUnitGroup(root: XmlElement): UnitGroupInfo | undefined {
  const info = path(root, 'unitGroupInformation');
  const uuid = textAt(info, 'dataSetInformation/UUID');
  if (!uuid) return undefined;
  const name = langText(path(info, 'dataSetInformation'), 'name') ?? uuid;
  const units = pathAll(root, 'units/unit');
  const refIdx = textAt(info, 'quantitativeReference/referenceToReferenceUnit') ?? '0';
  const ref = units.find((u) => u.attrs.dataSetInternalID === refIdx) ?? units[Number(refIdx)];
  const refName = textAt(ref, 'name');
  const refMean = num(textAt(ref, 'meanValue')) ?? 1;
  if (!ref || !refName || refMean === 0) return undefined;
  const out: { name: string; factor: number }[] = [];
  for (const u of units) {
    const n = textAt(u, 'name');
    const mean = num(textAt(u, 'meanValue'));
    if (n && mean !== undefined) out.push({ name: n, factor: mean / refMean });
  }
  return { uuid: key(uuid), name, referenceUnit: refName, units: out };
}

export function readFlowProperty(root: XmlElement): FlowPropertyInfo | undefined {
  const info = path(root, 'flowPropertiesInformation');
  const uuid = textAt(info, 'dataSetInformation/UUID');
  if (!uuid) return undefined;
  const name = langText(path(info, 'dataSetInformation'), 'name') ?? uuid;
  const unitGroup = refAt(path(info, 'quantitativeReference'), 'referenceToReferenceUnitGroup');
  return { uuid: key(uuid), name, ...(unitGroup !== undefined && { unitGroup }) };
}

export interface FlowLookups {
  readonly flowProperties: ReadonlyMap<string, FlowPropertyInfo>;
  readonly unitGroups: ReadonlyMap<string, UnitGroupInfo>;
  /** What amounts are stored in when the reference unit's name means something else here. */
  readonly substitute?: PackageUnits['substitute'];
}

export interface ReadFlow {
  readonly info: FlowInfo;
  /** Present for elementary flows whose unit resolved. */
  readonly record?: ElementaryFlow;
}

function flowType(text: string | undefined): FlowType {
  switch (text?.trim().toLowerCase()) {
    case 'elementary flow':
      return 'elementary';
    case 'product flow':
      return 'product';
    case 'waste flow':
      return 'waste';
    default:
      return 'other';
  }
}

/**
 * Reads a flow data set. The reference unit is the one of the reference flow property's unit group
 * (`quantitativeReference/referenceToReferenceFlowProperty` is the property's `dataSetInternalID`).
 */
export function readFlow(
  root: XmlElement,
  lookups: FlowLookups,
  sink: DiagnosticSink,
): ReadFlow | undefined {
  const infoEl = path(root, 'flowInformation');
  const dsi = path(infoEl, 'dataSetInformation');
  const uuid = textAt(dsi, 'UUID');
  if (!uuid) return undefined;
  const id = key(uuid);
  const name = joinName(child(dsi, 'name'), 'flowProperties') || id;
  const type = flowType(textAt(root, 'modellingAndValidation/LCIMethod/typeOfDataSet'));

  const props = pathAll(root, 'flowProperties/flowProperty');
  const refIdx = textAt(infoEl, 'quantitativeReference/referenceToReferenceFlowProperty') ?? '0';
  const prop = props.find((p) => p.attrs.dataSetInternalID === refIdx) ?? props[Number(refIdx)];
  const propId = refAt(prop, 'referenceToFlowPropertyDataSet');
  const fp = propId === undefined ? undefined : lookups.flowProperties.get(propId);
  const group = fp?.unitGroup === undefined ? undefined : lookups.unitGroups.get(fp.unitGroup);
  const stored = group && lookups.substitute?.(group.uuid, group.referenceUnit);
  const unit = stored?.unit ?? group?.referenceUnit;
  if (unit === undefined) {
    sink.report({
      severity: 'warning',
      code: 'unresolved-ref',
      message: `Flow "${name}" (${id}): reference flow property or unit group not found`,
      item: name,
    });
  }

  const cats = pathAll(dsi, 'classificationInformation/elementaryFlowCategorization/category')
    .slice()
    .sort((a, b) => Number(a.attrs.level ?? 0) - Number(b.attrs.level ?? 0))
    .map((c) => c.text.trim())
    .filter((s) => s !== '');
  const context = cats.join('/');
  let compartment: Compartment | undefined;
  let subCompartment = UNSPECIFIED;
  let list: string | undefined;
  if (type === 'elementary') {
    const cls = classifyContext(cats);
    compartment = cls.compartment;
    subCompartment = cls.subCompartment;
    if (cls.style) list = STYLE_LIST[cls.style];
    if (!compartment) {
      sink.report({
        severity: 'warning',
        code: 'unknown-context',
        message: `Flow "${name}": context "${context || '(none)'}" is not in the context crosswalk`,
        item: name,
      });
    }
  }

  const cas = textAt(dsi, 'CASNumber');
  const info: FlowInfo = {
    uuid: id,
    name,
    type,
    ...(unit !== undefined && { unit }),
    unitFactor: stored?.factor ?? 1,
    category: type === 'elementary' ? '' : classPath(dsi),
    context,
    ...(compartment !== undefined && { compartment }),
    subCompartment,
    ...(cas !== undefined && { cas }),
  };
  if (type !== 'elementary' || unit === undefined) return { info };

  const formula = textAt(dsi, 'sumFormula');
  const synonyms = children(dsi, 'synonyms')
    .flatMap((s) => s.text.split(/[;\n]/))
    .map((s) => s.trim())
    .filter((s) => s !== '');
  const record: ElementaryFlow = {
    uuid: uuid.trim(),
    name,
    ...(compartment !== undefined && { compartment }),
    subCompartment,
    context,
    unit,
    ...(cas !== undefined && { cas }),
    ...(formula !== undefined && { formula }),
    synonyms: [...new Set(synonyms)],
    ...(list !== undefined && { list }),
  };
  return { info, record };
}
