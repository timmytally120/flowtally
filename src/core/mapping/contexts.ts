import { parseCompartment, UNSPECIFIED, type Compartment } from '../model/compartments';

/**
 * The context crosswalk: how each flow list writes an elementary flow's compartment, mapped onto
 * the app's canonical compartments. The sub-compartment keeps the list's own
 * wording; `nativeSubCompartment` translates it when a matcher needs the app's own.
 *
 * Styles (examples):
 * - FEDEFL: `emission/air`, `emission/water/fresh water body`, `resource/ground` (lower case), often
 *   behind `Elementary flows/` in openLCA packages;
 * - openLCA reference flows: `Elementary flows/Emission to air/high population density`,
 *   `Elementary flows/Resource/in ground`;
 * - ILCD / EF: `Emissions/Emissions to air/Emissions to air, unspecified`,
 *   `Resources/Resources from ground/…`, `Land use/Land occupation`;
 * - ecoinvent (EcoSpold2) and EcoSpold1: `air/urban air close to ground`, `natural resource/in ground`,
 *   `resource/biotic`;
 * - openLCA's unmapped flows: `Elementary flows/Unmapped Elementary flows/Emission to air unmapped/
 *   low population density unmapped` (the reference wording with " unmapped" on each segment) and GaBi's
 *   groups below it;
 * - the app's own (`native`): `Air/low. pop.`, `Raw/in ground`, `Emissions to air/…` (any spelling of `compartments.ts`).
 */
export type ContextStyle = 'fedefl' | 'openLCA' | 'ilcd' | 'ecoinvent' | 'native';

/** The flow list name each style implies (used for `ElementaryFlow.list` and mapping rules). */
export const STYLE_LIST: Readonly<Record<ContextStyle, string>> = {
  fedefl: 'FEDEFL',
  openLCA: 'openLCA',
  ilcd: 'ILCD',
  ecoinvent: 'ecoinvent',
  native: 'Flowtally',
};

export interface ContextClass {
  /** Undefined when the context isn't recognised (e.g. FEDEFL `non-FEDEFL`, ILCD `Other elementary flows`). */
  readonly compartment?: Compartment;
  /** The list's own sub-compartment path; `(unspecified)` when none. The whole context when unknown. */
  readonly subCompartment: string;
  readonly style?: ContextStyle;
}

const ELEMENTARY_PREFIX = new Set(['elementary flows', 'elementary flow']);

function sub(segments: readonly string[]): string {
  const s = segments.join('/').trim();
  if (s === '') return UNSPECIFIED;
  const l = s.toLowerCase();
  if (l === 'unspecified' || l === UNSPECIFIED) return UNSPECIFIED;
  return s;
}

/** Compartment named by a medium word (`air`, `fresh water`, `ground` …) in an emission context. */
function emissionMedium(label: string): Compartment | undefined {
  const l = label.toLowerCase();
  if (/\bsoil\b|\bground\b/.test(l) && !/water/.test(l)) return 'soil';
  if (/water|ocean|\bsea\b|river|lake/.test(l)) return 'water';
  if (/\bair\b|stratosphere|troposphere/.test(l)) return 'air';
  return undefined;
}

/** Words that name a compartment inside GaBi's unmapped groups (`Emissions to air unmapped - Gabi`). */
function gabiCompartment(path: string): Compartment | undefined {
  const l = path.toLowerCase();
  if (/deposited|waste/.test(l)) return 'waste';
  if (/\bemission/.test(l)) {
    if (/atmosphere|\bair\b/.test(l)) return 'air';
    if (/water/.test(l)) return 'water';
    if (/\bsoil\b/.test(l)) return 'soil';
    return undefined;
  }
  if (/resource|energy carriers|crude oil|hard coal|lignite|natural gas|peat|uranium/.test(l)) {
    return 'raw';
  }
  return undefined;
}

const UNMAPPED_OTHER: Readonly<Record<string, Compartment>> = {
  'final-waste-flow': 'waste',
  'non-material': 'non-material',
};

/**
 * openLCA's `Unmapped Elementary flows/<compartment> unmapped/<sub-compartment> unmapped`: the
 * flows no reference list covers keep the reference wording with " unmapped" appended to each
 * segment. Remove the suffix and read the rest as the reference style; GaBi's own groups are
 * placed by the words they use. Undefined when no compartment is named (`others unmapped`).
 */
