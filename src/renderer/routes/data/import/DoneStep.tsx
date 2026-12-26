import type { ImportSessionState } from '../../../../shared/dto';
import { TEST_IDS } from '../../../../shared/testids';
import { formatDuration, storedRows } from './import-helpers';
import { ProgressBlock } from './ProgressBlock';

/** Step 5: saving progress, the result, or the error. */
export function DoneStep({
  session,
  onCancel,
  onAnother,
  onOpenLibrary,
  onOpenHistory,
}: {
  session: ImportSessionState;
  onCancel: () => void;
  onAnother: () => void;
  onOpenLibrary: () => void;
  onOpenHistory: (importId: number) => void;
}) {
  const { result } = session;
  if (session.phase === 'saving') {
    return (
      <div className="imp-panel" data-testid={TEST_IDS.importStep('done')}>
        <p>Importing…</p>
        <ProgressBlock fraction={session.fraction} label="Importing" />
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
        <p className="muted">Cancelling rolls the import back.</p>
      </div>
    );
  }

  if (session.phase === 'done' && result) {
    const counts = storedRows(result.counts, result.replaced);
    const anyReplaced = counts.some((c) => c.replaced > 0);
    const rules = result.rules;
    return (
      <div className="imp-panel" data-testid={TEST_IDS.importStep('done')}>
        <div className="imp-done" data-testid={TEST_IDS.importDone}>
          <h3 className="imp-sub">Import finished</h3>
          {result.library !== undefined && (
            <p>
              Stored in <strong>{result.library}</strong> in {formatDuration(result.durationMs)}.
            </p>
          )}
          {counts.length > 0 && (
            <table className="table imp-counts" data-testid={TEST_IDS.importStoredCounts}>
              {anyReplaced && (
                <thead>
                  <tr>
                    <th>Kind</th>
                    <th className="imp-num">Stored</th>
                    <th className="imp-num">Replaced</th>
                  </tr>
                </thead>
              )}
              <tbody>
                {counts.map((c) => (
                  <tr key={c.key}>
                    <th scope="row">{c.label}</th>
                    <td className="imp-num">{c.count.toLocaleString()}</td>
                    {anyReplaced && (
                      <td className="imp-num imp-num-replaced">
                        {c.replaced > 0 ? c.replaced.toLocaleString() : ''}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {result.parametersKept > 0 && (
            <p data-testid={TEST_IDS.importParametersKept}>
              {result.parametersKept === 1
                ? '1 database parameter was skipped and keeps its current value.'
                : `${result.parametersKept.toLocaleString()} database parameters were skipped and keep their current values.`}
            </p>
          )}
          <p>
            Mapping rules saved: {rules.inserted} new, {rules.updated} updated, {rules.kept} kept.
          </p>
        </div>
        <div className="imp-actions">
          <button
            type="button"
            className="btn btn-primary"
            data-testid={TEST_IDS.importOpenLibrary}
            onClick={onOpenLibrary}
          >
            Open in Explorer
          </button>
          <button
            type="button"
            className="btn"
            data-testid={TEST_IDS.importOpenHistory}
            onClick={() => onOpenHistory(result.importId)}
          >
            View in history
          </button>
          <button type="button" className="btn" onClick={onAnother}>
            Import another file
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="imp-panel" data-testid={TEST_IDS.importStep('done')}>
      <div className="banner banner-error" role="alert">
        <span>{session.error ?? 'The import failed.'}</span>
      </div>
      <div className="imp-actions">
        <button type="button" className="btn btn-primary" onClick={onAnother}>
          Start again
        </button>
      </div>
    </div>
  );
}
