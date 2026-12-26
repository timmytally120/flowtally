/**
 * Writes the two blank flowtally Excel templates to `resources/templates/`.
 * Run with `npx tsx scripts/make-templates.ts [outDir]`. The output is deterministic.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTemplateWorkbook, TEMPLATE_FILES } from '../src/core/io/excel-template/definitions';
import type { TemplateKind } from '../src/core/io/excel-template/definitions';
import { writeXlsx } from '../src/core/io/xlsx/writer';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(process.argv[2] ?? join(here, '..', 'resources', 'templates'));
mkdirSync(outDir, { recursive: true });
for (const kind of Object.keys(TEMPLATE_FILES) as TemplateKind[]) {
  const file = join(outDir, TEMPLATE_FILES[kind]);
  const bytes = writeXlsx(buildTemplateWorkbook(kind));
  writeFileSync(file, bytes);
  console.log(`${file} (${bytes.length} bytes)`);
}
