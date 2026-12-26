import {
  CATEGORY_TYPES,
  type CalculatedParameter,
  type Compartment,
  type DocumentRef,
  type ElementaryExchange,
  type ElementarySection,
  type InputParameter,
  type ParameterScope,
  type Process,
  type ProductOutput,
  type TechnosphereExchange,
  type TechnosphereSection,
  type WasteFraction,
  type WasteOutput,
} from '../../../core/model';
import { UNSPECIFIED } from '../../../core/model/compartments';

export { CATEGORY_TYPES, UNSPECIFIED };

export const TECHNOSPHERE_SECTIONS: readonly {
  key: TechnosphereSection;
  title: string;
}[] = [
  { key: 'avoidedProducts', title: 'Avoided products' },
  { key: 'materialsFuels', title: 'Materials and fuels' },
  { key: 'electricityHeat', title: 'Electricity and heat' },
  { key: 'wasteToTreatment', title: 'Waste to treatment' },
];

export const ELEMENTARY_SECTIONS: readonly { key: ElementarySection; title: string }[] = [
  { key: 'resources', title: 'Resources' },
  { key: 'emissionsToAir', title: 'Emissions to air' },
  { key: 'emissionsToWater', title: 'Emissions to water' },
  { key: 'emissionsToSoil', title: 'Emissions to soil' },
  { key: 'finalWasteFlows', title: 'Final waste flows' },
  { key: 'nonMaterialEmissions', title: 'Non-material emissions' },
  { key: 'socialIssues', title: 'Social issues' },
  { key: 'economicIssues', title: 'Economic issues' },
];

/** A few common sub-compartments per compartment; the field itself is free text. */
export const SUBCOMPARTMENT_SUGGESTIONS: Readonly<Record<Compartment, readonly string[]>> = {
  raw: [UNSPECIFIED, 'biotic', 'in air', 'in ground', 'in water', 'land'],
  air: [
    UNSPECIFIED,
    'low. pop.',
    'high. pop.',
    'low. pop., long-term',
    'indoor',
    'stratosphere + troposphere',
  ],
  water: [UNSPECIFIED, 'river', 'lake', 'ocean', 'groundwater', 'groundwater, long-term'],
  soil: [UNSPECIFIED, 'agricultural', 'forestry', 'industrial', 'urban, non industrial'],
  waste: [UNSPECIFIED],
  'non-material': [UNSPECIFIED],
  social: [UNSPECIFIED],
  economic: [UNSPECIFIED],
};

/** Labels offered when adding a documentation entry. */
export const METADATA_SUGGESTIONS: readonly string[] = [
  'Status',
  'Time period',
  'Geography',
  'Technology',
  'Representativeness',
  'Cut off rules',
  'Capital goods',
  'Boundary with nature',
  'Boundary with technosphere',
  'Date',
  'Record',
  'Generator',
  'Collection method',
  'Data treatment',
  'Verification',
  'Comment',
  'Allocation rules',
  'System description',
];

export function isWasteCategoryType(categoryType: string): boolean {
  return categoryType === 'Waste treatment' || categoryType === 'Waste scenario';
}

export const isWasteScenario = (categoryType: string): boolean => categoryType === 'Waste scenario';

export function blankProduct(): ProductOutput {
  return {
    name: '',
    amount: 1,
    unit: 'kg',
    allocation: 100,
    wasteType: 'not defined',
    category: '',
  };
}

export function blankWasteOutput(categoryType: string): WasteOutput {
  return {
    kind: categoryType === 'Waste scenario' ? 'scenario' : 'treatment',
    name: '',
    amount: 1,
    unit: 'kg',
    wasteType: 'not defined',
    category: '',
  };
}

export function blankProcess(): Process {
  return {
    kind: 'unit',
    categoryType: 'Material',
    name: '',
    infrastructure: false,
    metadata: {},
    externalDocuments: [],
    literatureReferences: [],
    products: [blankProduct()],
    technosphere: [],
    elementary: [],
    wasteFractions: [],
    parameters: [],
  };
}

export function blankTechnosphere(section: TechnosphereSection): TechnosphereExchange {
  return { section, name: '', amount: 1, unit: 'kg' };
}

