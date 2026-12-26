import {
  COMPARTMENT_SPELLINGS,
  SECTION_COMPARTMENT,
  type CharacterizationFactor,
  type Compartment,
  type ElementaryExchange,
  type ElementaryFlow,
} from '../model';
import { classifyContext, STYLE_LIST } from './contexts';

/** The list name of the app's own substances (those without a published flow list). */
export const NATIVE_LIST = 'Flowtally';
/** The list FEDEFL rules map into, and the hub of rule chains. */
export const FEDEFL_LIST = 'FEDEFL';
/** Flows whose context style isn't recognised. */
export const UNKNOWN_LIST = 'unknown';

/**
 * One elementary flow as the matcher and the rules see it: which list it belongs to, its name,
 * UUID and context in that list's own wording, and the canonical compartment.
 */
export interface FlowDescriptor {
  readonly list: string;
  readonly name: string;
  readonly uuid?: string;
  /** The list's own context: `Air/low. pop.` in the app's own list, `Elementary flows/emission/air` for USLCI. */
  readonly context: string;
  readonly compartment?: Compartment;
  readonly subCompartment: string;
  /** The unit amounts are written in. */
  readonly unit: string;
  readonly cas?: string;
  readonly synonyms?: readonly string[];
}

/** The mapping context of the app's own list: the short compartment name and the sub-compartment. */
export function nativeContext(compartment: Compartment, subCompartment: string): string {
  return `${COMPARTMENT_SPELLINGS[compartment].short}/${subCompartment}`;
}

function listOf(context: string, flow: ElementaryFlow | undefined): string {
  if (flow?.list !== undefined) return flow.list;
  const style = classifyContext(context).style;
  return style ? STYLE_LIST[style] : UNKNOWN_LIST;
}

function describe(
  name: string,
  compartment: Compartment | undefined,
  subCompartment: string,
  unit: string,
  ref: { uuid?: string; context?: string } | undefined,
  cas: string | undefined,
  flows: ReadonlyMap<string, ElementaryFlow> | undefined,
): FlowDescriptor {
  const context = ref?.context;
  if (context === undefined) {
    return {
      list: NATIVE_LIST,
      name,
      ...(compartment && { compartment }),
      context: compartment ? nativeContext(compartment, subCompartment) : subCompartment,
      subCompartment,
      unit,
      ...(cas !== undefined && { cas }),
    };
  }
  const flow = ref?.uuid === undefined ? undefined : flows?.get(ref.uuid);
  const known = classifyContext(context).compartment;
  return {
    list: listOf(context, flow),
    name,
    ...(ref?.uuid !== undefined && { uuid: ref.uuid }),
    context,
    // An unknown context was stored as non-material; don't pretend that is its compartment.
    ...(known !== undefined && compartment !== undefined && { compartment }),
    subCompartment,
    unit,
    ...((cas ?? flow?.cas) !== undefined && { cas: (cas ?? flow?.cas)! }),
    ...(flow && flow.synonyms.length > 0 && { synonyms: flow.synonyms }),
  };
}

export function describeExchange(
  ex: ElementaryExchange,
  flows?: ReadonlyMap<string, ElementaryFlow>,
): FlowDescriptor {
  return describe(
    ex.substance,
    SECTION_COMPARTMENT[ex.section],
    ex.subCompartment,
    ex.unit,
    ex.flow,
    undefined,
    flows,
  );
}

export function describeCf(
  cf: CharacterizationFactor,
  flows?: ReadonlyMap<string, ElementaryFlow>,
): FlowDescriptor {
  return describe(cf.substance, cf.compartment, cf.subCompartment, cf.unit, cf.flow, cf.cas, flows);
}

export function describeFlow(f: ElementaryFlow): FlowDescriptor {
  return {
    list: f.list ?? listOf(f.context, undefined),
    name: f.name,
    uuid: f.uuid,
    context: f.context,
    ...(f.compartment && { compartment: f.compartment }),
    subCompartment: f.subCompartment,
    unit: f.unit,
    ...(f.cas !== undefined && { cas: f.cas }),
    ...(f.synonyms.length > 0 && { synonyms: f.synonyms }),
  };
}

/** Identity of a descriptor: list, UUID, then name and context (case-insensitive). */
export function descriptorKey(d: FlowDescriptor): string {
  return [d.list, d.uuid ?? '', d.name.trim().toLowerCase(), d.context.trim().toLowerCase()].join(
    '\t',
  );
}
