import { invalidNameCharacter } from '../engine/expressions/parse';
import {
  MAX_DIAGNOSTICS_PER_CODE,
  type Diagnostic,
  type ImportSummary,
  type Parameter,
} from '../model';
import type { Importer } from './importer';
import type { ImportRecord } from './records';

/**
 * Import-time check of parameter names (B14). A name no expression can read (`co₂_share`,
 * `area_m²`, CJK) is imported as it is, but a calculation that includes it stops (`createScope`).
 * The editors refuse such names, so they come from other programs. The warning says so at import,
 * before anyone calculates.
 */
export interface ParameterNameCheck {
  /** Looks at one record; call it for every record, in file order. */
  readonly onRecord: (r: ImportRecord) => void;
  /** The summary with one `bad-value` warning per unreadable name added. */
  readonly addTo: (summary: ImportSummary, maxPerCode?: number) => ImportSummary;
}

export function parameterNameCheck(): ParameterNameCheck {
  const found: Diagnostic[] = [];
  const check = (parameters: readonly Parameter[], item: string) => {
    for (const p of parameters) {
      const name = p.name.trim();
      const bad = name === '' ? undefined : invalidNameCharacter(name);
      if (bad === undefined) continue;
      const why =
        bad >= '0' && bad <= '9' ? 'it starts with a digit' : `'${bad}' can't be part of a name`;
      found.push({
        severity: 'warning',
        code: 'bad-value',
        message: `Parameter "${p.name}" can't be used in expressions (${why}); calculations that include it stop with an error until it is renamed`,
        item,
      });
    }
  };
  return {
    onRecord(r) {
      if (r.type === 'process') check(r.process.parameters, r.process.name);
      else if (r.type === 'productStage')
        check(r.stage.parameters, r.stage.products[0]?.name ?? 'Product stage');
      else if (r.type === 'parameters') check(r.parameters, 'Parameters');
    },
    addTo(summary, maxPerCode = MAX_DIAGNOSTICS_PER_CODE) {
      if (found.length === 0) return summary;
      const before = summary.diagnosticCounts['bad-value'] ?? 0;
      const room = Math.max(0, maxPerCode - before);
      return {
        ...summary,
        diagnosticCounts: { ...summary.diagnosticCounts, 'bad-value': before + found.length },
        diagnostics: [...summary.diagnostics, ...found.slice(0, room)],
      };
    },
  };
}

/** `importer` with the parameter-name check added to every import's summary. */
export function withParameterNameCheck(importer: Importer): Importer {
  return {
    ...importer,
    detect: (path) => importer.detect(path),
    async import(path, ctx) {
      const check = parameterNameCheck();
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
