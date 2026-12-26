import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import {
  createDiagnosticSink,
  type DiagnosticSink,
  type ImportSummary,
  type Method,
} from '../../model';
import { throwIfAborted, type ImportContext } from '../importer';
import { clashReport, resolvePackageUnits } from '../unit-clash';
import type { XmlElement } from '../xml';
import { openZip } from '../zip';
import { readLciaDataSet, splitMethodology, type LciaDataSet } from './lcia';
import { readProcess } from './process';
import {
  readFlow,
  readFlowProperty,
  readUnitGroup,
  type FlowInfo,
  type FlowPropertyInfo,
  type UnitGroupInfo,
} from './reference';
import { kindOfEntry, sniffRoot, tryParse, type DataSetFile, type DataSetKind } from './source';

const KINDS: readonly DataSetKind[] = [
  'unitgroup',
  'flowproperty',
  'flow',
  'process',
  'lciamethod',
];

/** Lists the data-set files of a zip package or of a single `.xml` data set. */
async function openSource(
  path: string,
): Promise<{ files: DataSetFile[]; frontEnd: 'zip' | 'xml'; close(): Promise<void> }> {
  if (extname(path).toLowerCase() === '.xml') {
    const text = await readFile(path, 'utf8');
    const kind = sniffRoot(text)?.kind;
    if (!kind) throw new Error('Not an ILCD data set');
    return {
      files: [{ kind, name: basename(path), text: () => Promise.resolve(text) }],
      frontEnd: 'xml',
      close: () => Promise.resolve(),
    };
  }
  const zip = await openZip(path);
  const files: DataSetFile[] = [];
  for (const e of zip.list()) {
    const kind = kindOfEntry(e.name);
    if (kind) files.push({ kind, name: e.name, text: () => zip.text(e) });
  }
  return { files, frontEnd: 'zip', close: () => zip.close() };
}

/**
 * Imports an ILCD package or data set. Order: unit groups and flow properties are read first and
 * emitted as `quantity` and `unit` records, then flows (all are indexed, elementary ones are
 * emitted), then processes, then LCIA methods.
 */
