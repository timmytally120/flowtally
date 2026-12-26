import {
  CATEGORY_TYPES,
  COMPARTMENTS,
  COMPARTMENT_SPELLINGS,
  type TechnosphereSection,
} from '../../model';
import {
  columnLetters,
  type ListValidation,
  type SheetSpec,
  type WorkbookSpec,
} from '../xlsx/writer';

/**
 * The flowtally Excel templates. Sheet and column names are the contract: the
 * generator (`scripts/make-templates.ts`) and the importers both read them from here.
 */

export interface ColumnDef {
  readonly name: string;
  /** A missing required column is a `bad-header` error. */
  readonly required?: boolean;
  /** The drop-down list (a `ListDef.name`) offered for the column. */
  readonly list?: string;
}

export interface SheetDef {
  readonly name: string;
  readonly columns: readonly ColumnDef[];
}

export interface ListDef {
  readonly name: string;
  readonly values: readonly string[];
}

export const LISTS_SHEET = 'Lists';
/** Drop-downs cover rows 2 to this row. */
export const VALIDATION_LAST_ROW = 1000;

/** The technosphere section labels in the template, in drop-down order. */
export const TECHNOSPHERE_SECTION_LABELS: readonly {
  readonly label: string;
  readonly section: TechnosphereSection;
}[] = [
  { label: 'Materials/fuels', section: 'materialsFuels' },
  { label: 'Electricity/heat', section: 'electricityHeat' },
  { label: 'Avoided products', section: 'avoidedProducts' },
  { label: 'Waste to treatment', section: 'wasteToTreatment' },
];

export const LISTS: readonly ListDef[] = [
  { name: 'Category types', values: CATEGORY_TYPES },
  { name: 'Process types', values: ['Unit process', 'System'] },
  { name: 'Yes/No', values: ['Yes', 'No'] },
  { name: 'Technosphere sections', values: TECHNOSPHERE_SECTION_LABELS.map((s) => s.label) },
  { name: 'Compartments', values: COMPARTMENTS.map((c) => COMPARTMENT_SPELLINGS[c].short) },
  { name: 'Distributions', values: ['Undefined', 'Lognormal', 'Normal', 'Triangle', 'Uniform'] },
  { name: 'Parameter scopes', values: ['Database', 'Project', 'Process'] },
  { name: 'Parameter kinds', values: ['Input', 'Calculated'] },
  { name: 'NW levels', values: ['Damage', 'Impact'] },
];

const col = (name: string, required = false, list?: string): ColumnDef => ({
  name,
  ...(required && { required }),
  ...(list !== undefined && { list }),
});

const UNCERTAINTY = [
  col('Distribution', false, 'Distributions'),
  col('SD²'),
  col('Min'),
  col('Max'),
];

/** The process template. */
export const PROCESS_SHEETS = {
  processes: {
    name: 'Processes',
    columns: [
      col('Process', true),
      col('Category type', true, 'Category types'),
      col('Type', true, 'Process types'),
      col('Geography'),
      col('Infrastructure', false, 'Yes/No'),
      col('Status'),
      col('Comment'),
    ],
  },
  products: {
    name: 'Products',
    columns: [
      col('Process', true),
      col('Product name', true),
      col('Amount', true),
      col('Unit', true),
      col('Allocation %'),
      col('Waste type'),
      col('Category'),
      col('Comment'),
    ],
  },
  technosphere: {
    name: 'Technosphere',
    columns: [
      col('Process', true),
      col('Section', true, 'Technosphere sections'),
      col('Provider product name', true),
      col('Amount', true),
      col('Unit', true),
      ...UNCERTAINTY,
      col('Comment'),
    ],
  },
  elementary: {
    name: 'Elementary',
    columns: [
      col('Process', true),
      col('Compartment', true, 'Compartments'),
      col('Sub-compartment'),
      col('Substance', true),
      col('CAS'),
      col('Amount', true),
      col('Unit', true),
      ...UNCERTAINTY,
      col('Comment'),
    ],
  },
  parameters: {
    name: 'Parameters',
    columns: [
      col('Scope', true, 'Parameter scopes'),
      col('Process'),
      col('Kind', true, 'Parameter kinds'),
      col('Name', true),
      col('Value or expression', true),
      ...UNCERTAINTY,
      col('Hidden', false, 'Yes/No'),
      col('Comment'),
    ],
  },
} as const satisfies Record<string, SheetDef>;

