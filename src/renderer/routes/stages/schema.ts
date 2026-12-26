import type { ProductStage, StageLine, StageSection, StageType } from '../../../core/model';
import type { ProductFilter } from '../../../shared/dto';
import {
  checkAmount,
  nameSet,
  union,
  validateParameterList,
  type NameSet,
} from '../process/validate';

/** What a line of a section names; drives the placeholder text. */
export type LineTarget =
  'product' | 'assembly' | 'scenario' | 'disposal' | 'disassembly' | 'reuse' | 'lifecycle';

export interface SectionSchema {
  readonly section: StageSection;
  readonly label: string;
  readonly hint: string;
  readonly target: LineTarget;
  /**
   * `quantity`: an amount in the line's unit; `percent`: a share in %; `none`: a name only (a life
   * cycle's end of life has no amount: the scenario takes the whole assembly, B10).
   */
  readonly amountKind: 'quantity' | 'percent' | 'none';
  readonly min: number;
  readonly max: number;
  /** Sections with the same group name must together add up to 100 %. */
  readonly percentGroup?: string;
}

export interface StageTypeSchema {
  readonly type: StageType;
  readonly label: string;
  readonly summary: string;
  readonly sections: readonly SectionSchema[];
}

const many = Number.POSITIVE_INFINITY;

export const STAGE_TYPES: readonly StageType[] = [
  'assembly',
  'life cycle',
  'disposal scenario',
  'disassembly',
  'reuse',
];

export const STAGE_SCHEMAS: Readonly<Record<StageType, StageTypeSchema>> = {
  assembly: {
    type: 'assembly',
    label: 'Assembly',
    summary: 'A product built from materials, other assemblies and processes.',
    sections: [
      {
        section: 'materialsAssemblies',
        label: 'Materials and assemblies',
        hint: 'A material or another assembly, by amount.',
        target: 'product',
        amountKind: 'quantity',
        min: 0,
        max: many,
      },
      {
        section: 'processes',
        label: 'Processes',
        hint: 'A process used to make the product, by amount.',
        target: 'product',
        amountKind: 'quantity',
        min: 0,
        max: many,
      },
    ],
  },
  'life cycle': {
    type: 'life cycle',
    label: 'Life cycle',
    summary: 'An assembly with its use, end of life and further life cycles.',
    sections: [
      {
        section: 'assembly',
        label: 'Assembly',
        hint: 'The assembly this life cycle is about (exactly one).',
        target: 'assembly',
        amountKind: 'quantity',
        min: 1,
        max: 1,
      },
      {
        section: 'processes',
        label: 'Use processes',
        hint: 'Processes that happen while the product is used.',
        target: 'product',
        amountKind: 'quantity',
        min: 0,
        max: many,
      },
      {
        section: 'wasteOrDisposalScenario',
        label: 'End of life',
        hint: 'A waste scenario or a disposal scenario (at most one). It takes the whole assembly, so it has no amount.',
        target: 'scenario',
        amountKind: 'none',
        min: 0,
        max: 1,
      },
      {
        section: 'additionalLifeCycles',
        label: 'Additional life cycles',
        hint: 'Other life cycles added to this one, by amount.',
        target: 'lifecycle',
        amountKind: 'quantity',
        min: 0,
        max: many,
      },
    ],
  },
  'disposal scenario': {
    type: 'disposal scenario',
    label: 'Disposal scenario',
    summary: 'Splits a discarded assembly between waste, disassembly and reuse.',
    sections: [
      {
        section: 'referenceAssembly',
        label: 'Reference assembly',
        hint: 'The assembly this scenario disposes of (exactly one).',
        target: 'assembly',
        amountKind: 'quantity',
        min: 1,
        max: 1,
      },
      {
        section: 'wasteScenarios',
        label: 'Waste scenarios',
        hint: 'Share sent to a waste scenario.',
        target: 'scenario',
        amountKind: 'percent',
        min: 0,
        max: many,
        percentGroup: 'split',
      },
      {
        section: 'disassemblies',
        label: 'Disassemblies',
        hint: 'Share sent to a disassembly.',
        target: 'disassembly',
        amountKind: 'percent',
        min: 0,
        max: many,
        percentGroup: 'split',
      },
      {
        section: 'reuses',
        label: 'Reuses',
        hint: 'Share that is reused.',
        target: 'reuse',
        amountKind: 'percent',
        min: 0,
        max: many,
        percentGroup: 'split',
      },
    ],
  },
  disassembly: {
    type: 'disassembly',
    label: 'Disassembly',
    summary: 'Takes parts out of an assembly; the rest goes to waste.',
    sections: [
      {
        section: 'disposalScenarios',
        label: 'Disposal scenarios',
        hint: 'Share of the parts that goes to a disposal scenario.',
        target: 'disposal',
        amountKind: 'percent',
        min: 0,
        max: many,
      },
      {
        section: 'wasteScenarios',
        label: 'Remainder to waste scenarios',
        hint: 'Share of what is left, by waste scenario. Must add up to 100 %.',
        target: 'scenario',
        amountKind: 'percent',
        min: 0,
        max: many,
        percentGroup: 'remainder',
      },
    ],
  },
  reuse: {
    type: 'reuse',
    label: 'Reuse',
    summary: 'What it takes to reuse a product once.',
    sections: [
      {
        section: 'processes',
        label: 'Processes',
        hint: 'A process needed for one reuse, by amount.',
        target: 'product',
        amountKind: 'quantity',
        min: 0,
        max: many,
      },
      {
        section: 'materialsAssemblies',
        label: 'Materials and assemblies',
        hint: 'A material or assembly needed for one reuse, by amount.',
        target: 'product',
        amountKind: 'quantity',
        min: 0,
        max: many,
      },
    ],
  },
};

