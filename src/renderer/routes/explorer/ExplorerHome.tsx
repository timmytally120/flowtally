import { Link, useNavigate } from 'react-router';
import { LINKS, TEST_IDS } from '../../../shared/testids';
import { EmptyState, LoadError, Loading } from '../../components/EmptyState';
import { NewProject } from '../../components/NewProject';
import { useInvoke } from '../../lib/hooks';
import './explorer.css';

export function ExplorerHome() {
  const navigate = useNavigate();
  const libs = useInvoke('library:list', [], [], { refreshOn: ['process', 'stage', 'parameters'] });

  return (
    <section className="screen">
      <h1 data-testid={TEST_IDS.routeTitle}>Explorer</h1>
      {libs.error ? (
        <LoadError message={libs.error} onRetry={libs.reload} />
      ) : !libs.data ? (
        <Loading />
      ) : libs.data.length === 0 ? (
        <EmptyState
          title="This database is empty"
          action={
            <div className="exp-empty-actions">
              <NewProject primary onCreated={(lib) => void navigate(LINKS.goalScope(lib.id))} />
              <Link className="btn" to={LINKS.importWizard()}>
                Import data
              </Link>
            </div>
          }
        >
          Start a project for your own processes and product stages, import a file or download an
          open database from the Data screen, or open another database from the top bar.
        </EmptyState>
      ) : (
        <>
          <p className="muted">
            Pick a process or product stage in the tree, or search by name. Project libraries can be
            edited; the others are read-only and can be copied into a project.
          </p>
          <ul className="exp-cards" aria-label="Libraries">
            {libs.data.map((l) => (
              <li key={l.id} className="exp-card">
                <span className="exp-card-title">
                  {l.name} <span className="badge">{l.kind}</span>
                  {l.editable && <span className="badge">editable</span>}
                </span>
                <dl className="exp-card-counts">
                  <dt className="muted">Processes</dt>
                  <dd>{l.counts.processes.toLocaleString('en-US')}</dd>
                  <dt className="muted">Product stages</dt>
                  <dd>{l.counts.stages.toLocaleString('en-US')}</dd>
                  <dt className="muted">Calculation setups</dt>
                  <dd>{l.counts.setups.toLocaleString('en-US')}</dd>
                  <dt className="muted">Methods</dt>
                  <dd>{l.counts.methods.toLocaleString('en-US')}</dd>
                </dl>
                {l.comment && <span className="muted">{l.comment}</span>}
                {l.kind === 'project' && (
                  <span className="exp-card-links">
                    <Link to={LINKS.goalScope(l.id)}>Goal and scope</Link>
                    <Link to={LINKS.projectLibraries(l.id)}>Libraries</Link>
                    <Link to={LINKS.interpretation(l.id)}>Interpretation</Link>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
