import { TEST_IDS } from '../../shared/testids';
import { useAppState } from '../lib/app-state';

export function StatusBar() {
  const { info, infoError, calcs } = useAppState();
  const running = calcs.filter((c) => !c.done).length;

  return (
    <footer className="status-bar" data-testid={TEST_IDS.statusBar}>
      {!info && !infoError && <span>Loading…</span>}
      {infoError && (
        <span className="status-error" role="alert">
          {infoError}
        </span>
      )}
      {info && (
        <>
          <span className="status-item status-db">
            <span className="status-label">Database:</span>{' '}
            <span className="status-path" data-testid={TEST_IDS.statusDbPath} title={info.dbPath}>
              {info.dbPath}
            </span>
          </span>
          {running > 0 && (
            <span className="status-item">
              {running === 1 ? '1 calculation running' : `${running} calculations running`}
            </span>
          )}
          <span className="status-item" data-testid={TEST_IDS.statusSchema}>
            Schema v{info.schemaVersion}
          </span>
          <span className="status-item">v{info.appVersion}</span>
        </>
      )}
    </footer>
  );
}
