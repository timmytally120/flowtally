import {
  COMPARTMENT_SECTION,
  normalizeSubCompartment,
  parseCompartment,
  type ElementaryExchange,
  type ImportSummary,
  type Parameter,
  type Process,
  type ProductOutput,
  type TechnosphereExchange,
  type WasteOutput,
} from '../../model';
import { throwIfAborted, type ImportContext } from '../importer';
import { parseNumber, parseYes } from '../numbers';
import { PROCESS_SHEETS, TECHNOSPHERE_SECTION_LABELS } from './definitions';
import {
  amountCell,
  createReporter,
  opt,
  projectName,
  readTable,
  sheetNameSet,
  uncertaintyCells,
  type Reporter,
  type Table,
} from './table';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

interface Draft {
  readonly name: string;
  readonly row: number;
  readonly head: Omit<
    Process,
    'products' | 'wasteOutput' | 'technosphere' | 'elementary' | 'parameters'
  >;
  readonly products: ProductOutput[];
  wasteOutput?: WasteOutput;
  readonly technosphere: TechnosphereExchange[];
  readonly elementary: ElementaryExchange[];
  readonly parameters: Parameter[];
}

const SECTIONS = new Map(
  TECHNOSPHERE_SECTION_LABELS.map((s) => [s.label.toLowerCase(), s.section]),
);

/**
 * Imports the process template: one `process` record per `Processes` row, then
 * one `parameters` record for `Database` and `Project` parameters.
 *
 * Decisions: a process whose category type is `Waste treatment` takes its first `Products` row as
 * its waste-treatment output (`wasteOutput.kind = 'treatment'`, no allocation) and has no
 * `products`; further rows are ignored with a warning. A blank allocation is 100 for a process
 * with one product, else a warning and 0. A CAS number is kept only in the exchange comment, and
 * only when the comment is empty.
 */
export async function importProcessTemplate(
  path: string,
  ctx: ImportContext,
): Promise<ImportSummary> {
  const reporter = createReporter(ctx.maxDiagnosticsPerCode);
  const sheets = await sheetNameSet(path);
  const S = PROCESS_SHEETS;
  const processes = await readTable(path, S.processes, sheets, reporter);
  if (!sheets.has(S.processes.name.toLowerCase())) {
    reporter.report('error', 'bad-header', 1, `Missing sheet "${S.processes.name}"`);
  }
  const products = await readTable(path, S.products, sheets, reporter);
  const technosphere = await readTable(path, S.technosphere, sheets, reporter);
  const elementary = await readTable(path, S.elementary, sheets, reporter);
  const parameters = await readTable(path, S.parameters, sheets, reporter);

  const drafts = new Map<string, Draft>();
  for (const r of processes?.rows ?? []) {
    const name = r.get('Process');
    if (name === '') {
      reporter.report(
        'warning',
        'unexpected-row',
        r.row,
        'Row without a process name',
        'Processes',
      );
      continue;
    }
    if (drafts.has(name)) {
      reporter.report('warning', 'unexpected-row', r.row, `Duplicate process "${name}"`, name);
      continue;
    }
    const item = `Processes / ${name}`;
    const typeText = r.get('Type').toLowerCase();
    if (typeText !== '' && typeText !== 'unit process' && typeText !== 'system') {
      reporter.report(
        'warning',
        'bad-value',
        r.row,
        `Unknown process type "${r.get('Type')}"`,
        item,
      );
    }
    const metadata: Record<string, string> = {
      ...opt('Geography', r.get('Geography')),
      ...opt('Status', r.get('Status')),
      ...opt('Comment', r.get('Comment')),
    };
    drafts.set(name, {
      name,
      row: r.row,
      head: {
        kind: typeText === 'system' ? 'system' : 'unit',
        categoryType: r.get('Category type'),
        name,
        infrastructure: parseYes(r.get('Infrastructure')),
        metadata,
        externalDocuments: [],
        literatureReferences: [],
        wasteFractions: [],
      },
      products: [],
      technosphere: [],
      elementary: [],
      parameters: [],
    });
  }

  const draftFor = (
    r: { row: number; get(c: string): string },
    sheet: string,
  ): Draft | undefined => {
    const name = r.get('Process');
    const d = drafts.get(name);
    if (!d) {
      reporter.report(
        'warning',
        'unexpected-row',
        r.row,
        name === '' ? 'Row without a process name' : `Unknown process "${name}"`,
        sheet,
      );
    }
    return d;
  };

  readProducts(products, draftFor, reporter);
  readTechnosphere(technosphere, draftFor, reporter);
  readElementary(elementary, draftFor, reporter);

  // Parameters.
  const fileParameters: Parameter[] = [];
  for (const r of parameters?.rows ?? []) {
    const scopeText = r.get('Scope').toLowerCase();
    const scope =
      scopeText === 'database' || scopeText === 'project' || scopeText === 'process'
        ? scopeText
        : undefined;
    const name = r.get('Name');
    const item = `Parameters / ${name}`;
    if (!scope) {
      reporter.report(
        'warning',
        'bad-value',
        r.row,
        `Unknown parameter scope "${r.get('Scope')}"`,
        item,
      );
      continue;
    }
    let target: Parameter[] = fileParameters;
    if (scope === 'process') {
      const d = drafts.get(r.get('Process'));
      if (!d) {
        reporter.report(
          'warning',
          'unexpected-row',
          r.row,
          `Parameter "${name}" names an unknown process "${r.get('Process')}"`,
          item,
        );
        continue;
      }
      target = d.parameters;
    }
    const p = parameterOf(r, scope, reporter, item);
    if (p) target.push(p);
  }

  const counts: Record<string, number> = {};
  for (const d of drafts.values()) {
    throwIfAborted(ctx.signal);
    const process: Process = {
      ...d.head,
      products: d.products,
      ...(d.wasteOutput && { wasteOutput: d.wasteOutput }),
      technosphere: d.technosphere,
      elementary: d.elementary,
      parameters: d.parameters,
    };
    if (process.products.length === 0 && !process.wasteOutput) {
      reporter.report(
        'warning',
        'unexpected-row',
        d.row,
        `Process "${d.name}" has no product`,
        `Processes / ${d.name}`,
      );
    }
    await ctx.onRecord({ type: 'process', process });
    counts.process = (counts.process ?? 0) + 1;
    ctx.onProgress?.(counts.process, drafts.size);
  }
  if (fileParameters.length > 0) {
    await ctx.onRecord({ type: 'parameters', parameters: fileParameters });
    counts.parameters = fileParameters.length;
  }

  const tables = [processes, products, technosphere, elementary, parameters];
  return {
    format: 'process-template',
    frontEnd: 'excel',
    kind: 'processes',
    project: projectName(path),
    counts,
    truncated: false,
    lastRow: Math.max(0, ...tables.map((t) => t?.lastRow ?? 0)),
    diagnosticCounts: reporter.sink.counts,
    diagnostics: reporter.sink.kept,
  };
}

