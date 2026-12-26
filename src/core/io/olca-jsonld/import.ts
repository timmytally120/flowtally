import { basename, extname } from 'node:path';
import { classifyContext, STYLE_LIST, type ContextClass } from '../../mapping/contexts';
import {
  createDiagnosticSink,
  type ElementaryFlow,
  type ImportSummary,
  type Parameter,
} from '../../model';
import { throwIfAborted, type ImportContext } from '../importer';
import type { ImportRecord } from '../records';
import { clashReport } from '../unit-clash';
import { openZip, type ZipArchive, type ZipEntry } from '../zip';
import { schemaVersionOf } from './detect';
import { isObj, obj, refId, str, type CategoryIndex, type Json } from './json';
import { mapMethod } from './method';
import { mapProcess } from './process';
import { ReferenceIndex, type FlowInfo, type Report } from './reference';
import { mapParameter } from './values';

/** Highest `openlca.json` schemaVersion this importer was written against. */
const KNOWN_SCHEMA = 5;

/** Paths of v1.1 `categories/` entities by id (parent path plus own name). */
function categoryIndexOf(entities: readonly Json[]): CategoryIndex {
  const out = new Map<string, string>();
  for (const c of entities) {
    const id = refId(c);
    const name = str(c, 'name');
    if (id === undefined || name === undefined) continue;
    const parent = obj(c, 'category');
    const path = Array.isArray(parent?.['categoryPath']) ? parent['categoryPath'].map(String) : [];
    const parentName = str(parent, 'name');
    out.set(id, [...path, ...(parentName !== undefined ? [parentName] : []), name].join('/'));
  }
  return out;
}

/** Imports an openLCA JSON-LD package: pass 1 reference data, pass 2 processes and methods. */
export async function importOlcaJsonLd(path: string, ctx: ImportContext): Promise<ImportSummary> {
  const z = await openZip(path);
  try {
    return await run(z, path, ctx);
  } finally {
    await z.close().catch(() => undefined);
  }
}

