/**
 * The process network of one result column (from `results:network`), drawn as a layered SVG graph:
 * suppliers below consumers, node boxes with the cumulative value and share, edge width by share.
 */
import { useMemo, useState } from 'react';
import { MAX_NETWORK_NODES } from '../../../../shared/dto';
import { TEST_IDS } from '../../../../shared/testids';
import { EmptyState, Loading, LoadError } from '../../../components/EmptyState';
import { ChartFrame } from '../../../charts/ChartFrame';
import { ellipsize } from '../../../charts/scale';
import { useInvoke } from '../../../lib/hooks';
import { formatNumber, formatPercent } from '../../../lib/format';
import { STEP_LABELS } from '../IndicatorPicker';
import { percentText, withUnit } from '../result-helpers';
import type { ContributionViewProps } from './ContributionTree';
import { Controls, parseCutoff, useDebounced } from './Controls';
import { hiddenNote } from './hidden-note';
import { edgePath, layoutNetwork } from './layout';
import { nodeTitle } from './tree';
import './network.css';

const NODE_W = 176;
const NODE_H = 58;
const PAD = 16;
const LAYOUT = { nodeWidth: NODE_W, nodeHeight: NODE_H, gapX: 24, gapY: 56 };

export function edgeStrokeWidth(share: number): number {
  return Math.min(10, Math.max(1, Math.abs(share) * 12));
}

export function NetworkGraph({ summary, column, indicator, onIndicator }: ContributionViewProps) {
  const [cutoffText, setCutoffText] = useState('1');
  const [maxText, setMaxText] = useState('40');
  const cutoff = useDebounced(parseCutoff(cutoffText) ?? 0.01);
  const maxNum = Number(maxText);
  const maxNodes = useDebounced(
    maxText !== '' && maxNum >= 1 ? Math.min(MAX_NETWORK_NODES, Math.floor(maxNum)) : 40,
  );

  const query = useInvoke(
    'results:network',
    [{ calcId: summary.calcId, column, ...(indicator && { indicator }), cutoff, maxNodes }],
    [summary.calcId, column, indicator?.step, indicator?.category, cutoff, maxNodes],
    { skip: !indicator },
  );

  const { data, error, loading } = query;
  const layout = useMemo(() => {
    if (!data) return undefined;
    return layoutNetwork(
      data.nodes.map((n) => n.activity),
      data.edges.map((e) => ({ from: e.from, to: e.to })),
      data.root,
      LAYOUT,
    );
  }, [data]);

  const placed = useMemo(() => new Map(layout?.nodes.map((n) => [n.id, n]) ?? []), [layout]);
  const unit = data?.indicator.unit ?? '';
  const note = data && hiddenNote(data);
  const indicatorName =
    indicator && [STEP_LABELS[indicator.step], indicator.category].filter(Boolean).join(': ');

  return (
    <div className="net-view" data-testid={TEST_IDS.networkGraph}>
      <Controls
        steps={summary.indicatorSteps}
        indicator={indicator}
        onIndicator={onIndicator}
        cutoffText={cutoffText}
        onCutoffText={setCutoffText}
      >
        <label className="net-control">
          <span className="field-label">Max nodes</span>
          <input
            className="input input-number"
            inputMode="numeric"
            value={maxText}
            onChange={(e) => setMaxText(e.target.value)}
          />
        </label>
      </Controls>
      {!indicator ? (
        <EmptyState title="No indicators">
          This calculation has no method, so there is no network.
        </EmptyState>
      ) : error ? (
        <LoadError message={error} onRetry={() => query.reload()} />
      ) : !data || !layout ? (
        <Loading />
      ) : data.nodes.length === 0 ? (
        <EmptyState title="No processes to show">
          Lower the cut-off to see more of the network.
        </EmptyState>
      ) : (
        <>
          {note && (
            <p className="muted net-hidden" data-testid={TEST_IDS.networkHidden}>
              {note}
            </p>
          )}
          <ChartFrame
            id="network"
            title={`Network, ${indicatorName}${unit ? ` (${unit})` : ''}, ${summary.columns[column] ?? 'Total'}`}
            fileLabel="Network"
            pictureNote={[
              `Cut-off ${percentText(cutoff)}, Max nodes ${maxNodes}`,
              ...(note ? [note] : []),
            ].join('. ')}
            busy={loading}
          >
            <div className={`net-scroll${loading ? ' net-busy' : ''}`}>
              <svg
                className="net-svg"
                width={layout.width + 2 * PAD}
                height={layout.height + 2 * PAD}
                role="group"
                aria-label="Process network"
              >
                <g transform={`translate(${PAD} ${PAD})`}>
                  {data.edges.map((e, i) => {
                    const a = placed.get(e.from);
                    const b = placed.get(e.to);
                    if (!a || !b || e.from === e.to) return null;
                    const neg = e.share < 0 || e.amount < 0;
                    return (
                      <path
                        key={i}
                        className={`net-edge${neg ? ' net-edge-neg' : ''}`}
                        d={edgePath(a, b, NODE_W, NODE_H)}
                        strokeWidth={edgeStrokeWidth(e.share)}
                      >
                        <title>{`${withUnit(formatNumber(e.cumulative), unit)} (${formatPercent(e.share, 3)})`}</title>
                      </path>
                    );
                  })}
                  {data.nodes.map((n) => {
                    const p = placed.get(n.activity);
                    if (!p) return null;
                    const w = Math.min(1, Math.abs(n.share)) * (NODE_W - 16);
                    return (
                      <g
                        key={n.activity}
                        data-testid={TEST_IDS.networkNode}
                        className={`net-node${n.activity === data.root ? ' net-node-root' : ''}${n.connector ? ' net-node-connector' : ''}`}
                        transform={`translate(${p.x} ${p.y})`}
                        tabIndex={0}
                        role="img"
                        aria-label={`${n.label}, ${withUnit(formatNumber(n.cumulative), unit)}, ${formatPercent(n.share, 3)}`}
                      >
                        <title>{`${n.activity < 0 ? n.product : `${nodeTitle(n)} (${n.library})\n${formatNumber(n.amount)} ${n.unit}`}\nCumulative ${withUnit(formatNumber(n.cumulative), unit)}\nDirect ${withUnit(formatNumber(n.direct), unit)}${n.connector ? '\nShown only to link other processes' : ''}`}</title>
                        <rect className="net-node-box" width={NODE_W} height={NODE_H} rx={6} />
                        <text className="net-node-name" x={8} y={18}>
                          {ellipsize(n.label, 25)}
                        </text>
                        <text className="net-node-value" x={8} y={34}>
                          {withUnit(formatNumber(n.cumulative, 3), unit)}
                        </text>
                        <text className="net-node-value" x={NODE_W - 8} y={34} textAnchor="end">
                          {formatPercent(n.share, 3)}
                        </text>
                        <rect
                          className="net-node-track"
                          x={8}
                          y={NODE_H - 10}
                          width={NODE_W - 16}
                          height={4}
                          rx={2}
                        />
                        <rect
                          className={`net-node-bar${n.share < 0 ? ' net-node-bar-neg' : ''}`}
                          x={8}
                          y={NODE_H - 10}
                          width={w}
                          height={4}
                          rx={2}
                        />
                      </g>
                    );
                  })}
                </g>
              </svg>
            </div>
          </ChartFrame>
        </>
      )}
    </div>
  );
}
