import type { MethodFactorRow, MethodInfo, MethodSummary } from '../../../shared/dto';

export interface MethodGroup {
  library: string;
  methods: MethodSummary[];
}

/** Methods matching `filter` (name, category or library, case-insensitive), grouped by library, both sorted by name. */
export function groupMethods(list: readonly MethodSummary[], filter: string): MethodGroup[] {
  const needle = filter.trim().toLowerCase();
  const groups = new Map<string, MethodSummary[]>();
  for (const m of list) {
    const hay = `${m.name} ${m.category ?? ''} ${m.library}`.toLowerCase();
    if (needle && !hay.includes(needle)) continue;
    const g = groups.get(m.library);
    if (g) g.push(m);
    else groups.set(m.library, [m]);
  }
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([library, methods]) => ({
      library,
      methods: methods.sort((a, b) => a.name.localeCompare(b.name)),
    }));
}

/** The processing steps a method defines, in calculation order. */
export function methodSteps(m: MethodInfo): { label: string; used: boolean }[] {
  return [
    { label: 'Damage assessment', used: m.useDamage },
    { label: 'Normalisation', used: m.useNormalization },
    { label: 'Weighting', used: m.useWeighting },
    { label: 'Single score', used: m.useAddition },
  ];
}

/**
 * Factors whose substance, CAS number, compartment, sub-compartment or location contain every word
 * of `text` (case-insensitive), in their stored order.
 */
export function filterFactors(rows: readonly MethodFactorRow[], text: string): MethodFactorRow[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...rows];
  return rows.filter((r) => {
    const hay =
      `${r.substance} ${r.cas ?? ''} ${r.compartment} ${r.subCompartment} ${r.location ?? ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
