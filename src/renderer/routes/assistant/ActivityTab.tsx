import { useCallback, useEffect, useState } from 'react';
import type { AiActivityItem } from '../../../shared/dto';
import { TEST_IDS } from '../../../shared/testids';
import { EmptyState, LoadError } from '../../components/EmptyState';
import { formatRunCost } from '../../lib/ai-format';
import { invoke, errorMessage } from '../../lib/ipc';
import {
  activityTitle,
  decisionText,
  proposalDetail,
  statusLabel,
  whenText,
} from './assistant-helpers';

const PAGE = 25;

/** Assistant → Activity: every run and proposal, newest first. */
export function ActivityTab({ reloadKey }: { reloadKey: number }) {
  const [items, setItems] = useState<AiActivityItem[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const [open, setOpen] = useState<Set<string>>(new Set());

  const load = useCallback(async (offset: number) => {
    setLoading(true);
    try {
      const page = await invoke('ai:activity', { offset, limit: PAGE });
      setItems((cur) => (offset === 0 ? page.items : [...cur, ...page.items]));
      setTotal(page.total);
      setError(undefined);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let live = true;
    invoke('ai:activity', { offset: 0, limit: PAGE })
      .then((page) => {
        if (!live) return;
        setItems(page.items);
        setTotal(page.total);
        setError(undefined);
      })
      .catch((e: unknown) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [reloadKey, retryKey]);

  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });

  if (error) return <LoadError message={error} onRetry={() => setRetryKey((k) => k + 1)} />;
  if (items.length === 0 && !loading) {
    return <EmptyState title="No activity yet">Runs and proposals will be listed here.</EmptyState>;
  }

  return (
    <div>
      <ul className="asst-activity" data-testid={TEST_IDS.activityList}>
        {items.map((it) => {
          const isOpen = open.has(it.runId);
          return (
            <li key={it.runId} className="asst-activity-item" data-testid={TEST_IDS.activityItem}>
              <div className="asst-activity-head">
                <strong>{activityTitle(it)}</strong>
                <span className="badge">{statusLabel(it.status)}</span>
                <span className="muted">{whenText(it.startedAt)}</span>
              </div>
              {it.prompt && <div className="asst-activity-prompt">{it.prompt}</div>}
              <div className="muted">{formatRunCost(it.usage, it.costUsd)}</div>
              {it.error && <div className="field-error">{it.error}</div>}
              {it.proposals.length > 0 && (
                <>
                  <button
                    type="button"
                    className="btn btn-small"
                    aria-expanded={isOpen}
                    onClick={() => toggle(it.runId)}
                  >
                    {isOpen ? 'Hide' : 'Show'} {it.proposals.length}{' '}
                    {it.proposals.length === 1 ? 'proposal' : 'proposals'}
                  </button>
                  {isOpen && (
                    <ul className="asst-proposals">
                      {it.proposals.map((p) => (
                        <li key={p.id} className="asst-proposal">
                          <div className="asst-proposal-head">
                            {p.source} → {p.target}
                          </div>
                          <div className="muted">{proposalDetail(p)}</div>
                          {p.rationale && <div className="asst-rationale">{p.rationale}</div>}
                          <div className="asst-decision">{decisionText(p)}</div>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
      {items.length < total && (
        <button
          type="button"
          className="btn"
          disabled={loading}
          onClick={() => void load(items.length)}
        >
          Load more
        </button>
      )}
    </div>
  );
}
