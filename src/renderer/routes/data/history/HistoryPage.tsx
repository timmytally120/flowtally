import { Link, NavLink, useOutlet } from 'react-router';
import { LINKS, TEST_IDS } from '../../../../shared/testids';
import { EmptyState, Loading, LoadError } from '../../../components/EmptyState';
import { useInvoke } from '../../../lib/hooks';
import { countsSummary, formatDateTime, formatLabel } from './history-format';
import './history.css';

/** The import history: a list of past imports and, beside it, the chosen import's record. */
export function HistoryPage() {
  const outlet = useOutlet();
  const imports = useInvoke('imports:list', [], [], { refreshOn: 'all' });

  if (imports.loading && !imports.data) return <Loading />;
  if (imports.error && !imports.data) {
    return <LoadError message={imports.error} onRetry={imports.reload} />;
  }
  const items = imports.data ?? [];
  if (items.length === 0) {
    return (
      <EmptyState
        title="Nothing has been imported yet"
        action={
          <Link className="btn btn-primary" to="/data/import">
            Import a file
          </Link>
        }
      />
    );
  }

  return (
    <div className="split">
      <aside className="split-side" aria-label="Import history">
        <ul className="hist-list" data-testid={TEST_IDS.historyList}>
          {items.map((i) => (
            <li key={i.id}>
              <NavLink
                to={LINKS.importRecord(i.id)}
                data-testid={TEST_IDS.historyItem}
                className={({ isActive }) =>
                  isActive ? 'hist-item hist-item-active' : 'hist-item'
                }
              >
                <span className="hist-item-top">
                  <span className="hist-name" title={i.file}>
                    {i.fileName}
                  </span>
                  {i.truncated && <span className="badge hist-badge-warning">Truncated</span>}
                  {i.errors > 0 && (
                    <span className="badge hist-badge-error">
                      {i.errors} {i.errors === 1 ? 'error' : 'errors'}
                    </span>
                  )}
                  {i.warnings > 0 && (
                    <span className="badge hist-badge-warning">
                      {i.warnings} {i.warnings === 1 ? 'warning' : 'warnings'}
                    </span>
                  )}
                </span>
                <span className="hist-sub">
                  {formatDateTime(i.importedAt)} · {formatLabel(i.format)} ·{' '}
                  {i.library ?? (i.libraryId === undefined ? 'no library' : 'deleted library')}
                </span>
                <span className="hist-sub">{countsSummary(i.counts, 3, i.replaced)}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      </aside>
      <div className="split-main">
        {outlet ?? <EmptyState title="Choose an import to see its record" />}
      </div>
    </div>
  );
}
