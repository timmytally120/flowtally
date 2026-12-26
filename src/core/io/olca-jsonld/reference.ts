import type { DiagnosticCode, Severity, UnitTable } from '../../model';
import { resolvePackageUnits, type PackageUnits } from '../unit-clash';
import {
  categoryPathOf,
  enumKey,
  flag,
  num,
  obj,
  objs,
  refId,
  str,
  type CategoryIndex,
  type Json,
} from './json';

/** Reports one diagnostic (the importer's sink with the severity and code filled in). */
export type Report = (
  severity: Severity,
  code: DiagnosticCode,
  message: string,
  item?: string,
) => void;

export interface UnitGroupInfo {
  readonly id: string;
  readonly name: string;
  /** Name of the group's default flow property; the `quantity` of its units. */
  readonly quantity: string;
  readonly refUnit: string;
  /** Conversion factor to the reference unit, by unit name. */
  readonly units: ReadonlyMap<string, number>;
  /** Id of the default flow property. */
  readonly defaultProp?: string;
}

export interface FlowPropertyInfo {
  readonly id: string;
  readonly name: string;
  readonly unitGroupId?: string;
  readonly physical: boolean;
}

export type FlowKind = 'elementary' | 'product' | 'waste' | 'other';

/** What the importer keeps of a flow after pass 1. */
export interface FlowInfo {
  readonly id: string;
  readonly name: string;
  readonly kind: FlowKind;
  /** `/`-joined category path: the flow's context (elementary) or product category. */
  readonly category: string;
  /** Name of the reference unit of the flow's reference flow property; blank when unknown. */
  readonly refUnit: string;
  /** Id of the reference flow property. */
  readonly refProp?: string;
  /** `FlowPropertyFactor.conversionFactor` by flow property id: property units per reference unit. */
  readonly factors: ReadonlyMap<string, number>;
  readonly cas?: string;
  readonly formula?: string;
  readonly synonyms: readonly string[];
}

export interface LocationInfo {
  readonly name: string;
  readonly code?: string;
}

const KIND: Readonly<Record<string, FlowKind>> = {
  ELEMENTARY: 'elementary',
  PRODUCT: 'product',
  WASTE: 'waste',
};

export function flowKind(v: unknown): FlowKind {
  const k = enumKey(v);
  return (k !== undefined && KIND[k]) || 'other';
}

function optional<K extends string>(key: K, v: string | undefined): { [P in K]?: string } {
  return v === undefined ? {} : ({ [key]: v } as { [P in K]?: string });
}

/** In-memory indexes of the reference data that pass 2 needs (units, flow properties, flows, locations). */
export class ReferenceIndex {
  readonly unitGroups = new Map<string, UnitGroupInfo>();
  readonly props = new Map<string, FlowPropertyInfo>();
  readonly flows = new Map<string, FlowInfo>();
  readonly locations = new Map<string, LocationInfo>();

  private packageUnits: PackageUnits | undefined;

  constructor(private readonly categories: CategoryIndex | undefined) {}

  addUnitGroup(j: Json): void {
    const id = refId(j);
    if (id === undefined) return;
    const units = new Map<string, number>();
    let refUnit: string | undefined;
    let firstOne: string | undefined;
    for (const u of objs(j, 'units')) {
      const name = str(u, 'name');
      if (name === undefined) continue;
      const f = num(u, 'conversionFactor') ?? 1;
      units.set(name, f);
      if (flag(u, 'isRefUnit', 'referenceUnit')) refUnit ??= name;
      else if (f === 1) firstOne ??= name;
    }
    const first = units.keys().next();
    const ref = refUnit ?? firstOne ?? (first.done ? '' : first.value);
    const dflt = obj(j, 'defaultFlowProperty');
    const name = str(j, 'name') ?? id;
    const defaultProp = refId(dflt);
    this.unitGroups.set(id, {
      id,
      name,
      quantity: str(dflt, 'name') ?? name,
      refUnit: ref,
      units,
      ...(defaultProp !== undefined && { defaultProp }),
    });
  }

  addProperty(j: Json): void {
    const id = refId(j);
    if (id === undefined) return;
    const type = enumKey(j['flowPropertyType']);
    const unitGroupId = refId(obj(j, 'unitGroup'));
    this.props.set(id, {
      id,
      name: str(j, 'name') ?? id,
      ...(unitGroupId !== undefined && { unitGroupId }),
      physical: type === undefined || type === 'PHYSICALQUANTITY',
    });
  }

  addLocation(j: Json): void {
    const id = refId(j);
    const name = str(j, 'name');
    if (id === undefined || name === undefined) return;
    const code = str(j, 'code');
    this.locations.set(id, { name, ...(code !== undefined && { code }) });
  }