function classifyUnmapped(segs: readonly string[], hint?: ContextStyle): ContextClass | undefined {
  const clean = segs
    .map((s) =>
      s
        .replace(/\s*\bunmapped\b/gi, '')
        .replace(/\s*-\s*gabi\b/gi, '')
        .trim(),
    )
    .filter((s) => s !== '');
  const first = clean[0];
  if (first === undefined) return undefined;
  const style: ContextStyle = hint ?? 'openLCA';
  if (first.toLowerCase() === 'gabi flows') {
    const compartment = gabiCompartment(clean.join(' '));
    return compartment && { compartment, subCompartment: UNSPECIFIED, style };
  }
  const other = UNMAPPED_OTHER[first.toLowerCase()];
  if (other) return { compartment: other, subCompartment: sub(clean.slice(1)), style };
  const c = classifyContext(clean, hint);
  return c.compartment ? { ...c, style } : undefined;
}

/**
 * Classifies a published context (a `/`-joined path or its segments). `hint` names the style when
 * the caller knows it (EcoSpold importers pass `ecoinvent`); otherwise the style is inferred.
 */
export function classifyContext(
  context: string | readonly string[],
  hint?: ContextStyle,
): ContextClass {
  const raw = (typeof context === 'string' ? context.split('/') : context)
    .map((s) => s.trim())
    .filter((s) => s !== '');
  const segs = raw.length > 0 && ELEMENTARY_PREFIX.has(raw[0]!.toLowerCase()) ? raw.slice(1) : raw;
  const unknown: ContextClass = { subCompartment: raw.join('/') || UNSPECIFIED };
  const s0 = segs[0];
  if (s0 === undefined) return unknown;
  const l0 = s0.toLowerCase();
  const rest = segs.slice(1);
  if (l0 === 'unmapped elementary flows') {
    return classifyUnmapped(rest, hint) ?? { ...unknown, ...(hint && { style: hint }) };
  }
  const withStyle = (c: Omit<ContextClass, 'style'>, style: ContextStyle): ContextClass => ({
    ...c,
    style: hint ?? style,
  });

  // FEDEFL: lower-case `emission` / `resource`, then the medium.
  // `non-FEDEFL` marks flows outside the list; the medium after it still places them.
  if (s0 === 'emission' || (s0 === 'resource' && hint !== 'ecoinvent')) {
    const tail = rest[0] !== undefined && /^non-fedefl$/i.test(rest[0]) ? rest.slice(1) : rest;
    const medium = tail[0];
    if (medium === undefined) return { ...unknown, style: 'fedefl' };
    if (s0 === 'resource')
      return withStyle({ compartment: 'raw', subCompartment: sub(tail) }, 'fedefl');
    const comp = medium === 'economic' ? 'economic' : emissionMedium(medium);
    if (!comp) return { ...unknown, style: 'fedefl' };
    return withStyle({ compartment: comp, subCompartment: sub(tail.slice(1)) }, 'fedefl');
  }

  // ILCD / EF: `Emissions/Emissions to air/<sub>`, `Resources/…`, `Land use/…`.
  if (l0 === 'emissions') {
    const medium = rest[0];
    const comp = medium === undefined ? undefined : emissionMedium(medium);
    if (!comp) return { ...unknown, style: 'ilcd' };
    const leaf = rest.slice(1);
    const unspecified = leaf.length === 0 || /,\s*unspecified$/i.test(leaf.join('/'));
    return withStyle(
      { compartment: comp, subCompartment: unspecified ? UNSPECIFIED : sub(leaf) },
      'ilcd',
    );
  }
  if (l0 === 'resources' && rest.length > 0 && /^resources from/i.test(rest[0]!)) {
    return withStyle({ compartment: 'raw', subCompartment: sub(rest) }, 'ilcd');
  }
  if (l0 === 'land use') {
    return withStyle({ compartment: 'raw', subCompartment: sub(segs) }, 'ilcd');
  }
  if (l0 === 'other elementary flows') return { ...unknown, style: 'ilcd' };

  // openLCA reference flows: `Emission to air/<sub>`, `Resource/<sub>`.
  const olca = /^emission to (air|water|soil)$/.exec(l0);
  if (olca) {
    const comp: Compartment = olca[1] === 'air' ? 'air' : olca[1] === 'water' ? 'water' : 'soil';
    return withStyle({ compartment: comp, subCompartment: sub(rest) }, 'openLCA');
  }
  if (s0 === 'Resource') {
    return withStyle({ compartment: 'raw', subCompartment: sub(rest) }, 'openLCA');
  }
  const olcaOther: Readonly<Record<string, Compartment>> = {
    'immaterial emission': 'non-material',
    economic: 'economic',
    'economic factor': 'economic',
    social: 'social',
  };
  const other = olcaOther[l0];
  if (other) return withStyle({ compartment: other, subCompartment: sub(rest) }, 'openLCA');
  if (l0 === 'inventory indicator' && rest[0]?.toLowerCase() === 'waste') {
    return withStyle({ compartment: 'waste', subCompartment: sub(rest.slice(1)) }, 'openLCA');
  }

  // ecoinvent and EcoSpold1: lower-case `air` / `water` / `soil` / `natural resource` / `resource`.
  if (l0 === 'natural resource' || (l0 === 'resource' && hint === 'ecoinvent')) {
    return withStyle({ compartment: 'raw', subCompartment: sub(rest) }, 'ecoinvent');
  }
  if (s0 === 'air' || s0 === 'water' || s0 === 'soil') {
    return withStyle({ compartment: s0, subCompartment: sub(rest) }, 'ecoinvent');
  }

  // The app's own: any spelling of a compartment.
  const sp = parseCompartment(s0);
  if (sp) return withStyle({ compartment: sp, subCompartment: sub(rest) }, 'native');

  return hint ? { ...unknown, style: hint } : unknown;
}

