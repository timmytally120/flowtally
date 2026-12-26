import { useMemo, useState } from 'react';
import type { DiagnosticRow } from '../../../shared/dto';
import { TEST_IDS } from '../../../shared/testids';
import { VirtualList } from '../VirtualList';
import {
  countsNotes,
  diagnosticCodes,
  filterDiagnostics,
  type DiagnosticsFilter,
} from './diagnostics-filter';
import './diagnostics.css';

export interface DiagnosticsViewProps {
  /** The diagnostics to show (already filtered by the caller, or filtered here when `filter`). */
  diagnostics: readonly DiagnosticRow[];
  /** Full counts per code; a code with more diagnostics than kept rows gets a note. */
  counts?: Readonly<Record<string, number>>;
  /** Show severity, code and text filters above the list. Default true. */
  filter?: boolean;
  /** Viewport height of the list in pixels. Default 360. */
  height?: number;
}

/** The import diagnostics viewer, shared by the wizard's preview and the import history. */
export function DiagnosticsView({
  diagnostics,
  counts,
  filter = true,
  height = 360,
}: DiagnosticsViewProps) {
  const [f, setF] = useState<DiagnosticsFilter>({});
  const codes = useMemo(() => diagnosticCodes(diagnostics), [diagnostics]);
  const shown = useMemo(
    () => (filter ? filterDiagnostics(diagnostics, f) : diagnostics),
    [diagnostics, f, filter],
  );
  const notes = useMemo(() => countsNotes(diagnostics, counts), [diagnostics, counts]);

  return (
    <div className="diag" data-testid={TEST_IDS.diagnosticsView}>
      {filter && (
        <div className="diag-filters" role="group" aria-label="Filter diagnostics">
          <select
            className="select"
            aria-label="Severity"
            value={f.severity ?? ''}
            onChange={(e) =>
              setF({
                ...f,
                severity: (e.target.value || undefined) as DiagnosticsFilter['severity'],
              })
            }
          >
            <option value="">All severities</option>
            <option value="error">Errors</option>
            <option value="warning">Warnings</option>
            <option value="info">Info</option>
          </select>
          <select
            className="select"
            aria-label="Code"
            value={f.code ?? ''}
            onChange={(e) => setF({ ...f, code: e.target.value || undefined })}
          >
            <option value="">All codes</option>
            {codes.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <input
            type="search"
            className="input diag-text"
            aria-label="Filter text"
            placeholder="Filter by message or item"
            data-testid={TEST_IDS.diagnosticsFilter}
            value={f.text ?? ''}
            onChange={(e) => setF({ ...f, text: e.target.value })}
          />
        </div>
      )}
      {notes.length > 0 && (
        <p className="diag-notes">
          {notes.map((n) => `${n.code}: showing the first ${n.shown} of ${n.total}`).join('; ')}
        </p>
      )}
      {shown.length === 0 ? (
        <p className="muted diag-empty">
          {diagnostics.length > 0 ? 'No diagnostics match.' : 'No diagnostics.'}
        </p>
      ) : (
        <VirtualList
          items={shown}
          rowHeight={28}
          height={height}
          label="Diagnostics"
          rowKey={(_d, i) => i}
          renderRow={(d) => (
            <div className="diag-row" data-testid={TEST_IDS.diagnosticRow}>
              <span className={`diag-sev diag-sev-${d.severity}`}>{d.severity}</span>
              <span className="diag-code">{d.code}</span>
              {d.row !== undefined && <span className="diag-rownum">r{d.row}</span>}
              {d.item && (
                <span className="diag-item" title={d.item}>
                  {d.item}
                </span>
              )}
              <span className="diag-msg" title={d.message}>
                {d.message}
              </span>
            </div>
          )}
        />
      )}
    </div>
  );
}
