import {
  UNSPECIFIED,
  type CharacterizationFactor,
  type DiagnosticSink,
  type ImpactCategory,
} from '../../model';
import { child, path, pathAll, textAt, type XmlElement } from '../xml';
import type { FlowInfo, FlowPropertyInfo, UnitGroupInfo } from './reference';
import { langText, num, refAt } from './source';

export interface LciaDeps {
  readonly flows: ReadonlyMap<string, FlowInfo>;
  readonly flowProperties: ReadonlyMap<string, FlowPropertyInfo>;
  readonly unitGroups: ReadonlyMap<string, UnitGroupInfo>;
  readonly sink: DiagnosticSink;
}

export interface LciaDataSet {
  /** `methodology` text as written (e.g. `1 - EF v3.1`), undefined when absent. */
  readonly methodology?: string;
  readonly version?: string;
  readonly category: ImpactCategory;
}

/** Splits a `methodology` text into its sort index and the method name (`1 - EF v3.1`). */
export function splitMethodology(text: string): { index?: number; name: string } {
  const m = /^\s*(\d+)\s*-\s*(.+)$/.exec(text);
  if (!m) return { name: text.trim() };
  return { index: Number(m[1]), name: m[2]!.trim() };
}

/**
 * Reads one LCIA data set = one impact category.
 * - name: the data set `name` (falls back to `impactCategory`);
 * - unit: the reference unit of the `referenceQuantity` flow property's unit group when it is a
 *   resolvable reference; EF-style packages only give a text (`kg CO2-Eq`), which is used as is;
 * - factors: `meanValue` per reference unit of the flow, with the flow's UUID and context.
 *   `exchangeDirection` is read for nothing: for elementary flows it only mirrors the flow's
 *   compartment (resources are inputs, emissions outputs) and flowtally matches by flow.
 *   Regionalised factors keep `location` (child element or attribute of the factor).
 */
export function readLciaDataSet(root: XmlElement, deps: LciaDeps): LciaDataSet | undefined {
  const { flows, sink } = deps;
  const info = path(root, 'LCIAMethodInformation');
  const dsi = path(info, 'dataSetInformation');
  const uuid = textAt(dsi, 'UUID');
  const name = langText(dsi, 'name') ?? textAt(dsi, 'impactCategory') ?? uuid;
  if (!name) return undefined;

  const rq = path(info, 'quantitativeReference/referenceQuantity');
  const propId = refAt(path(info, 'quantitativeReference'), 'referenceQuantity');
  const fp = propId === undefined ? undefined : deps.flowProperties.get(propId);
  const group = fp?.unitGroup === undefined ? undefined : deps.unitGroups.get(fp.unitGroup);
  const unit = group?.referenceUnit ?? langText(rq, 'shortDescription') ?? '';
  if (unit === '') {
    sink.report({
      severity: 'warning',
      code: 'missing-unit',
      message: `Impact category "${name}" has no reference quantity`,
      item: name,
    });
  }

  const factors: CharacterizationFactor[] = [];
  for (const f of pathAll(root, 'characterisationFactors/factor')) {
    const ref = child(f, 'referenceToFlowDataSet');
    const id = ref?.attrs.refObjectId?.trim().toLowerCase();
    const flow = id === undefined ? undefined : flows.get(id);
    if (!flow) {
      sink.report({
        severity: 'warning',
        code: 'unresolved-ref',
        message: `Impact category "${name}": flow "${(ref ? langText(ref, 'shortDescription') : undefined) ?? id ?? '?'}" (${id ?? 'no reference'}) is not in the package; factor skipped`,
        item: name,
      });
      continue;
    }
    if (flow.type !== 'elementary') {
      sink.report({
        severity: 'warning',
        code: 'unsupported-feature',
        message: `Impact category "${name}": factor for ${flow.type} flow "${flow.name}" skipped`,
        item: name,
      });
      continue;
    }
    const value = num(textAt(f, 'meanValue'));
    if (value === undefined || flow.unit === undefined) {
      sink.report({
        severity: 'warning',
        code: value === undefined ? 'bad-number' : 'missing-unit',
        message: `Impact category "${name}": factor for "${flow.name}" has no ${value === undefined ? 'readable value' : 'reference unit'}; skipped`,
        item: name,
      });
      continue;
    }
    const location = textAt(f, 'location') ?? (f.attrs.location?.trim() || undefined);
    factors.push({
      compartment: flow.compartment ?? 'non-material',
      subCompartment: flow.compartment ? flow.subCompartment : flow.context || UNSPECIFIED,
      substance: flow.name,
      ...(flow.cas !== undefined && { cas: flow.cas }),
      value: value / flow.unitFactor,
      unit: flow.unit,
      flow: { uuid: flow.uuid, context: flow.context },
      ...(location !== undefined && { location }),
    });
  }

  const methodology = textAt(dsi, 'methodology');
  const version = textAt(root, 'administrativeInformation/publicationAndOwnership/dataSetVersion');
  return {
    ...(methodology !== undefined && { methodology }),
    ...(version !== undefined && { version }),
    category: { name, unit, factors },
  };
}