async function run(z: ZipArchive, path: string, ctx: ImportContext): Promise<ImportSummary> {
  const sink = createDiagnosticSink(ctx.maxDiagnosticsPerCode);
  const report: Report = (severity, code, message, item) =>
    sink.report({ severity, code, message, ...(item !== undefined && { item }) });
  const counts: Partial<Record<string, number>> = {};
  const emit = async (r: ImportRecord): Promise<void> => {
    // Parameters are counted one by one, as the templates count them.
    counts[r.type] = (counts[r.type] ?? 0) + (r.type === 'parameters' ? r.parameters.length : 1);
    await ctx.onRecord(r);
  };

  const schemaVersion = (await schemaVersionOf(z)) ?? 'unknown';
  const major = Number(schemaVersion);
  if (Number.isFinite(major) && major > KNOWN_SCHEMA) {
    report(
      'warning',
      'schema-version',
      `Schema version ${schemaVersion} is newer than ${KNOWN_SCHEMA}; reading on a best-effort basis`,
    );
  } else if (schemaVersion === 'unknown') {
    report(
      'warning',
      'schema-version',
      'The package states no schema version; reading on a best-effort basis',
    );
  }

  const folders = [
    'categories/',
    'unit_groups/',
    'flow_properties/',
    'locations/',
    'flows/',
    'parameters/',
    'nw_sets/',
    'processes/',
    'lcia_methods/',
  ];
  const total = folders.reduce((n, f) => n + z.list(f).length, 0);
  let done = 0;
  const tick = (): void => {
    done++;
    if (done % 100 === 0 || done === total) ctx.onProgress?.(done, total);
  };

  /** Reads one entry as a JSON object; a bad entry is reported and skipped. */
  const read = async (e: ZipEntry): Promise<Json | undefined> => {
    throwIfAborted(ctx.signal);
    try {
      const j = await z.json<unknown>(e);
      if (isObj(j)) return j;
      report('error', 'missing-entry', `Entry "${e.name}" is not a JSON object`, e.name);
    } catch (err) {
      report(
        'error',
        'missing-entry',
        `Entry "${e.name}" can't be read: ${(err as Error).message}`,
        e.name,
      );
    }
    return undefined;
  };
  const entities = async function* (folder: string): AsyncGenerator<Json> {
    for (const e of z.list(folder)) {
      if (!e.name.toLowerCase().endsWith('.json')) continue;
      const j = await read(e);
      tick();
      if (j) yield j;
    }
  };

  // Pass 1: reference data.
  const cats: Json[] = [];
  for await (const c of entities('categories/')) cats.push(c);
  const ref = new ReferenceIndex(cats.length > 0 ? categoryIndexOf(cats) : undefined);
  for await (const g of entities('unit_groups/')) ref.addUnitGroup(g);
  for await (const p of entities('flow_properties/')) ref.addProperty(p);
  await emitUnits(ref, ctx, report, emit);
  for await (const l of entities('locations/')) ref.addLocation(l);

  const classes = new Map<string, ContextClass>();
  const classify = (context: string): ContextClass => {
    let c = classes.get(context);
    if (!c) {
      c = classifyContext(context);
      classes.set(context, c);
    }
    return c;
  };
  for await (const f of entities('flows/')) {
    const info = ref.addFlow(f);
    if (info?.kind === 'elementary') {
      await emit({
        type: 'flow',
        flow: elementaryFlow(ref, info, classify(info.category), report),
      });
    }
  }

  const globals: Parameter[] = [];
  for await (const p of entities('parameters/')) {
    const m = mapParameter(p, 'database', report, 'Global parameters');
    if (m) globals.push(m);
  }
  if (globals.length > 0) await emit({ type: 'parameters', parameters: globals });

  const nwSets = new Map<string, Json>();
  for await (const s of entities('nw_sets/')) {
    const id = refId(s);
    if (id !== undefined) nwSets.set(id, s);
  }

  // Pass 2: processes, then methods (their categories are read on demand).
  const processIds = new Set<string>();
  const missingProviders = new Map<string, string>();
  const providers: { id: string; consumer: string }[] = [];
  const env = {
    ref,
    report,
    classify,
    onProvider: (id: string, consumer: string): void => {
      providers.push({ id, consumer });
    },
  };
  for await (const p of entities('processes/')) {
    const process = mapProcess(p, env);
    if (process.identifier !== undefined) processIds.add(process.identifier);
    await emit({ type: 'process', process });
    // Keep only one entry per provider: later processes add nothing new.
    for (const { id, consumer } of providers.splice(0)) {
      if (!missingProviders.has(id)) missingProviders.set(id, consumer);
    }
  }
  for (const [id, consumer] of missingProviders) {
    if (!processIds.has(id)) {
      report('info', 'unresolved-ref', `Default provider ${id} is not in the package`, consumer);
    }
  }

  const loadCategory = async (id: string): Promise<Json | undefined> => {
    const e = z.entry(`lcia_categories/${id}.json`);
    return e ? read(e) : undefined;
  };
  for await (const m of entities('lcia_methods/')) {
    await emit({
      type: 'method',
      method: await mapMethod(m, { ref, report, classify, loadCategory, nwSets }),
    });
  }
  ctx.onProgress?.(total, total);

  const client = await clientOf(z);
  return {
    format: 'olca-jsonld',
    frontEnd: 'zip',
    kind: 'package',
    project: basename(path, extname(path)),
    details: { schemaVersion, ...(client !== undefined && { client }) },
    counts,
    truncated: false,
    lastRow: 0,
    diagnosticCounts: sink.counts,
    diagnostics: sink.kept,
  };
}

async function clientOf(z: ZipArchive): Promise<string | undefined> {
  const e = z.entry('meta.info');
  if (!e) return undefined;
  try {
    return str(JSON.parse(await z.text(e)) as Json, 'client');
  } catch {
    return undefined;
  }
}

/** Emits quantity and unit records, and reports the units whose name is known with another meaning. */
async function emitUnits(
  ref: ReferenceIndex,
  ctx: ImportContext,
  report: Report,
  emit: (r: ImportRecord) => Promise<void>,
): Promise<void> {
  const { units, clashes } = ref.resolveUnits(ctx.units);
  for (const c of clashes) report(...clashReport(c));
  const quantities = new Set(units.map((u) => u.quantity));
  for (const name of quantities) {
    await emit({ type: 'quantity', quantity: { name, hasDimension: ref.hasDimension(name) } });
  }
  for (const u of units) await emit({ type: 'unit', unit: u });
}

function elementaryFlow(
  ref: ReferenceIndex,
  info: FlowInfo,
  c: ContextClass,
  report: Report,
): ElementaryFlow {
  if (c.compartment === undefined) {
    report('warning', 'unknown-context', `Context "${info.category}" is not recognised`, info.name);
  }
  return {
    uuid: info.id,
    name: info.name,
    ...(c.compartment !== undefined && { compartment: c.compartment }),
    subCompartment: c.subCompartment,
    context: info.category,
    unit: ref.scaleFor(info, info.refProp, info.refUnit).unit,
    ...(info.cas !== undefined && { cas: info.cas }),
    ...(info.formula !== undefined && { formula: info.formula }),
    synonyms: info.synonyms,
    ...(c.style !== undefined && { list: STYLE_LIST[c.style] }),
  };
}
