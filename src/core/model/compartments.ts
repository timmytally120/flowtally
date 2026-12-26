/** Canonical compartments of elementary flows. */
export const COMPARTMENTS = [
  'raw',
  'air',
  'water',
  'soil',
  'waste',
  'non-material',
  'social',
  'economic',
] as const;
export type Compartment = (typeof COMPARTMENTS)[number];

/** Explicit sub-compartment value for "none given"; never stored as null. */
export const UNSPECIFIED = '(unspecified)';

/** The spellings of each compartment: process section, substance block, method/result short name. */
export const COMPARTMENT_SPELLINGS: Readonly<
  Record<Compartment, { section: string; substanceBlock: string; short: string }>
> = {
  raw: { section: 'Resources', substanceBlock: 'Raw materials', short: 'Raw' },
  air: { section: 'Emissions to air', substanceBlock: 'Airborne emissions', short: 'Air' },
  water: { section: 'Emissions to water', substanceBlock: 'Waterborne emissions', short: 'Water' },
  soil: { section: 'Emissions to soil', substanceBlock: 'Emissions to soil', short: 'Soil' },
  waste: { section: 'Final waste flows', substanceBlock: 'Final waste flows', short: 'Waste' },
  'non-material': {
    section: 'Non material emissions',
    substanceBlock: 'Non material emissions',
    short: 'Non mat.',
  },
  social: { section: 'Social issues', substanceBlock: 'Social issues', short: 'Social issues' },
  economic: {
    section: 'Economic issues',
    substanceBlock: 'Economic issues',
    short: 'Economic issues',
  },
};

const BY_SPELLING = new Map<string, Compartment>();
for (const c of COMPARTMENTS) {
  const s = COMPARTMENT_SPELLINGS[c];
  for (const label of [s.section, s.substanceBlock, s.short])
    BY_SPELLING.set(label.toLowerCase(), c);
}

/** Any spelling of a compartment, case-insensitive and trimmed; undefined if unknown. */
export function parseCompartment(label: string): Compartment | undefined {
  return BY_SPELLING.get(label.trim().toLowerCase());
}

/** A blank sub-compartment means `(unspecified)`. */
export function normalizeSubCompartment(label: string | undefined): string {
  const t = (label ?? '').trim();
  return t === '' ? UNSPECIFIED : t;
}
