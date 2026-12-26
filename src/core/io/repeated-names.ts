import { MAX_DIAGNOSTICS_PER_CODE, type Diagnostic, type ImportSummary } from '../model';
import type { Importer } from './importer';
import type { ImportRecord } from './records';

/**
 * Names for records an import replaces by name (EcoSpold1 processes, methods). Two records of one
 * file that share a name would replace each other, so the first keeps the name and each later one
 * gets a number after it: its own number from the file if there is one, else the next
 * free count from 2. The same file always gives the same names, so importing it again replaces
 * what it stored.
 */
export class RepeatedNames {
  private readonly taken = new Set<string>();

  /** `inFile`: names the file itself uses, which a number must not produce. */
  constructor(private readonly inFile: ReadonlySet<string> = new Set()) {}

  /** The name to store `name` under; the same text unless it was taken already. */
  take(name: string, number?: string): string {
    const free = (n: string): boolean => !this.taken.has(n) && (n === name || !this.inFile.has(n));
    let result = name;
    if (!free(result) && number) result = `${name} (${number})`;
    for (let i = 2; !free(result); i++) result = `${name} (${i})`;
    this.taken.add(result);
    return result;
  }
}

export interface MethodNameCheck {
  /** The record to store: a method that repeats an earlier one's name gets a number. */
  readonly rename: (r: ImportRecord) => ImportRecord;
  /** The summary with the `duplicate-name` warnings added. */
  readonly addTo: (summary: ImportSummary, maxPerCode?: number) => ImportSummary;
}

/** Methods are stored by name in every format, so without a number only the last one would remain. */
export function methodNameCheck(): MethodNameCheck {
  const names = new RepeatedNames();
  const found: Diagnostic[] = [];
  return {
    rename(r) {
      if (r.type !== 'method') return r;
      const name = names.take(r.method.name);
      if (name === r.method.name) return r;
      found.push({
        severity: 'warning',
        code: 'duplicate-name',
        message: `More than one method in this file is named "${r.method.name}"; this one is stored as "${name}"`,
        item: name,
      });
      return { ...r, method: { ...r.method, name } };
    },
    addTo(summary, maxPerCode = MAX_DIAGNOSTICS_PER_CODE) {
      if (found.length === 0) return summary;
      const before = summary.diagnosticCounts['duplicate-name'] ?? 0;
      const room = Math.max(0, maxPerCode - before);
      return {
        ...summary,
        diagnosticCounts: { ...summary.diagnosticCounts, 'duplicate-name': before + found.length },
        diagnostics: [...summary.diagnostics, ...found.slice(0, room)],
      };
    },
  };
}

/** `importer` with the method name check applied to every import. */
export function withMethodNameCheck(importer: Importer): Importer {
  return {
    ...importer,
    detect: (path) => importer.detect(path),
    async import(path, ctx) {
      const check = methodNameCheck();
      const summary = await importer.import(path, {
        ...ctx,
        onRecord: (r) => ctx.onRecord(check.rename(r)),
      });
      return check.addTo(summary, ctx.maxDiagnosticsPerCode);
    },
  };
}
