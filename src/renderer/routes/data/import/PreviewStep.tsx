import type { DiagnosticRow, ImportSessionState } from '../../../../shared/dto';
import { TEST_IDS } from '../../../../shared/testids';
import { Loading } from '../../../components/EmptyState';
import { DiagnosticsView } from '../../../components/diagnostics/DiagnosticsView';
import { codeRows, countEntries, detailLabel, formatBytes, formatText } from './import-helpers';
import { ProgressBlock } from './ProgressBlock';

/** Step 2: progress while reading, then what the file holds. */
export function PreviewStep({
  session,
  onNext,
  onCancel,
}: {
  session: ImportSessionState;
  onNext: () => void;
  onCancel: () => void;
}) {
  const preview = session.preview;
  const reading = session.phase === 'reading' || preview === undefined;

  if (reading) {
    return (
      <div className="imp-panel" data-testid={TEST_IDS.importStep('preview')}>
        <p>
          Reading{' '}
          <span className="mono" data-testid={TEST_IDS.importFilePath}>
            {session.path}
          </span>
        </p>
        <ProgressBlock fraction={session.fraction} label="Reading file" />
        <div className="imp-actions">
          <button
            type="button"
            className="btn"
            data-testid={TEST_IDS.importCancel}
            onClick={onCancel}
          >
            Cancel
          </button>
        </div>
        {session.phase !== 'reading' && <Loading />}
      </div>
    );
  }

  const { summary } = preview;
  const counts = countEntries(summary.counts);
  const codes = codeRows(summary.diagnosticCounts, summary.diagnostics);
  const details = Object.entries(summary.details ?? {});
  const diagnostics: DiagnosticRow[] = summary.diagnostics.map((d) => ({ ...d }));

  return (
    <div className="imp-panel" data-testid={TEST_IDS.importStep('preview')}>
      {summary.truncated && (
        <div className="banner" role="alert" data-testid={TEST_IDS.importTruncated}>
          <span>
            The file was cut off at Excel’s row limit (1,048,576 rows).
            {summary.incompleteItem !== undefined && (
              <> The incomplete item “{summary.incompleteItem}” will not be imported.</>
            )}
          </span>
        </div>
      )}
      {preview.blockers.map((b, i) => (
        <div
          key={i}
          className="banner banner-error"
          role="alert"
          data-testid={TEST_IDS.importBlocker}
        >
          <span>{b}</span>
        </div>
      ))}

      <dl className="imp-facts">
        <dt>File</dt>
        <dd>
          <span data-testid={TEST_IDS.importFilePath} className="mono">
            {preview.path}
          </span>{' '}
          <span className="muted">
            ({preview.fileName}, {formatBytes(preview.bytes)})
          </span>
        </dd>
        <dt>Format</dt>
        <dd data-testid={TEST_IDS.importFormat}>{formatText(preview)}</dd>
        {summary.project !== undefined && (
          <>
            <dt>Package</dt>
            <dd>{summary.project}</dd>
          </>
        )}
        {details.map(([k, v]) => (
          <div key={k} className="imp-fact-pair">
            <dt>{detailLabel(k)}</dt>
            <dd>{v}</dd>
          </div>
        ))}
        <dt>Elementary flows used</dt>
        <dd>
          {preview.flows.toLocaleString()} distinct, in {preview.exchanges.toLocaleString()}{' '}
          exchanges
        </dd>
      </dl>

      <h3 className="imp-sub">Contents</h3>
      {counts.length === 0 ? (
        <p className="muted">Nothing to import was found in this file.</p>
      ) : (
        <table className="table imp-counts" data-testid={TEST_IDS.importCounts}>
          <tbody>
            {counts.map((c) => (
              <tr key={c.key}>
                <th scope="row">{c.label}</th>
                <td className="imp-num">{c.count.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {codes.length > 0 && (
        <>
          <h3 className="imp-sub">Diagnostics</h3>
          <ul className="imp-codes">
            {codes.map((c) => (
              <li key={c.code}>
                <span className={`diag-sev diag-sev-${c.severity}`}>{c.severity}</span>{' '}
                <span className="mono">{c.code}</span>{' '}
                <span className="muted">× {c.count.toLocaleString()}</span>
              </li>
            ))}
          </ul>
          <DiagnosticsView
            diagnostics={diagnostics}
            counts={summary.diagnosticCounts}
            height={240}
          />
        </>
      )}

      <div className="imp-actions imp-footer">
        <button
          type="button"
          className="btn"
          data-testid={TEST_IDS.importCancel}
          onClick={onCancel}
        >
          Cancel
        </button>
        <span className="toolbar-spacer" />
        <button
          type="button"
          className="btn btn-primary"
          data-testid={TEST_IDS.importNext}
          disabled={preview.blockers.length > 0}
          onClick={onNext}
        >
          Next
        </button>
      </div>
    </div>
  );
}
