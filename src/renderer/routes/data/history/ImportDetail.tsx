import { detailLabel, storedRows } from '../import/import-helpers';
import { Fragment } from 'react';
import { useParams } from 'react-router';
import { TEST_IDS } from '../../../../shared/testids';
import { DiagnosticsView } from '../../../components/diagnostics/DiagnosticsView';
import { EmptyState, Loading, LoadError } from '../../../components/EmptyState';
import { useInvoke } from '../../../lib/hooks';
import { formatDateTime, formatLabel } from './history-format';
import './history.css';

/** One import's record: where it came from, what it stored and what went wrong. */
export function ImportDetail() {
  const { id: raw } = useParams();
  const id = Number(raw);
  const valid = Number.isInteger(id) && id > 0;
  const rec = useInvoke('imports:get', [{ id }], [id], { skip: !valid, refreshOn: 'all' });
  const diags = useInvoke('imports:diagnostics', [{ importId: id, limit: 1000 }], [id], {
    skip: !valid,
    refreshOn: 'all',
  });

  if (!valid) return <EmptyState title="That import does not exist" />;
  if (rec.error && !rec.data) return <LoadError message={rec.error} onRetry={rec.reload} />;
  const r = rec.data;
  if (!r || r.id !== id) return <Loading />;

  const counts = storedRows(r.counts, r.replaced);
  const anyReplaced = counts.some((c) => c.replaced > 0);
  const codes = Object.entries(r.diagnosticCounts).sort((a, b) => b[1] - a[1]);
  const details = Object.entries(r.details ?? {});

  return (
    <div className="hist-detail" data-testid={TEST_IDS.historyDetail}>
      <h1>{r.fileName}</h1>
      <dl className="hist-facts">
        <dt>File</dt>
        <dd className="hist-path">{r.file}</dd>
        <dt>Imported</dt>
        <dd>{formatDateTime(r.importedAt)}</dd>
        <dt>Format</dt>
        <dd>
          {formatLabel(r.format)} (kind {r.kind || 'n/a'}, source {r.frontEnd})
        </dd>
        {r.project && (
          <>
            <dt>Package</dt>
            <dd>{r.project}</dd>
          </>
        )}
        <dt>Library</dt>
        <dd>{r.library ?? (r.libraryId === undefined ? 'none' : 'deleted library')}</dd>
        {details.map(([k, v]) => (
          <Fragment key={k}>
            <dt>{detailLabel(k)}</dt>
            <dd>{v}</dd>
          </Fragment>
        ))}
      </dl>

      {r.truncated && (
        <div className="banner" role="status" data-testid={TEST_IDS.historyTruncated}>
          The file ended early or could not be read to the end
          {r.incompleteItem ? `, in "${r.incompleteItem}"` : ''} (last row {r.lastRow}). What was
          read before that point was stored.
        </div>
      )}

      <section>
        <h2>Stored</h2>
        {counts.length === 0 ? (
          <p className="muted">Nothing was stored.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Kind</th>
                <th className="num">Count</th>
                {anyReplaced && <th className="num">Replaced</th>}
              </tr>
            </thead>
            <tbody>
              {counts.map((c) => (
                <tr key={c.key}>
                  <td>{c.label}</td>
                  <td className="num">{c.count.toLocaleString('en-US')}</td>
                  {anyReplaced && (
                    <td className="num">
                      {c.replaced > 0 ? c.replaced.toLocaleString('en-US') : ''}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <h2>Diagnostics</h2>
        {codes.length === 0 ? (
          <p className="muted">No diagnostics were recorded.</p>
        ) : (
          <>
            <div className="hist-codes">
              {codes.map(([code, n]) => (
                <span key={code} className="badge">
                  {code}: {n.toLocaleString('en-US')}
                </span>
              ))}
            </div>
            {diags.error && <LoadError message={diags.error} onRetry={diags.reload} />}
            {diags.data ? (
              <DiagnosticsView
                diagnostics={diags.data.items}
                counts={r.diagnosticCounts}
                height={320}
              />
            ) : (
              !diags.error && <Loading />
            )}
          </>
        )}
      </section>
    </div>
  );
}
