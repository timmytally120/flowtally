import type { ImportFormat } from '../model';
import { ecospold1Importer, ecospold2Importer } from './ecospold';
import { cfTemplateImporter, processTemplateImporter } from './excel-template';
import { ilcdImporter } from './ilcd';
import type { Detection, Importer } from './importer';
import { olcaJsonLdImporter } from './olca-jsonld';
import { withParameterNameCheck } from './parameter-names';
import { withMethodNameCheck } from './repeated-names';
import { withUnitCheck } from './unit-check';

/**
 * Every importer, in detection order: packages with unique signatures first, then the templates.
 * Each warns about parameter names that no expression can read (`parameter-names.ts`), about units
 * the database and the file don't know (`unit-check.ts`) and about methods that share a name
 * (`repeated-names.ts`).
 */
export const IMPORTERS: readonly Importer[] = [
  olcaJsonLdImporter,
  ilcdImporter,
  ecospold2Importer,
  ecospold1Importer,
  processTemplateImporter,
  cfTemplateImporter,
].map((i) => withMethodNameCheck(withUnitCheck(withParameterNameCheck(i))));

export function importerFor(format: ImportFormat, importers = IMPORTERS): Importer {
  const found = importers.find((i) => i.format === format);
  if (!found) throw new Error(`No importer for format "${format}"`);
  return found;
}

export interface DetectedImporter {
  readonly importer: Importer;
  readonly detection: Detection;
}

/**
 * Runs every importer's `detect` and picks the best: the first `certain` match, else the first
 * `likely` one, else undefined.
 */
export async function detectImporter(
  path: string,
  importers = IMPORTERS,
): Promise<DetectedImporter | undefined> {
  let likely: DetectedImporter | undefined;
  for (const importer of importers) {
    const detection = await importer.detect(path);
    if (!detection) continue;
    if (detection.confidence === 'certain') return { importer, detection };
    likely ??= { importer, detection };
  }
  return likely;
}