type DraftFor = (r: { row: number; get(c: string): string }, sheet: string) => Draft | undefined;

function readProducts(table: Table | undefined, draftFor: DraftFor, reporter: Reporter): void {
  if (!table) return;
  const perProcess = new Map<string, number>();
  for (const r of table.rows)
    perProcess.set(r.get('Process'), (perProcess.get(r.get('Process')) ?? 0) + 1);
  for (const r of table.rows) {
    const d = draftFor(r, 'Products');
    if (!d) continue;
    const name = r.get('Product name');
    const item = `Products / ${d.name}`;
    if (name === '') {
      reporter.report('warning', 'unexpected-row', r.row, 'Product row without a name', item);
      continue;
    }
    const amount = amountCell(r.get('Amount'));
    if (amount === undefined) {
      reporter.report('error', 'bad-number', r.row, `Product "${name}" has no amount`, item);
      continue;
    }
    const unit = r.get('Unit');
    if (unit === '') reporter.report('warning', 'missing-unit', r.row, 'Missing unit', item);
    const wasteType = r.get('Waste type') || 'not defined';
    const category = r.get('Category');
    const comment = opt('comment', r.get('Comment'));

    if (d.head.categoryType.toLowerCase() === 'waste treatment') {
      if (d.wasteOutput) {
        reporter.report(
          'warning',
          'unexpected-row',
          r.row,
          `A waste treatment has one output; "${name}" is ignored`,
          item,
        );
        continue;
      }
      d.wasteOutput = { kind: 'treatment', name, amount, unit, wasteType, category, ...comment };
      continue;
    }

    let allocation = amountCell(r.get('Allocation %'));
    if (allocation === undefined) {
      if ((perProcess.get(r.get('Process')) ?? 0) <= 1) allocation = 100;
      else {
        allocation = 0;
        reporter.report(
          'warning',
          'bad-number',
          r.row,
          `Product "${name}" has no allocation percentage; 0 is used`,
          item,
        );
      }
    }
    d.products.push({ name, amount, unit, allocation, wasteType, category, ...comment });
  }
}

