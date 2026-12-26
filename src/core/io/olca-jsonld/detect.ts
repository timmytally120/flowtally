import type { Detection } from '../importer';
import { openZip, type ZipArchive } from '../zip';
import { isObj, str, type Json } from './json';

/** Entity folders of a package; any of them next to `context.json` marks an olca v1.1 package. */
export const ENTITY_FOLDERS = [
  'processes/',
  'flows/',
  'flow_properties/',
  'unit_groups/',
  'lcia_methods/',
  'lcia_categories/',
] as const;

const OLCA_TYPES = new Set([
  'Process',
  'Flow',
  'ImpactMethod',
  'ImpactCategory',
  'UnitGroup',
  'FlowProperty',
]);

/** Reads a small JSON entry; undefined when missing or unreadable. */
export async function readSmallJson(z: ZipArchive, name: string): Promise<Json | undefined> {
  const e = z.entry(name);
  if (!e) return undefined;
  try {
    const j = await z.json<unknown>(e);
    return isObj(j) ? j : undefined;
  } catch {
    return undefined;
  }
}

/** The package's schema version: `openlca.json` (v2+), or the vocabulary of `context.json` (`1.1`). */
export async function schemaVersionOf(z: ZipArchive): Promise<string | undefined> {
  const root = await readSmallJson(z, 'openlca.json');
  if (z.entry('openlca.json')) {
    const v = root?.['schemaVersion'];
    return typeof v === 'number' || typeof v === 'string' ? String(v) : 'unknown';
  }
  const own = await readSmallJson(z, 'olca-schema.json');
  if (own) {
    const v = own['schemaVersion'] ?? own['version'];
    return typeof v === 'number' || typeof v === 'string' ? String(v) : 'unknown';
  }
  if (z.entry('context.json')) {
    const ctx = await readSmallJson(z, 'context.json');
    const vocab = str(ctx, '@vocab') ?? '';
    return /schema\/v?(\d+(?:\.\d+)*)/.exec(vocab)?.[1] ?? '1.1';
  }
  return undefined;
}

/**
 * Cheap check on the zip directory (plus at most one small entry): `openlca.json` or
 * `olca-schema.json` is certain; `context.json` with entity folders is certain (v1.1);
 * `processes/` or `lcia_methods/` entries whose JSON has an olca `@type` are likely.
 */
export async function detectOlcaJsonLd(path: string): Promise<Detection | undefined> {
  let z: ZipArchive;
  try {
    z = await openZip(path);
  } catch {
    return undefined;
  }
  try {
    const hasFolder = ENTITY_FOLDERS.some((f) => z.list(f).length > 0);
    const version = await schemaVersionOf(z);
    if (version !== undefined && (z.entry('openlca.json') || z.entry('olca-schema.json'))) {
      return { format: 'olca-jsonld', confidence: 'certain', details: { schemaVersion: version } };
    }
    if (version !== undefined && z.entry('context.json') && hasFolder) {
      return { format: 'olca-jsonld', confidence: 'certain', details: { schemaVersion: version } };
    }
    for (const folder of ['processes/', 'lcia_methods/', 'flows/']) {
      const first = z.list(folder).find((e) => e.name.toLowerCase().endsWith('.json'));
      if (!first) continue;
      const j = await readSmallJson(z, first.name);
      const t = j?.['@type'];
      if (typeof t === 'string' && OLCA_TYPES.has(t)) {
        return {
          format: 'olca-jsonld',
          confidence: 'likely',
          details: { schemaVersion: 'unknown' },
        };
      }
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    await z.close().catch(() => undefined);
  }
}