export const PERCENT_UNIT = '%';
export const PERCENT_TOLERANCE = 0.01;

export function sectionSchema(type: StageType, section: StageSection): SectionSchema | undefined {
  return STAGE_SCHEMAS[type].sections.find((s) => s.section === section);
}

const stagesOf = (t: StageType): ProductFilter => ({ kinds: ['stage'], stageTypes: [t] });

/** What a section's name picker suggests; a typed name is never restricted. */
export function suggestFilter(s: SectionSchema): ProductFilter {
  switch (s.target) {
    case 'product':
      return { kinds: ['product', 'stage'] };
    case 'assembly':
      return stagesOf('assembly');
    case 'scenario':
      // A life cycle's end of life is a waste scenario or a disposal scenario; the waste scenario
      // lines of disposal scenarios and disassemblies name waste scenarios only.
      return s.section === 'wasteOrDisposalScenario'
        ? { kinds: ['wasteScenario', 'stage'], stageTypes: ['disposal scenario'] }
        : { kinds: ['wasteScenario'] };
    case 'disposal':
      return stagesOf('disposal scenario');
    case 'disassembly':
      return stagesOf('disassembly');
    case 'reuse':
      return stagesOf('reuse');
    case 'lifecycle':
      return stagesOf('life cycle');
  }
}

export function isStageType(text: string | null | undefined): text is StageType {
  return STAGE_TYPES.includes(text as StageType);
}

export function blankLine(schema: SectionSchema): StageLine {
  const percent = schema.amountKind === 'percent';
  return {
    section: schema.section,
    name: '',
    amount: percent ? 0 : 1,
    // No unit for a name-only line (B10).
    unit: percent ? PERCENT_UNIT : schema.amountKind === 'none' ? '' : 'p',
  };
}

/** A new stage of `type`: one product row and the empty lines its required sections need. */
export function blankStage(type: StageType): ProductStage {
  const lines: StageLine[] = [];
  for (const s of STAGE_SCHEMAS[type].sections) {
    for (let i = 0; i < s.min; i++) lines.push(blankLine(s));
  }
  return {
    stageType: type,
    products: [{ name: '', amount: 1, unit: 'p', category: '' }],
    lines,
    parameters: [],
    unverified: false,
  };
}

/**
 * Where a field lives: `product.0.name`, `line.3.amount`, `section.assembly`, `group.split`, or
 * `parameters.2.expression` (the process editor's paths, whose parameter rows are reused).
 */
export interface FieldError {
  readonly path: string;
  readonly message: string;
  /** Warnings (percentage sums) do not stop a save; the engine uses the values as entered. */
  readonly severity: 'error' | 'warning';
}

export const fieldPath = {
  product: (i: number, field: 'name' | 'amount' | 'unit') => `product.${i}.${field}`,
  line: (i: number, field: 'name' | 'amount' | 'unit') => `line.${i}.${field}`,
  section: (section: StageSection) => `section.${section}`,
  group: (group: string) => `group.${group}`,
};

/**
 * Field paths after the stage's lines moved: `to` gives a line's new index, or `undefined` when it
 * is gone. Other paths stay as they are.
 */
export function remapLines(
  paths: ReadonlySet<string>,
  to: (index: number) => number | undefined,
): Set<string> {
  const out = new Set<string>();
  for (const path of paths) {
    const m = /^line\.(\d+)(\..+)$/.exec(path);
    const index = m ? to(Number(m[1])) : undefined;
    if (!m) out.add(path);
    else if (index !== undefined) out.add(`line.${index}${m[2]}`);
  }
  return out;
}