function readTechnosphere(table: Table | undefined, draftFor: DraftFor, reporter: Reporter): void {
  for (const r of table?.rows ?? []) {
    const d = draftFor(r, 'Technosphere');
    if (!d) continue;
    const name = r.get('Provider product name');
    const item = `Technosphere / ${d.name}`;
    const section = SECTIONS.get(r.get('Section').toLowerCase());
    if (!section) {
      reporter.report('error', 'bad-value', r.row, `Unknown section "${r.get('Section')}"`, item);
      continue;
    }
    if (name === '') {
      reporter.report('warning', 'unexpected-row', r.row, 'Exchange row without a name', item);
      continue;
    }
    const amount = amountCell(r.get('Amount'));
    if (amount === undefined) {
      reporter.report('error', 'bad-number', r.row, `Exchange "${name}" has no amount`, item);
      continue;
    }
    const unit = r.get('Unit');
    if (unit === '') reporter.report('warning', 'missing-unit', r.row, 'Missing unit', item);
    const uncertainty = uncertaintyCells(r, reporter, item);
    d.technosphere.push({
      section,
      name,
      amount,
      unit,
      ...(uncertainty && { uncertainty }),
      ...opt('comment', r.get('Comment')),
    });
  }
}

function readElementary(table: Table | undefined, draftFor: DraftFor, reporter: Reporter): void {
  for (const r of table?.rows ?? []) {
    const d = draftFor(r, 'Elementary');
    if (!d) continue;
    const substance = r.get('Substance');
    const item = `Elementary / ${d.name}`;
    const compartment = parseCompartment(r.get('Compartment'));
    if (!compartment) {
      reporter.report(
        'error',
        'bad-value',
        r.row,
        `Unknown compartment "${r.get('Compartment')}"`,
        item,
      );
      continue;
    }
    if (substance === '') {
      reporter.report(
        'warning',
        'unexpected-row',
        r.row,
        'Elementary row without a substance',
        item,
      );
      continue;
    }
    const amount = amountCell(r.get('Amount'));
    if (amount === undefined) {
      reporter.report('error', 'bad-number', r.row, `Flow "${substance}" has no amount`, item);
      continue;
    }
    const unit = r.get('Unit');
    if (unit === '') reporter.report('warning', 'missing-unit', r.row, 'Missing unit', item);
    const uncertainty = uncertaintyCells(r, reporter, item);
    const comment = r.get('Comment') || r.get('CAS');
    d.elementary.push({
      section: COMPARTMENT_SECTION[compartment],
      substance,
      subCompartment: normalizeSubCompartment(r.get('Sub-compartment')),
      amount,
      unit,
      ...(uncertainty && { uncertainty }),
      ...opt('comment', comment),
    });
  }
}

function parameterOf(
  r: { row: number; get(c: string): string },
  scope: 'database' | 'project' | 'process',
  reporter: Reporter,
  item: string,
): Parameter | undefined {
  const name = r.get('Name');
  if (name === '') {
    reporter.report('warning', 'unexpected-row', r.row, 'Parameter row without a name', item);
    return undefined;
  }
  const kind = r.get('Kind').toLowerCase();
  const value = r.get('Value or expression');
  const comment = opt('comment', r.get('Comment'));
  if (kind === 'calculated') {
    const expression = value.startsWith('=') ? value.slice(1).trim() : value;
    if (expression === '') {
      reporter.report('error', 'bad-number', r.row, `Parameter "${name}" has no expression`, item);
      return undefined;
    }
    return { kind: 'calculated', scope, name, expression, ...comment };
  }
  if (kind !== 'input') {
    reporter.report('error', 'bad-value', r.row, `Unknown parameter kind "${r.get('Kind')}"`, item);
    return undefined;
  }
  const number = parseNumber(value);
  if (number === undefined) {
    reporter.report(
      'error',
      'bad-number',
      r.row,
      `Input parameter "${name}" needs a numeric value (use Kind = Calculated for expressions)`,
      item,
    );
    return undefined;
  }
  const uncertainty = uncertaintyCells(r, reporter, item);
  const p: Mutable<Extract<Parameter, { kind: 'input' }>> = {
    kind: 'input',
    scope,
    name,
    value: number,
    hidden: parseYes(r.get('Hidden')),
    ...comment,
  };
  if (uncertainty) p.uncertainty = uncertainty;
  return p;
}