/** The characterisation-factor table template. */
export const CF_SHEETS = {
  method: {
    name: 'Method',
    columns: [
      col('Name', true),
      col('Version'),
      col('Comment'),
      col('Use damage assessment', false, 'Yes/No'),
      col('Use normalization', false, 'Yes/No'),
      col('Use weighting', false, 'Yes/No'),
      col('Use addition', false, 'Yes/No'),
      col('Weighting unit'),
    ],
  },
  impactCategories: {
    name: 'Impact categories',
    columns: [col('Impact category', true), col('Unit', true)],
  },
  factors: {
    name: 'Factors',
    columns: [
      col('Impact category', true),
      col('Compartment', true, 'Compartments'),
      col('Sub-compartment'),
      col('Substance', true),
      col('CAS'),
      col('Factor', true),
      col('Unit (per)', true),
    ],
  },
  damageCategories: {
    name: 'Damage categories',
    columns: [
      col('Damage category', true),
      col('Unit', true),
      col('Impact category', true),
      col('Factor', true),
    ],
  },
  nwSets: {
    name: 'NW sets',
    columns: [
      col('Set name', true),
      col('Level', true, 'NW levels'),
      col('Category', true),
      col('Normalization multiplier'),
      col('Weighting factor'),
    ],
  },
} as const satisfies Record<string, SheetDef>;

export type TemplateKind = 'process' | 'cf';

function listRange(listIndex: number): string {
  const list = LISTS[listIndex];
  if (!list) throw new Error(`Unknown list index ${listIndex}`);
  const letter = columnLetters(listIndex);
  return `${LISTS_SHEET}!$${letter}$2:$${letter}$${list.values.length + 1}`;
}

function sheetSpec(def: SheetDef): SheetSpec {
  const validations: ListValidation[] = [];
  def.columns.forEach((c, i) => {
    if (c.list === undefined) return;
    const idx = LISTS.findIndex((l) => l.name === c.list);
    if (idx < 0) throw new Error(`Column "${c.name}" names an unknown list "${c.list}"`);
    const letter = columnLetters(i);
    validations.push({
      sqref: `${letter}2:${letter}${VALIDATION_LAST_ROW}`,
      formula: listRange(idx),
    });
  });
  return {
    name: def.name,
    rows: [def.columns.map((c) => c.name)],
    boldHeader: true,
    freezeHeader: true,
    columnWidths: def.columns.map((c) => Math.max(14, c.name.length + 4)),
    validations,
  };
}

/** The hidden `Lists` sheet: one column per list, name in row 1, values below. */
function listsSheet(): SheetSpec {
  const height = Math.max(...LISTS.map((l) => l.values.length));
  const rows: (string | null)[][] = [LISTS.map((l) => l.name)];
  for (let r = 0; r < height; r++) rows.push(LISTS.map((l) => l.values[r] ?? null));
  return {
    name: LISTS_SHEET,
    hidden: true,
    rows,
    boldHeader: true,
    columnWidths: LISTS.map((l) => Math.max(14, l.name.length + 4)),
  };
}

/**
 * The blank template workbook: header rows only, bold and frozen, drop-downs on rows 2 to 1000,
 * and the hidden `Lists` sheet.
 */
export function buildTemplateWorkbook(kind: TemplateKind): WorkbookSpec {
  const defs: readonly SheetDef[] =
    kind === 'process' ? Object.values(PROCESS_SHEETS) : Object.values(CF_SHEETS);
  return {
    sheets: [...defs.map(sheetSpec), listsSheet()],
  };
}

/** File names under `resources/templates/`. */
export const TEMPLATE_FILES: Readonly<Record<TemplateKind, string>> = {
  process: 'process-template.xlsx',
  cf: 'cf-table-template.xlsx',
};
