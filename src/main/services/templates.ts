import fs from 'node:fs';
import path from 'node:path';
import { TEMPLATE_FILES } from '../../core/io/excel-template/definitions';
import type { TemplateKind } from '../../shared/dto';

/**
 * The blank Excel templates ship in `resources/templates/`: next to the asar when
 * packaged (`process.resourcesPath`), in the app folder otherwise.
 */
export function templateSource(resourcesDir: string, kind: TemplateKind): string {
  return path.join(resourcesDir, 'templates', TEMPLATE_FILES[kind]);
}

/** The template's file name, offered as the save dialog's default. */
export function templateFileName(kind: TemplateKind): string {
  return TEMPLATE_FILES[kind];
}

/** Copies a blank template to `dest` (overwriting, as a save dialog has confirmed). */
export function saveTemplate(resourcesDir: string, kind: TemplateKind, dest: string): string {
  if (kind !== 'process' && kind !== 'cf') throw new Error(`Unknown template "${String(kind)}"`);
  const src = templateSource(resourcesDir, kind);
  if (!fs.existsSync(src)) throw new Error(`The ${kind} template is missing from ${src}`);
  fs.copyFileSync(src, dest);
  return dest;
}
