import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { TEST_IDS } from '../../shared/testids';
import { reportError } from '../lib/error-reporting';
import { invoke } from '../lib/ipc';
import { EmptyState } from './EmptyState';
import { useToasts } from './Toasts';

/** The window event that makes the render-error probe throw (unpackaged test runs only). */
export const TEST_RENDER_ERROR_EVENT = 'lca:test-render-error';

interface BoundaryProps {
  /** A change (another route) clears the error, so navigating away recovers. */
  resetKey: string;
  children: ReactNode;
}

interface BoundaryState {
  error?: Error;
}

/**
 * Catches an error thrown while the routed screen renders, so only that screen is replaced by a
 * message: the top bar, nav bar and status bar stay usable. The screen's editors unmount
 * as usual, which stashes their unsaved drafts (`lib/draft.ts`) until the object is opened again.
 */
class Boundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = {};

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    const err = error instanceof Error ? error : new Error(String(error));
    const stack = [err.stack, info.componentStack && `Component stack:${info.componentStack}`]
      .filter(Boolean)
      .join('\n\n');
    reportError(err.message, stack || undefined);
  }

  override componentDidUpdate(prev: BoundaryProps): void {
    if (this.state.error && prev.resetKey !== this.props.resetKey)
      this.setState({ error: undefined });
  }

  private readonly reset = () => this.setState({ error: undefined });

  override render(): ReactNode {
    const { error } = this.state;
    if (error) return <ScreenErrorFallback error={error} onReset={this.reset} />;
    return this.props.children;
  }
}

function ScreenErrorFallback({ error, onReset }: { error: Error; onReset: () => void }) {
  const navigate = useNavigate();
  const toasts = useToasts();
  const openLogs = () =>
    void invoke('support:openLogs').catch((e: unknown) => toasts.error(e, 'Open logs folder'));
  return (
    <div className="screen screen-error" role="alert" data-testid={TEST_IDS.screenError}>
      <EmptyState
        title="This screen ran into a problem"
        action={
          <div className="screen-error-actions">
            <button type="button" className="btn" onClick={onReset}>
              Try again
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                void navigate('/explorer');
                onReset();
              }}
            >
              Go to Explorer
            </button>
            <button type="button" className="btn" onClick={openLogs}>
              Open logs folder
            </button>
          </div>
        }
      >
        <p className="screen-error-message">{error.message || 'Unknown error'}</p>
        <p>
          Other screens keep working, and unsaved edits are kept: open the object again to go on.
          Details are in the log.
        </p>
      </EmptyState>
    </div>
  );
}

/** Throws while rendering after the test event, to exercise the boundary in e2e tests. */
function RenderErrorProbe() {
  const [fail, setFail] = useState(false);
  useEffect(() => {
    // Packaged builds never set `testMode`, so the probe never listens there.
    if (!window.lca.testMode) return undefined;
    const onEvent = () => setFail(true);
    window.addEventListener(TEST_RENDER_ERROR_EVENT, onEvent);
    return () => window.removeEventListener(TEST_RENDER_ERROR_EVENT, onEvent);
  }, []);
  if (fail) throw new Error('Test render error');
  return null;
}

/** The error boundary around the routed screen; navigating to another route resets it. */
export function ScreenErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <Boundary resetKey={pathname}>
      <RenderErrorProbe />
      {children}
    </Boundary>
  );
}
