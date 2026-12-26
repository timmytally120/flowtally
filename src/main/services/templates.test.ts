import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { detectImporter } from '../../core/io/registry';
import { saveTemplate, templateFileName, templateSource } from './templates';

const resources = path.resolve(__dirname, '../../../resources');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-templates-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('blank templates', () => {
  it('finds both shipped templates', () => {
    for (const kind of ['process', 'cf'] as const) {
      expect(fs.existsSync(templateSource(resources, kind))).toBe(true);
      expect(templateFileName(kind)).toMatch(/\.xlsx$/);
    }
  });

  it('copies a template that imports as its own format', async () => {
    const dest = saveTemplate(resources, 'process', path.join(dir, 'mine.xlsx'));
    expect((await detectImporter(dest))?.importer.format).toBe('process-template');
    const cf = saveTemplate(resources, 'cf', path.join(dir, 'cf.xlsx'));
    expect((await detectImporter(cf))?.importer.format).toBe('cf-template');
  });

  it('reports a missing resources folder', () => {
    expect(() => saveTemplate(dir, 'process', path.join(dir, 'x.xlsx'))).toThrow(/missing/);
  });
});
