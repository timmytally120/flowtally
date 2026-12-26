import { Link } from 'react-router';
import { LINKS, TEST_IDS } from '../../../shared/testids';
import { EmptyState } from '../../components/EmptyState';
import { useAppState, type CalcRun } from '../../lib/app-state';
import type { CalcRequest } from '../../../shared/dto';
import { useRepeatedMethodNames } from '../../lib/method-names';
import { methodLabel } from '../calculate/setup-helpers';
import { CalculateAgain } from './CalculateAgain';
import { calculationType } from './result-helpers';
import './results.css';

export function runStatus(run: Pick<CalcRun, 'progress' | 'done' | 'dropped'>): string {
  if (run.dropped) return 'No longer kept';
  if (!run.done) return run.progress?.stage === 'queued' || !run.progress ? 'Queued' : 'Running';
  if (run.done.status === 'ok') return 'Done';
  return run.done.status === 'cancelled' ? 'Cancelled' : 'Failed';
}

function methodOf({ setup }: CalcRequest, repeated: ReadonlySet<string>): string {
  return setup.method ? methodLabel(setup.method, repeated) : 'No method';
}

export function ResultsPage() {
  const { calcs } = useAppState();
  const repeated = useRepeatedMethodNames();
  return (
    <section className="screen">
      <h1 data-testid={TEST_IDS.routeTitle}>Results</h1>
      {calcs.length === 0 ? (
        <EmptyState
          title="No calculations in this session"
          action={
            <Link className="btn btn-primary" to="/calculations">
              Go to Calculations
            </Link>
          }
        >
          Run a calculation setup to see its results here.
        </EmptyState>
      ) : (
        <>
          <p className="muted">
            The newest five results (fewer with many parameter sets) are kept until you close the
            app or open another database.
          </p>
          <table className="table res-runs">
            <thead>
              <tr>
                <th>Setup</th>
                <th>Type</th>
                <th>Method</th>
                <th>Status</th>
                <th>Started</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {calcs.map((c) => (
                <tr key={c.calcId} data-testid={TEST_IDS.resultRun}>
                  <td>{c.name || 'Calculation'}</td>
                  <td>{c.request && calculationType(c.request.setup.calculation)}</td>
                  <td>{c.request && methodOf(c.request, repeated)}</td>
                  <td>
                    <span className="badge">{runStatus(c)}</span>
                  </td>
                  <td>{new Date(c.startedAt).toLocaleTimeString()}</td>
                  <td>
                    {c.dropped && c.request ? (
                      <CalculateAgain request={c.request} />
                    ) : (
                      <Link to={LINKS.result(c.calcId)}>Open</Link>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
