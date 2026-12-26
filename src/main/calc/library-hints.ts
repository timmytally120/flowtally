import type Database from 'better-sqlite3';
import type { EngineDiagnostic } from '../../core/engine';
import { providersByName } from '../services/repositories';

/**
 * A missing provider that a library this calculation didn't load does provide gets a hint
 * naming that library and where to add it. Others are unchanged.
 */
export function withLibraryHints(
  db: Database.Database,
  diagnostics: readonly EngineDiagnostic[],
  loaded: readonly string[],
): EngineDiagnostic[] {
  const names = diagnostics
    .filter((d) => d.code === 'missing-provider' && d.product !== undefined)
    .map((d) => d.product!);
  if (names.length === 0) return [...diagnostics];
  const providers = providersByName(db, names);
  const used = new Set(loaded);
  return diagnostics.map((d) => {
    if (d.code !== 'missing-provider' || d.product === undefined) return d;
    const libs = (providers.get(d.product) ?? []).filter((l) => !used.has(l));
    if (libs.length === 0) return d;
    const where = libs.map((l) => `"${l}"`).join(', ');
    return {
      ...d,
      message:
        `${d.message}; it is in ${where}, which this calculation doesn't use. ` +
        "Add it to the project's Libraries (Explorer > project > Libraries).",
    };
  });
}
