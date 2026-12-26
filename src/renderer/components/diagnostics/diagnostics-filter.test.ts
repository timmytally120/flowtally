import { describe, expect, it } from 'vitest';
import type { DiagnosticRow } from '../../../shared/dto';
import { countsNotes, diagnosticCodes, filterDiagnostics } from './diagnostics-filter';

const rows: DiagnosticRow[] = [
  { severity: 'error', code: 'a', message: 'Bad Unit', item: 'Steel' },
  { severity: 'warning', code: 'b', message: 'odd' },
  { severity: 'error', code: 'b', message: 'worse', item: 'Iron' },
];

describe('diagnostics filter', () => {
  it('filters by severity, code and text', () => {
    expect(filterDiagnostics(rows, {})).toHaveLength(3);
    expect(filterDiagnostics(rows, { severity: 'error' })).toHaveLength(2);
    expect(filterDiagnostics(rows, { code: 'b', severity: 'error' })).toHaveLength(1);
    expect(filterDiagnostics(rows, { text: ' BAD ' })).toHaveLength(1);
    expect(filterDiagnostics(rows, { text: 'iron' })).toHaveLength(1);
  });
  it('lists codes and truncation notes', () => {
    expect(diagnosticCodes(rows)).toEqual(['a', 'b']);
    expect(countsNotes(rows, { a: 1, b: 5, c: 2 })).toEqual([
      { code: 'b', shown: 2, total: 5 },
      { code: 'c', shown: 0, total: 2 },
    ]);
    expect(countsNotes(rows, undefined)).toEqual([]);
  });
});
