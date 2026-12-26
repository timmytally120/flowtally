import type { DiagnosticRow } from '../../../shared/dto';

export interface DiagnosticsFilter {
  severity?: DiagnosticRow['severity'];
  code?: string;
  text?: string;
}

/** Filters diagnostics by severity, code and a case-insensitive text over message and item. */
export function filterDiagnostics(
  rows: readonly DiagnosticRow[],
  f: DiagnosticsFilter,
): DiagnosticRow[] {
  const text = f.text?.trim().toLowerCase();
  return rows.filter(
    (d) =>
      (!f.severity || d.severity === f.severity) &&
      (!f.code || d.code === f.code) &&
      (!text ||
        d.message.toLowerCase().includes(text) ||
        (d.item?.toLowerCase().includes(text) ?? false)),
  );
}

/** Distinct codes present, sorted. */
export function diagnosticCodes(rows: readonly DiagnosticRow[]): string[] {
  return [...new Set(rows.map((d) => d.code))].sort();
}

export interface CountsNote {
  code: string;
  shown: number;
  total: number;
}

/** Codes whose full count exceeds the rows kept ("showing the first N of M"). */
export function countsNotes(
  rows: readonly DiagnosticRow[],
  counts: Readonly<Record<string, number>> | undefined,
): CountsNote[] {
  if (!counts) return [];
  const kept = new Map<string, number>();
  for (const d of rows) kept.set(d.code, (kept.get(d.code) ?? 0) + 1);
  return Object.entries(counts)
    .filter(([code, total]) => total > (kept.get(code) ?? 0))
    .map(([code, total]) => ({ code, shown: kept.get(code) ?? 0, total }))
    .sort((a, b) => a.code.localeCompare(b.code));
}
