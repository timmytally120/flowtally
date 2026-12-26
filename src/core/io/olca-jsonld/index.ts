import type { Importer } from '../importer';
import { detectOlcaJsonLd } from './detect';
import { importOlcaJsonLd } from './import';

/**
 * openLCA JSON-LD packages (olca-schema v1.1 and v2). Two passes over the zip: reference data
 * (unit groups, flow properties, flows, locations, global parameters), then processes and
 * methods. Mapping rules are in `process.ts`, `method.ts` and `values.ts`.
 */
export const olcaJsonLdImporter: Importer = {
  format: 'olca-jsonld',
  label: 'openLCA JSON-LD package',
  extensions: ['.zip'],
  detect: detectOlcaJsonLd,
  import: importOlcaJsonLd,
};