  /**
   * Sorts the unit groups out against the database's units; amounts in a unit whose name means
   * something else there are converted from then on (`scaleFor`).
   */
  resolveUnits(known: UnitTable | undefined): PackageUnits {
    this.packageUnits = resolvePackageUnits(this.unitGroups.values(), known);
    return this.packageUnits;
  }

  /** Whether the group measuring a quantity does so by a physical flow property. */
  hasDimension(quantity: string): boolean {
    const g = [...this.unitGroups.values()].find((u) => u.quantity === quantity);
    return this.props.get(g?.defaultProp ?? '')?.physical ?? true;
  }

  /** Reads a flow entity into a `FlowInfo` and stores it. */
  addFlow(j: Json): FlowInfo | undefined {
    const id = refId(j);
    if (id === undefined) return undefined;
    const factors = new Map<string, number>();
    let refProp: string | undefined;
    let firstProp: string | undefined;
    for (const f of objs(j, 'flowProperties')) {
      const pid = refId(obj(f, 'flowProperty'));
      if (pid === undefined) continue;
      factors.set(pid, num(f, 'conversionFactor') ?? 1);
      firstProp ??= pid;
      if (flag(f, 'isRefFlowProperty', 'referenceFlowProperty')) refProp ??= pid;
    }
    refProp ??= firstProp;
    const info: FlowInfo = {
      id,
      name: str(j, 'name') ?? id,
      kind: flowKind(j['flowType']),
      category: categoryPathOf(j, this.categories),
      refUnit: this.refUnitOf(refProp) ?? '',
      ...(refProp !== undefined && { refProp }),
      factors,
      ...optional('cas', str(j, 'cas')),
      ...optional('formula', str(j, 'formula')),
      synonyms: (str(j, 'synonyms') ?? '')
        .split(/[;|]/)
        .map((s) => s.trim())
        .filter((s) => s !== ''),
    };
    this.flows.set(id, info);
    return info;
  }

  private refUnitOf(propId: string | undefined): string | undefined {
    if (propId === undefined) return undefined;
    const gid = this.props.get(propId)?.unitGroupId;
    const g = gid === undefined ? undefined : this.unitGroups.get(gid);
    return g?.refUnit;
  }

  /**
   * The flow of a reference (`exchange.flow`, `impactFactor.flow`): the indexed flow, or what the
   * reference itself says (name, category, flow type, `refUnit`) when the package lacks the flow.
   */
  flowOf(ref: Json | undefined): FlowInfo | undefined {
    if (!ref) return undefined;
    const id = refId(ref);
    if (id === undefined) return undefined;
    const known = this.flows.get(id);
    if (known) return known;
    return {
      id,
      name: str(ref, 'name') ?? id,
      kind: flowKind(ref['flowType']),
      category: categoryPathOf(ref, this.categories),
      refUnit: str(ref, 'refUnit') ?? '',
      factors: new Map(),
      synonyms: [],
    };
  }

  /**
   * The unit and the multiplier that express an amount given in `unitName` of flow property
   * `propId` in the flow's reference property and its reference unit. Amounts in another unit of
   * the reference property keep their unit (the unit table converts them): `scale` is 1.
   * `FlowPropertyFactor.conversionFactor` is the amount of that property per one reference
   * unit, so an amount in property units is divided by it. A unit whose name means something else
   * in the database is replaced by its substitute (`resolveUnits`). `converted` is false when the
   * conversion to the reference property is impossible: the amount stays in its own, and the
   * caller reports it.
   */
  scaleFor(
    flow: FlowInfo | undefined,
    propId: string | undefined,
    unitName: string | undefined,
  ): { unit: string; scale: number; converted: boolean } {
    const written = unitName ?? flow?.refUnit ?? '';
    const stored = (prop: string | undefined, unit: string, scale: number) => {
      const gid = prop === undefined ? undefined : this.props.get(prop)?.unitGroupId;
      const s = this.packageUnits?.substitute(gid, unit);
      return s
        ? { unit: s.unit, scale: scale * s.factor, converted: true }
        : { unit, scale, converted: true };
    };
    if (!flow || propId === undefined || propId === flow.refProp) {
      return stored(propId ?? flow?.refProp, written, 1);
    }
    const unit = written;
    const gid = this.props.get(propId)?.unitGroupId;
    const group = gid === undefined ? undefined : this.unitGroups.get(gid);
    const uf = group?.units.get(unit);
    const pf = flow.factors.get(propId);
    if (uf === undefined || pf === undefined || pf === 0 || flow.refUnit === '') {
      // The amount stays in the exchange's own property; only a clashing name is replaced.
      return { ...stored(propId, unit, 1), converted: false };
    }
    return stored(flow.refProp, flow.refUnit, uf / pf);
  }
}