export async function importIlcd(path: string, ctx: ImportContext): Promise<ImportSummary> {
  const sink: DiagnosticSink = createDiagnosticSink(ctx.maxDiagnosticsPerCode);
  const counts: Record<string, number> = {};
  const bump = (type: string, n = 1): void => {
    counts[type] = (counts[type] ?? 0) + n;
  };
  const src = await openSource(path);
  try {
    const byKind = new Map<DataSetKind, DataSetFile[]>(KINDS.map((k) => [k, []]));
    for (const f of src.files) byKind.get(f.kind)!.push(f);
    const total = src.files.length;
    let done = 0;
    let ilcdVersion: string | undefined;
    const step = (): void => {
      throwIfAborted(ctx.signal);
      ctx.onProgress?.(done, total);
    };

    /** Reads and parses one data set; an unreadable one is a `missing-entry` error. */
    const load = async (f: DataSetFile): Promise<XmlElement | undefined> => {
      step();
      done++;
      let text: string;
      try {
        text = await f.text();
      } catch (e) {
        sink.report({
          severity: 'error',
          code: 'missing-entry',
          message: `${f.name}: cannot be read (${e instanceof Error ? e.message : String(e)})`,
          item: f.name,
        });
        return undefined;
      }
      const parsed = tryParse(text);
      if ('error' in parsed) {
        sink.report({
          severity: 'error',
          code: 'missing-entry',
          message: `${f.name}: ${parsed.error}`,
          item: f.name,
        });
        return undefined;
      }
      ilcdVersion ??= parsed.root.attrs.version?.trim() || undefined;
      return parsed.root;
    };

    // 1. Unit groups and flow properties.
    const unitGroups = new Map<string, UnitGroupInfo>();
    for (const f of byKind.get('unitgroup')!) {
      const root = await load(f);
      const g = root && readUnitGroup(root);
      if (g) unitGroups.set(g.uuid, g);
      else if (root) {
        sink.report({
          severity: 'error',
          code: 'missing-entry',
          message: `${f.name}: unit group without a readable reference unit`,
          item: f.name,
        });
      }
    }
    const flowProperties = new Map<string, FlowPropertyInfo>();
    for (const f of byKind.get('flowproperty')!) {
      const root = await load(f);
      const p = root && readFlowProperty(root);
      if (p) flowProperties.set(p.uuid, p);
    }

    // 2. Quantities and units. A unit group's quantity is the first flow property using it.
    const quantityOf = new Map<string, string>();
    for (const p of flowProperties.values()) {
      if (p.unitGroup !== undefined && !quantityOf.has(p.unitGroup)) {
        quantityOf.set(p.unitGroup, p.name);
      }
    }
    const { units, clashes, substitute } = resolvePackageUnits(
      [...unitGroups.values()].map((g) => ({
        id: g.uuid,
        quantity: quantityOf.get(g.uuid) ?? g.name,
        refUnit: g.referenceUnit,
        units: new Map(g.units.map((u) => [u.name, u.factor])),
      })),
      ctx.units,
    );
    for (const c of clashes) {
      const [severity, code, message, item] = clashReport(c);
      sink.report({ severity, code, message, item });
    }
    for (const name of new Set(units.map((u) => u.quantity))) {
      await ctx.onRecord({ type: 'quantity', quantity: { name, hasDimension: true } });
      bump('quantity');
    }
    for (const unit of units) {
      await ctx.onRecord({ type: 'unit', unit });
      bump('unit');
    }

    // 3. Flows.
    const flows = new Map<string, FlowInfo>();
    for (const f of byKind.get('flow')!) {
      const root = await load(f);
      if (!root) continue;
      const r = readFlow(root, { flowProperties, unitGroups, substitute }, sink);
      if (!r) {
        sink.report({
          severity: 'error',
          code: 'missing-entry',
          message: `${f.name}: flow data set without a UUID`,
          item: f.name,
        });
        continue;
      }
      if (flows.has(r.info.uuid)) continue;
      flows.set(r.info.uuid, r.info);
      if (r.record) {
        await ctx.onRecord({ type: 'flow', flow: r.record });
        bump('flow');
      }
    }

    // 4. Processes.
    for (const f of byKind.get('process')!) {
      const root = await load(f);
      if (!root) continue;
      const process = readProcess(root, { flows, sink });
      if (!process) {
        sink.report({
          severity: 'error',
          code: 'missing-entry',
          message: `${f.name}: process data set without a UUID`,
          item: f.name,
        });
        continue;
      }
      await ctx.onRecord({ type: 'process', process });
      bump('process');
    }

    // 5. LCIA methods: one data set = one impact category; grouped by the methodology text.
    const groups = new Map<
      string,
      { name: string; index?: number; first: number; sets: LciaDataSet[] }
    >();
    let order = 0;
    for (const f of byKind.get('lciamethod')!) {
      const root = await load(f);
      if (!root) continue;
      const set = readLciaDataSet(root, { flows, flowProperties, unitGroups, sink });
      if (!set) {
        sink.report({
          severity: 'error',
          code: 'missing-entry',
          message: `${f.name}: LCIA data set without a name`,
          item: f.name,
        });
        continue;
      }
      const m = splitMethodology(set.methodology ?? '');
      const name = m.name === '' ? 'ILCD LCIA method' : m.name;
      const g = groups.get(name) ?? {
        name,
        ...(m.index !== undefined && { index: m.index }),
        first: order++,
        sets: [],
      };
      g.sets.push(set);
      groups.set(name, g);
    }
    const ordered = [...groups.values()].sort(
      (a, b) => (a.index ?? Infinity) - (b.index ?? Infinity) || a.first - b.first,
    );
    for (const g of ordered) {
      throwIfAborted(ctx.signal);
      const version = g.sets.find((s) => s.version)?.version;
      const method: Method = {
        name: g.name,
        ...(version !== undefined && { version }),
        useDamage: false,
        useNormalization: false,
        useWeighting: false,
        useAddition: false,
        impactCategories: g.sets.map((s) => s.category),
        damageCategories: [],
        nwSets: [],
      };
      await ctx.onRecord({ type: 'method', method });
      bump('method');
    }
    ctx.onProgress?.(total, total);

    const details: Record<string, string> = {};
    if (ilcdVersion) details.ilcdVersion = ilcdVersion;
    for (const k of KINDS) details[k] = String(byKind.get(k)!.length);
    const projectName = basename(path, extname(path));
    return {
      format: 'ilcd',
      frontEnd: src.frontEnd,
      kind: 'package',
      project: projectName,
      details,
      counts,
      truncated: false,
      lastRow: 0,
      diagnosticCounts: sink.counts,
      diagnostics: sink.kept,
    };
  } finally {
    await src.close();
  }
}
