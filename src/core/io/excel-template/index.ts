import type { Detection, Importer } from '../importer';
import { listSheets } from '../xlsx';
import { importCfTemplate } from './cf-import';
import { importProcessTemplate } from './process-import';

export * from './definitions';

/** Sheet names (lower case) of a workbook, or undefined if it can't be read as one. */
async function sheetNames(path: string): Promise<Set<string> | undefined> {
  try {
    return new Set((await listSheets(path)).map((s) => s.name.trim().toLowerCase()));
  } catch {
    return undefined;
  }
}

/** The flowtally process template: `Processes` and `Technosphere` sheets. */
export const processTemplateImporter: Importer = {
  format: 'process-template',
  label: 'Flowtally process template',
  extensions: ['.xlsx'],
  async detect(path): Promise<Detection | undefined> {
    const names = await sheetNames(path);
    if (!names?.has('processes') || !names.has('technosphere')) return undefined;
    return {
      format: 'process-template',
      confidence: 'certain',
      details: { elementarySheet: names.has('elementary') ? 'yes' : 'no' },
    };
  },
  import: importProcessTemplate,
};

/** The flowtally characterisation-factor template: `Method` and `Factors`. */
export const cfTemplateImporter: Importer = {
  format: 'cf-template',
  label: 'Flowtally characterisation-factor template',
  extensions: ['.xlsx'],
  async detect(path): Promise<Detection | undefined> {
    const names = await sheetNames(path);
    if (!names?.has('method') || !names.has('factors')) return undefined;
    return { format: 'cf-template', confidence: 'certain' };
  },
  import: importCfTemplate,
};