/**
 * The app's own sub-compartment for another list's wording, when there is a clear equivalent.
 * Only used to propose mappings; `(unspecified)` maps to itself.
 */
const NATIVE_SUB: ReadonlyMap<string, string> = new Map([
  // air
  ['high population density', 'high. pop.'],
  ['urban air close to ground', 'high. pop.'],
  ['emissions to urban air close to ground', 'high. pop.'],
  ['troposphere/urban', 'high. pop.'],
  ['low population density', 'low. pop.'],
  ['non-urban air or from high stacks', 'low. pop.'],
  ['emissions to non-urban air or from high stacks', 'low. pop.'],
  ['troposphere/rural', 'low. pop.'],
  ['low population density, long-term', 'low. pop., long-term'],
  ['emissions to air, unspecified (long-term)', 'low. pop., long-term'],
  ['lower stratosphere + upper troposphere', 'stratosphere + troposphere'],
  ['emissions to lower stratosphere and upper troposphere', 'stratosphere + troposphere'],
  ['stratosphere', 'stratosphere'],
  ['indoor', 'indoor'],
  // water
  ['ground water', 'groundwater'],
  ['ground-', 'groundwater'],
  ['groundwater', 'groundwater'],
  ['ground water, long-term', 'groundwater, long-term'],
  ['ground-, long-term', 'groundwater, long-term'],
  ['ocean', 'ocean'],
  ['sea water', 'ocean'],
  ['emissions to sea water', 'ocean'],
  ['saline water body/ocean', 'ocean'],
  ['river', 'river'],
  ['surface water', 'river'],
  ['fresh water', 'river'],
  ['emissions to fresh water', 'river'],
  ['fresh water body', 'river'],
  ['lake', 'lake'],
  ['river, long-term', 'river, long-term'],
  ['fossil-', 'fossilwater'],
  ['fossilwater', 'fossilwater'],
  // soil
  ['agricultural', 'agricultural'],
  ['emissions to agricultural soil', 'agricultural'],
  ['forestry', 'forestry'],
  ['industrial', 'industrial'],
  ['emissions to non-agricultural soil', 'industrial'],
  // raw
  ['in ground', 'in ground'],
  ['ground', 'in ground'],
  ['resources from ground', 'in ground'],
  ['fossil well', 'in ground'],
  ['in water', 'in water'],
  ['water', 'in water'],
  ['resources from water', 'in water'],
  ['in air', 'in air'],
  ['air', 'in air'],
  ['resources from air', 'in air'],
  ['biotic', 'biotic'],
  ['resources from biosphere', 'biotic'],
  ['land', 'land'],
  ['land use', 'land'],
]);

export function nativeSubCompartment(native: string): string | undefined {
  const l = native.trim().toLowerCase();
  if (l === '' || l === 'unspecified' || l === UNSPECIFIED) return UNSPECIFIED;
  const direct = NATIVE_SUB.get(l);
  if (direct !== undefined) return direct;
  // ILCD and FEDEFL resource paths: try the first segment (`Resources from ground/…`, `ground/…`).
  const first = l.split('/')[0]!;
  const byFirst = NATIVE_SUB.get(first);
  if (byFirst !== undefined) return byFirst;
  if (first.startsWith('land use')) return 'land';
  const last = l.split('/').pop()!;
  return NATIVE_SUB.get(last);
}
