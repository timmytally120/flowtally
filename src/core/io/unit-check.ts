import {
  MAX_DIAGNOSTICS_PER_CODE,
  type Diagnostic,
  type ImportSummary,
  type UnitTable,
} from '../model';
import type { Importer } from './importer';
import type { ImportRecord } from './records';

/**
 * Import-time check of units. The engine looks units up by exact, case-sensitive name
 * (`model/units.ts`): a product in an unknown unit is left out, an exchange in one stops its
 * process, and one CF in one stops its whole method. So every unit a process or method uses must be
 * in the database's Units table or among the units the file itself brings. A unit that isn't gets
 * one `unknown-unit` warning (with a suggestion when exactly one known unit differs only in case).
 * The data is stored as written (warn, don't block; suggest, don't correct).
 * Blank units are left to the formats' own `missing-unit` checks.
 */
export interface UnitCheck {
  /** Looks at one record; call it for every record, in file order. */
  readonly onRecord: (r: ImportRecord) => void;
  /** The summary with the `unknown-unit` warnings added. */
  readonly addTo: (summary: ImportSummary, maxPerCode?: number) => ImportSummary;
}

/** `known`: the database's units; without it (no database) nothing is checked. */
export function unitCheck(known: UnitTable | undefined): UnitCheck {
  const fileUnits = new Set<string>();
  /** Unit name → how often it is used and the first item using it, in file order. */
  const uses = new Map<string, { count: number; item: string }>();
  const use = (unit: string, item: string) => {
    if (unit.trim() === '') return;
    const u = uses.get(unit);
    if (u) u.count++;
    else uses.set(unit, { count: 1, item });
  };
  return {
    onRecord(r) {
      if (known === undefined) return;
      if (r.type === 'unit') fileUnits.add(r.unit.name);
      else if (r.type === 'process') {
        const p = r.process;
        for (const x of p.products) use(x.unit, p.name);
        if (p.wasteOutput) use(p.wasteOutput.unit, p.name);
        for (const x of p.technosphere) use(x.unit, p.name);
        for (const x of p.elementary) use(x.unit, p.name);
      } else if (r.type === 'method') {
        for (const c of r.method.impactCategories) {
          for (const f of c.factors) use(f.unit, `${r.method.name} / ${c.name}`);
        }
      }
    },
    addTo(summary, maxPerCode = MAX_DIAGNOSTICS_PER_CODE) {
      if (known === undefined || uses.size === 0) return summary;
      const names = [...known.keys(), ...fileUnits];
      const found: Diagnostic[] = [];
      if (names.length === 0) {
        found.push({
          severity: 'warning',
          code: 'unknown-unit',
          message: `No units are known yet, so the ${uses.size} unit(s) this file uses can't be checked or calculated: import a package with unit groups first`,
        });
      } else {
        const isKnown = (n: string) => known.has(n) || fileUnits.has(n);
        for (const [unit, { count, item }] of uses) {
          if (isKnown(unit)) continue;
          const lower = unit.toLowerCase();
          const alike = [...new Set(names.filter((n) => n.toLowerCase() === lower))];
          const hint = alike.length === 1 ? `; did you mean "${alike[0]}"?` : '.';
          const times = count === 1 ? 'used once' : `used ${count} times`;
          found.push({
            severity: 'warning',
            code: 'unknown-unit',
            message: `Unit "${unit}" is not in the Units table or this file (${times}, first by "${item}")${hint} Calculations can't use these amounts until the unit is corrected.`,
            item,
          });
        }
      }
      if (found.length === 0) return summary;
      const before = summary.diagnosticCounts['unknown-unit'] ?? 0;
      const room = Math.max(0, maxPerCode - before);
      return {
        ...summary,
        diagnosticCounts: { ...summary.diagnosticCounts, 'unknown-unit': before + found.length },
        diagnostics: [...summary.diagnostics, ...found.slice(0, room)],
      };
    },
  };
}

/** `importer` with the unit check added to every import's summary (against `ctx.units`). */
export function withUnitCheck(importer: Importer): Importer {
  return {
    ...importer,
    detect: (path) => importer.detect(path),
    async import(path, ctx) {
      const check = unitCheck(ctx.units);
      const summary = await importer.import(path, {
        ...ctx,
        onRecord: (r) => {
          check.onRecord(r);
          return ctx.onRecord(r);
        },
      });
      return check.addTo(summary, ctx.maxDiagnosticsPerCode);
    },
  };
}
