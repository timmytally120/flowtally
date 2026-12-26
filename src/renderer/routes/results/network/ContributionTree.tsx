/**
 * The process tree of one result column (from `results:tree`): collapsible rows with the amount,
 * the indicator value and a share bar; cut-off and indicator pickers; arrow-key navigation.
 */
import { useMemo, useRef, useState } from 'react';
import type { CalcSummary, IndicatorChoiceDto } from '../../../../shared/dto';
import { TEST_IDS } from '../../../../shared/testids';
import { EmptyState, Loading, LoadError } from '../../../components/EmptyState';
import { useInvoke } from '../../../lib/hooks';
import { formatNumber, formatPercent } from '../../../lib/format';
import { withUnit, type IndicatorState } from '../result-helpers';
import { Controls, parseCutoff, useDebounced } from './Controls';
import { flattenTree, nodeTitle, treeKeyAction, type TreeKey } from './tree';
import './network.css';

export interface ContributionViewProps {
  summary: CalcSummary;
  /** Result column index. */
  column: number;
  /** Shared with Process contribution; undefined without a method. */
  indicator: IndicatorChoiceDto | undefined;
  onIndicator: (change: Partial<IndicatorState>) => void;
}

const NAV_KEYS = new Set<string>([
  'ArrowDown',
  'ArrowUp',
  'ArrowRight',
  'ArrowLeft',
  'Home',
  'End',
]);

export function ContributionTree({
  summary,
  column,
  indicator,
  onIndicator,
}: ContributionViewProps) {
  const [cutoffText, setCutoffText] = useState('1');
  const [depthText, setDepthText] = useState('');
  const cutoffParsed = parseCutoff(cutoffText);
  const cutoff = useDebounced(cutoffParsed ?? 0.01);
  const depthNum = Number(depthText);
  const maxDepth = useDebounced(
    depthText !== '' && depthNum >= 1 ? Math.floor(depthNum) : undefined,
  );

  const query = useInvoke(
    'results:tree',
    [
      {
        calcId: summary.calcId,
        column,
        ...(indicator && { indicator }),
        cutoff,
        ...(maxDepth !== undefined && { maxDepth }),
      },
    ],
    [summary.calcId, column, indicator?.step, indicator?.category, cutoff, maxDepth],
    { skip: !indicator },
  );

  const { data, error, loading } = query;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [focusKey, setFocusKey] = useState('0');
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const rows = useMemo(() => (data ? flattenTree(data.root, collapsed) : []), [data, collapsed]);
  const activeKey = rows.some((r) => r.key === focusKey) ? focusKey : rows[0]?.key;

  const setExpanded = (key: string, expanded: boolean) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (expanded) next.delete(key);
      else next.add(key);
      return next;
    });

  const focusRow = (key: string) => {
    setFocusKey(key);
    rowRefs.current.get(key)?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent, index: number) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const row = rows[index];
      if (row?.expandable) {
        e.preventDefault();
        setExpanded(row.key, !row.expanded);
      }
      return;
    }
    if (!NAV_KEYS.has(e.key)) return;
    const action = treeKeyAction(rows, index, e.key as TreeKey);
    e.preventDefault();
    if (!action) return;
    if (action.setExpanded) setExpanded(action.setExpanded.key, action.setExpanded.expanded);
    focusRow(action.focus);
  };

  const unit = data?.indicator.unit ?? '';

  return (
    <div className="net-view" data-testid={TEST_IDS.contributionTree}>
      <Controls
        steps={summary.indicatorSteps}
        indicator={indicator}
        onIndicator={onIndicator}
        cutoffText={cutoffText}
        onCutoffText={setCutoffText}
      >
        <label className="net-control">
          <span className="field-label">Depth limit</span>
          <input
            className="input input-number"
            inputMode="numeric"
            placeholder="none"
            value={depthText}
            onChange={(e) => setDepthText(e.target.value)}
          />
        </label>
      </Controls>
      {!indicator ? (
        <EmptyState title="No indicators">
          This calculation has no method, so there is no tree.
        </EmptyState>
      ) : error ? (
        <LoadError message={error} onRetry={() => query.reload()} />
      ) : !data ? (
        <Loading />
      ) : (
        <div className={loading ? 'net-busy' : undefined}>
          {data.truncated && (
            <p className="muted">
              The tree is too large to show in full. Raise the cut-off or lower the depth limit to
              see the remaining branches.
            </p>
          )}
          <div role="tree" aria-label="Process tree" className="net-tree">
            {rows.map((r, i) => {
              const n = r.node;
              const w = Math.min(100, Math.abs(n.share) * 100);
              return (
                <div
                  key={r.key}
                  role="treeitem"
                  aria-level={r.depth + 1}
                  aria-expanded={r.expandable ? r.expanded : undefined}
                  tabIndex={r.key === activeKey ? 0 : -1}
                  ref={(el) => {
                    if (el) rowRefs.current.set(r.key, el);
                    else rowRefs.current.delete(r.key);
                  }}
                  className="net-tree-row"
                  data-testid={TEST_IDS.treeNode}
                  onFocus={() => setFocusKey(r.key)}
                  onKeyDown={(e) => onKeyDown(e, i)}
                >
                  <span className="net-tree-name" style={{ paddingLeft: r.depth * 18 }}>
                    {r.expandable ? (
                      <button
                        type="button"
                        tabIndex={-1}
                        className="net-twisty"
                        aria-label={r.expanded ? 'Collapse' : 'Expand'}
                        onClick={() => setExpanded(r.key, !r.expanded)}
                      >
                        {r.expanded ? '▾' : '▸'}
                      </button>
                    ) : (
                      <span className="net-twisty" aria-hidden="true" />
                    )}
                    <span className="net-product" title={nodeTitle(n)}>
                      {n.label}
                    </span>
                    {n.library !== '' && <span className="badge">{n.library}</span>}
                    {n.loop && (
                      <span
                        className="badge net-loop"
                        title="This process appears again further up"
                      >
                        loop
                      </span>
                    )}
                  </span>
                  <span className="net-num mono">
                    {n.activity >= 0 && `${formatNumber(n.amount)} ${n.unit}`}
                  </span>
                  <span className="net-num mono">{withUnit(formatNumber(n.value), unit)}</span>
                  <span className="net-share">
                    <span className="net-bar-track" aria-hidden="true">
                      <span
                        className={`net-bar ${n.share < 0 ? 'net-bar-neg' : ''}`}
                        style={{ width: `${w}%` }}
                      />
                    </span>
                    <span className="net-pct mono">{formatPercent(n.share, 3)}</span>
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