export function blankElementary(section: ElementarySection): ElementaryExchange {
  return { section, substance: '', subCompartment: UNSPECIFIED, amount: 0, unit: 'kg' };
}

export function blankWasteFraction(section: WasteFraction['section']): WasteFraction {
  return {
    section,
    destination: '',
    ...(section === 'separatedWaste' && { wasteType: '' }),
    percentage: 0,
  };
}

export const blankDocRef = (): DocumentRef => ({ name: '' });

export function blankInputParameter(scope: ParameterScope): InputParameter {
  return { kind: 'input', scope, name: '', value: 0, hidden: false };
}

export function blankCalculatedParameter(scope: ParameterScope): CalculatedParameter {
  return { kind: 'calculated', scope, name: '', expression: '' };
}

/** The next unused documentation label (a suggestion if free, else `Entry N`). */
export function nextMetadataKey(existing: Readonly<Record<string, string>>): string {
  const taken = new Set(Object.keys(existing).map((k) => k.toLowerCase()));
  const free = METADATA_SUGGESTIONS.find((k) => !taken.has(k.toLowerCase()));
  if (free) return free;
  let n = 1;
  while (taken.has(`entry ${n}`)) n++;
  return `Entry ${n}`;
}

/** Applies a new category type, moving between a product and a waste output as needed. */
export function withCategoryType(p: Process, categoryType: string): Process {
  if (categoryType === p.categoryType) return p;
  const waste = isWasteCategoryType(categoryType);
  const wasWaste = isWasteCategoryType(p.categoryType);
  const { wasteOutput, ...rest } = { ...p, categoryType };
  const fractions = isWasteScenario(categoryType) ? p.wasteFractions : [];
  if (waste) {
    if (wasWaste && wasteOutput) {
      return {
        ...rest,
        wasteOutput: { ...wasteOutput, kind: blankWasteOutput(categoryType).kind },
        wasteFractions: fractions,
      };
    }
    const first = p.products[0];
    const out: WasteOutput = first
      ? {
          ...blankWasteOutput(categoryType),
          name: first.name,
          amount: first.amount,
          unit: first.unit,
          wasteType: first.wasteType,
          category: first.category,
        }
      : blankWasteOutput(categoryType);
    return { ...rest, products: [], wasteOutput: out, wasteFractions: fractions };
  }
  if (wasWaste) {
    const product: ProductOutput = wasteOutput
      ? {
          ...blankProduct(),
          name: wasteOutput.name,
          amount: wasteOutput.amount,
          unit: wasteOutput.unit,
          wasteType: wasteOutput.wasteType,
          category: wasteOutput.category,
        }
      : blankProduct();
    return {
      ...rest,
      products: rest.products.length > 0 ? rest.products : [product],
      wasteFractions: [],
    };
  }
  return { ...rest, wasteFractions: fractions };
}

export function replaceAt<T>(list: readonly T[], index: number, patch: Partial<T>): T[] {
  return list.map((item, i) => (i === index ? { ...item, ...patch } : item));
}

export function removeAt<T>(list: readonly T[], index: number): T[] {
  return list.filter((_, i) => i !== index);
}

/** Swaps row `index` with the nearest row before/after it that `sameGroup` accepts. */
export function moveWithin<T>(
  list: readonly T[],
  index: number,
  dir: -1 | 1,
  sameGroup: (row: T) => boolean,
): T[] {
  let j = index + dir;
  while (j >= 0 && j < list.length && !sameGroup(list[j]!)) j += dir;
  if (j < 0 || j >= list.length) return list.slice();
  const next = list.slice();
  [next[index], next[j]] = [next[j]!, next[index]!];
  return next;
}

/** Merges `patch` into a row, dropping keys whose patched value is undefined. */
export function patchRow<T extends object>(row: T, patch: Record<string, unknown>): T {
  const next: Record<string, unknown> = { ...row, ...patch };
  for (const k of Object.keys(patch)) if (next[k] === undefined) delete next[k];
  return next as T;
}

/** Rows move only among rows of the same group: a section, or a parameter's scope and kind. */
export function groupOf(row: object): string {
  const r = row as { section?: string; scope?: string; kind?: string };
  return r.section ?? (r.scope !== undefined ? `${r.scope}:${r.kind ?? ''}` : '');
}