export interface PercentSum {
  readonly group: string;
  readonly label: string;
  /** Sum of the numeric lines; `undefined` when any line is an expression (not summed here). */
  readonly sum: number | undefined;
  readonly lineCount: number;
  readonly ok: boolean;
}

/** The running total of each percentage group, for display and validation. */
export function percentSums(stage: ProductStage): PercentSum[] {
  const schema = STAGE_SCHEMAS[stage.stageType];
  const groups = new Map<string, { labels: string[]; sections: StageSection[] }>();
  for (const s of schema.sections) {
    if (!s.percentGroup) continue;
    const g = groups.get(s.percentGroup) ?? { labels: [], sections: [] };
    g.sections.push(s.section);
    g.labels.push(s.label);
    groups.set(s.percentGroup, g);
  }
  const out: PercentSum[] = [];
  for (const [group, g] of groups) {
    const lines = stage.lines.filter((l) => g.sections.includes(l.section));
    const numeric = lines.every((l) => typeof l.amount === 'number');
    const sum = numeric ? lines.reduce((t, l) => t + (l.amount as number), 0) : undefined;
    out.push({
      group,
      label: g.labels.join(' + '),
      sum,
      lineCount: lines.length,
      ok: lines.length === 0 || sum === undefined || Math.abs(sum - 100) <= PERCENT_TOLERANCE,
    });
  }
  return out;
}

/** Validates a whole stage. `outerNames` are the project's and database's parameter names, lower-cased. */
export function validateStage(stage: ProductStage, outerNames: NameSet): FieldError[] {
  const known = union(outerNames, nameSet(stage.parameters));
  const errors: FieldError[] = [];
  const err = (path: string, message: string, severity: 'error' | 'warning' = 'error') =>
    errors.push({ path, message, severity });
  const schema = STAGE_SCHEMAS[stage.stageType];

  if (stage.products.length === 0) err(fieldPath.product(0, 'name'), 'A stage needs a product');
  stage.products.forEach((p, i) => {
    if (p.name.trim() === '') err(fieldPath.product(i, 'name'), 'Give the product a name');
    const problem = checkAmount(p.amount, known);
    if (problem) err(fieldPath.product(i, 'amount'), problem);
    else if (typeof p.amount === 'number' && p.amount <= 0)
      err(fieldPath.product(i, 'amount'), 'The product amount must be above zero');
    if (p.unit.trim() === '') err(fieldPath.product(i, 'unit'), 'Choose a unit');
  });

  for (const s of schema.sections) {
    const count = stage.lines.filter((l) => l.section === s.section).length;
    if (count < s.min) {
      err(
        fieldPath.section(s.section),
        `${s.label}: needs ${s.min === 1 ? 'one line' : `${s.min} lines`}`,
      );
    }
    if (count > s.max) {
      err(
        fieldPath.section(s.section),
        `${s.label}: at most ${s.max} line${s.max === 1 ? '' : 's'}`,
      );
    }
  }

  stage.lines.forEach((l, i) => {
    const s = sectionSchema(stage.stageType, l.section);
    if (!s) {
      err(fieldPath.line(i, 'name'), `A ${stage.stageType} has no "${l.section}" section`);
      return;
    }
    if (l.name.trim() === '') err(fieldPath.line(i, 'name'), `${s.label}: name is empty`);
    if (s.amountKind === 'none') return; // amount and unit are not used (B10)
    const problem = checkAmount(l.amount, known);
    if (problem) err(fieldPath.line(i, 'amount'), problem);
    else if (
      s.amountKind === 'percent' &&
      typeof l.amount === 'number' &&
      (l.amount < 0 || l.amount > 100)
    ) {
      err(fieldPath.line(i, 'amount'), 'A percentage is between 0 and 100');
    }
    if (l.unit.trim() === '') err(fieldPath.line(i, 'unit'), 'Choose a unit');
  });

  for (const p of validateParameterList(stage.parameters, 'parameters', outerNames)) {
    err(p.path, p.message);
  }

  for (const p of percentSums(stage)) {
    if (!p.ok) {
      err(
        fieldPath.group(p.group),
        `${p.label} add up to ${Math.round((p.sum ?? 0) * 1000) / 1000} %, not 100 %`,
        'warning',
      );
    }
  }
  return errors;
}

export const hasBlockingErrors = (errors: readonly FieldError[]): boolean =>
  errors.some((e) => e.severity === 'error');
