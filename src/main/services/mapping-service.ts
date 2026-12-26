/**
 * Mapping-rule chores shared by the CLI (`npm run mapping`) and the app. Electron-free.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { parseFedeflMapping } from '../../core/mapping';
import type { SeedRulesResult } from '../../shared/dto';
import { saveRules } from './repositories';

/**
 * Loads FEDEFL mapping files (the 14-column CSVs) as rules: rows with a Verifier, or with an `=`
 * condition, are accepted, the rest proposed. Rules a person has reviewed are
 * kept. Files that aren't mapping CSVs are reported as skipped entirely.
 */
export function seedFedeflFiles(db: Database.Database, files: readonly string[]): SeedRulesResult {
  const out: SeedRulesResult['files'] = [];
  for (const f of files) {
    const file = path.basename(f);
    const text = readFileSync(f, 'utf8');
    try {
      const { rules, skipped } = parseFedeflMapping(text, { file });
      const r = saveRules(db, rules);
      out.push({ file, ...r, skipped: skipped.length });
    } catch {
      // Not a mapping CSV (e.g. a flow-list table): every data line counts as skipped.
      const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '').length;
      out.push({ file, inserted: 0, updated: 0, kept: 0, skipped: Math.max(0, lines - 1) });
    }
  }
  return { files: out };
}
