/** Shape checks for calculation and export requests from the renderer (never trusted). */
import type { CalcRequest, ExportRequest, ResultTableName } from '../../shared/dto';
import { INDICATOR_STEPS } from '../../core/engine';
import { firstParameterSetProblem, readParameterSets } from '../../core/model';
import { TABLE_TITLES } from './job';

const MAX_TEXT = 500;

function fail(what: string): never {
  throw new Error(`Invalid request: ${what}`);
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const text = (v: unknown, what: string): string =>
  typeof v === 'string' && v.length <= MAX_TEXT ? v : fail(what);

/** `{ step, category? }`, with one of the indicator steps. */
function checkIndicator(v: unknown, what: string): Record<string, unknown> {
  if (!isObject(v) || !(INDICATOR_STEPS as readonly unknown[]).includes(v.step)) fail(what);
  if (v.category !== undefined) text(v.category, `${what} category`);
  return v;
}

export function checkCalcRequest(req: unknown): CalcRequest {
  if (!isObject(req) || !isObject(req.setup)) fail('setup');
  const s = req.setup;
  text(s.name, 'setup name');
  if (s.calculation !== 'analyze' && s.calculation !== 'compare') fail('calculation type');
  if (!Array.isArray(s.products) || s.products.length === 0 || s.products.length > 1000) {
    fail('product lines');
  }
  for (const p of s.products as unknown[]) {
    if (!isObject(p) || typeof p.amount !== 'number' || !Number.isFinite(p.amount)) {
      fail('product line');
    }
    text(p.unit, 'unit');
    text(p.product, 'product');
    text(p.project, 'project');
  }
  if (s.method !== undefined) {
    if (!isObject(s.method)) fail('method');
    text(s.method.method, 'method');
    if (s.method.nwSet !== undefined) text(s.method.nwSet, 'NW set');
    if (s.method.library !== undefined) text(s.method.library, 'method library');
  }
  for (const k of ['perSubCompartment', 'excludeInfrastructure', 'excludeLongTerm'] as const) {
    if (typeof s[k] !== 'boolean') fail(k);
  }
  if (s.parameterSets !== undefined) {
    const problem = firstParameterSetProblem(readParameterSets(s.parameterSets));
    if (problem) throw new Error(problem);
  }
  if (req.libraries !== undefined) {
    if (!Array.isArray(req.libraries) || req.libraries.length > 200) fail('libraries');
    for (const l of req.libraries as unknown[]) text(l, 'library');
  }
  if (req.methodLibrary !== undefined) text(req.methodLibrary, 'method library');
  if (
    req.mapping !== undefined &&
    req.mapping !== 'off' &&
    req.mapping !== 'accepted' &&
    req.mapping !== 'proposed'
  ) {
    fail('mapping mode');
  }
  return req as unknown as CalcRequest;
}

/** A setup whose parameters are looked for; its sets, name and amounts don't matter yet. */
export function checkScanRequest(req: unknown): Pick<CalcRequest, 'setup' | 'libraries'> {
  if (!isObject(req) || !isObject(req.setup)) fail('setup');
  const { products } = req.setup;
  if (!Array.isArray(products) || products.length > 1000) fail('product lines');
  for (const p of products as unknown[]) {
    if (!isObject(p)) fail('product line');
    text(p.product, 'product');
    text(p.project, 'project');
  }
  if (req.libraries !== undefined) {
    if (!Array.isArray(req.libraries) || req.libraries.length > 200) fail('libraries');
    for (const l of req.libraries as unknown[]) text(l, 'library');
  }
  return req as unknown as CalcRequest;
}

export function checkExportRequest(req: unknown): ExportRequest {
  if (!isObject(req)) fail('export');
  text(req.calcId, 'calculation id');
  if (req.format !== 'csv' && req.format !== 'xlsx') fail('format');
  if (!Array.isArray(req.tables) || req.tables.length === 0) fail('tables');
  for (const t of req.tables as unknown[]) {
    if (typeof t !== 'string' || !Object.hasOwn(TABLE_TITLES, t)) fail('table');
  }
  if (req.indicator !== undefined) checkIndicator(req.indicator, 'indicator');
  if (req.perImpactCategory !== undefined && typeof req.perImpactCategory !== 'boolean') {
    fail('per impact category');
  }
  if (req.perSubCompartment !== undefined && typeof req.perSubCompartment !== 'boolean') {
    fail('per sub-compartment');
  }
  if (req.inventoryIndicator !== undefined) {
    const ii = checkIndicator(req.inventoryIndicator, 'inventory indicator');
    if (
      ii.cutoff !== undefined &&
      (typeof ii.cutoff !== 'number' || !(ii.cutoff >= 0 && ii.cutoff <= 1))
    ) {
      fail('cut-off');
    }
    if (ii.column !== undefined && !(Number.isInteger(ii.column) && (ii.column as number) >= 0)) {
      fail('column');
    }
  }
  if (req.path !== undefined) text(req.path, 'path');
  return req as unknown as ExportRequest & { tables: ResultTableName[] };
}
