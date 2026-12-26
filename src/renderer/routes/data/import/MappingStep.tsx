import { useEffect, useMemo, useState } from 'react';
import type { MethodSummary, ReviewFlow, ReviewGroup, ReviewRow } from '../../../../shared/dto';
import { TEST_IDS } from '../../../../shared/testids';
import { Loading, LoadError } from '../../../components/EmptyState';
import { useToasts } from '../../../components/Toasts';
import { VirtualList } from '../../../components/VirtualList';
import { useAiReady } from '../../../lib/ai';
import { formatRunCost } from '../../../lib/ai-format';
import { useEvent, useInvoke } from '../../../lib/hooks';
import { errorMessage, invoke } from '../../../lib/ipc';
import {
  acceptAllSuggestions,
  aiProposalDetails,
  aiSuggestKeys,
  applyDecision,
  decisionFor,
  decisionTarget,
  defaultGroup,
  filterRows,
  flowLabel,
  isAiProposal,
  makeDecision,
  parseFactor,
  REVIEW_GROUPS,
  ruleBadgeText,
  undoDecision,
} from './import-helpers';
import { loadLastMethod, saveLastMethod, type WizardMemory } from './import-store';

const ROW_HEIGHT = 68;

/** Step 3: classify the file's elementary flows against a method and record mapping decisions. */
export function MappingStep({
  sessionId,
  memory,
  onPatch,
  onBack,
  onCancel,
  onNext,
}: {
  sessionId: string;
  memory: WizardMemory;
  onPatch: (patch: Partial<WizardMemory>) => void;
  onBack: () => void;
  /** Closes the session (nothing is imported). */
  onCancel: () => void;
  onNext: () => void;
}) {
  const methods = useInvoke('method:list', [], []);
  const methodId = memory.methodId;
  const decisions = memory.decisions;

  // Default to the method used last time, if it still exists.
  useEffect(() => {
    if (methodId !== undefined || !methods.data) return;
    const last = loadLastMethod();
    if (last !== undefined && methods.data.some((m) => m.id === last)) onPatch({ methodId: last });
    // onPatch only writes to the store; it does not need to retrigger this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [methods.data, methodId]);

  const review = useInvoke(
    'import:review',
    [{ sessionId, methodId: methodId ?? 0 }],
    [sessionId, methodId],
    {
      skip: methodId === undefined,
    },
  );
  const rows = review.data?.rows;
  const counts = review.data?.counts;

  const [groupChoice, setGroup] = useState<ReviewGroup>();
  const group: ReviewGroup = groupChoice ?? (counts ? defaultGroup(counts) : 'suggested');
  const [text, setText] = useState('');
  const [choosing, setChoosing] = useState<ReviewRow>();

  const aiReady = useAiReady();
  const [aiRunning, setAiRunning] = useState(false);
  const [aiLabel, setAiLabel] = useState('');
  const [aiError, setAiError] = useState<string>();
  const [aiNote, setAiNote] = useState<string>();
  const [aiUsage, setAiUsage] = useState<string>();
  useEvent('ai:progress', (p) => {
    if (p.feature === 'suggest') setAiLabel(p.label);
  });

  const shown = useMemo(() => (rows ? filterRows(rows, group, text) : []), [rows, group, text]);

  function pickMethod(value: string) {
    const id = value === '' ? undefined : Number(value);
    if (id === methodId) return;
    // Decisions refer to the targets of one method.
    onPatch({ methodId: id, decisions: [] });
    setChoosing(undefined);
    setGroup(undefined);
    if (id !== undefined) saveLastMethod(id);
  }

  const unmatchedKeys = useMemo(() => (rows ? aiSuggestKeys(rows) : []), [rows]);

  async function suggest(keys: string[]) {
    if (methodId === undefined || keys.length === 0 || aiRunning) return;
    setAiRunning(true);
    setAiLabel('Starting…');
    setAiError(undefined);
    setAiNote(undefined);
    setAiUsage(undefined);
    try {
      const result = await invoke('ai:suggestMappings', { sessionId, methodId, keys });
      setAiUsage(formatRunCost(result.usage, result.costUsd));
      if (result.status !== 'ok' || result.proposals.length === 0) {
        setAiNote(result.message ?? 'No proposals for these flows.');
      }
      review.reload();
    } catch (e) {
      setAiError(errorMessage(e));
    } finally {
      setAiRunning(false);
    }
  }

  const decide = (d: ReturnType<typeof makeDecision>) =>
    onPatch({ decisions: applyDecision(decisions, d) });
  const undo = (key: string) => onPatch({ decisions: undoDecision(decisions, key) });

  return (
    <div className="imp-panel" data-testid={TEST_IDS.importStep('mapping')}>
      <p>
        Flows are mapped to a method’s flows when you calculate. The decisions you make here are
        saved as mapping rules and used for every later import and calculation.
      </p>
      <div className="imp-toolbar">
        <label className="field imp-method">
          <span className="field-label">Method to check against</span>
          <select
            className="select"
            data-testid={TEST_IDS.mappingMethod}
            value={methodId ?? ''}
            onChange={(e) => pickMethod(e.target.value)}
          >
            <option value="">Choose a method…</option>
            {(methods.data ?? []).map((m: MethodSummary) => (
              <option key={m.id} value={m.id}>
                {m.name} — {m.library}
              </option>
            ))}
          </select>
        </label>
      </div>
      {methods.error !== undefined && (
        <LoadError message={methods.error} onRetry={methods.reload} />
      )}
      {methodId === undefined && methods.data?.length === 0 && (
        <p className="muted">No methods are stored yet. You can skip this step.</p>
      )}

      {aiReady && aiRunning && (
        <div className="imp-ai-line" data-testid={TEST_IDS.mappingAiProgress} role="status">
          <span>{aiLabel}</span>
          <button
            type="button"
            className="btn btn-small"
            data-testid={TEST_IDS.mappingAiCancel}
            onClick={() => void invoke('ai:cancel', { feature: 'suggest' }).catch(() => undefined)}
          >
            Cancel
          </button>
        </div>
      )}
      {aiReady && aiError !== undefined && (
        <div className="imp-ai-line" data-testid={TEST_IDS.mappingAiError} role="alert">
          <span className="field-error">{aiError}</span>
          <button
            type="button"
            className="btn btn-small"
            onClick={() => void suggest(unmatchedKeys)}
          >
            Retry
          </button>
        </div>
      )}
      {aiReady && !aiRunning && aiError === undefined && aiNote !== undefined && (
        <p className="muted">{aiNote}</p>
      )}
      {aiReady && !aiRunning && aiUsage !== undefined && aiUsage !== '' && (
        <p className="muted" data-testid={TEST_IDS.mappingAiUsage}>
          {aiUsage}
        </p>
      )}

      {methodId !== undefined && review.loading && <Loading label="Checking flows…" />}
      {review.error !== undefined && <LoadError message={review.error} onRetry={review.reload} />}

      {review.data && rows && counts && !review.loading && (
        <>
          <div className="imp-toolbar">
            <div className="imp-tabs" role="tablist" aria-label="Flow groups">
              {REVIEW_GROUPS.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  role="tab"
                  aria-selected={group === g.id}
                  className={group === g.id ? 'imp-tab imp-tab-active' : 'imp-tab'}
                  data-testid={TEST_IDS.mappingGroup(g.id)}
                  onClick={() => setGroup(g.id)}
                >
                  {g.label}{' '}
                  <span className="badge" data-testid={TEST_IDS.mappingCount(g.id)}>
                    {counts[g.id]}
                  </span>
                </button>
              ))}
            </div>
            <input
              className="input imp-filter"
              type="search"
              placeholder="Filter by flow name"
              aria-label="Filter by flow name"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            {aiReady && (
              <button
                type="button"
                className="btn btn-small"
                data-testid={TEST_IDS.mappingSuggestAll}
                disabled={aiRunning || unmatchedKeys.length === 0}
                onClick={() => void suggest(unmatchedKeys)}
              >
                Suggest for unmatched
              </button>
            )}
            {group === 'suggested' && (
              <button
                type="button"
                className="btn btn-small"
                disabled={
                  !rows.some((r) => r.group === 'suggested' && !decisionFor(decisions, r.key))
                }
                onClick={() => onPatch({ decisions: acceptAllSuggestions(rows, decisions) })}
              >
                Accept all suggestions
              </button>
            )}
          </div>

          {shown.length === 0 ? (
            <p className="muted">No flows here.</p>
          ) : (
            <VirtualList
              className="imp-list"
              items={shown}
              rowHeight={ROW_HEIGHT}
              height={Math.min(360, shown.length * ROW_HEIGHT + 2)}
              label="Flows"
              rowKey={(r) => r.key}
              renderRow={(r) => (
                <MappingRow
                  row={r}
                  decision={decisionFor(decisions, r.key)}
                  onAccept={() => decide(makeDecision(r.key, 'accept'))}
                  onReject={() => decide(makeDecision(r.key, 'reject'))}
                  onChoose={() => setChoosing(r)}
                  onUndo={() => undo(r.key)}
                  aiReady={aiReady}
                  aiBusy={aiRunning}
                  onSuggest={() => void suggest([r.key])}
                />
              )}
            />
          )}

          {choosing && (
            <TargetPicker
              sessionId={sessionId}
              row={choosing}
              onClose={() => setChoosing(undefined)}
              onPick={(target, factor) => {
                decide(makeDecision(choosing.key, 'accept', target, factor));
                setChoosing(undefined);
              }}
            />
          )}
        </>
      )}

      <p className="muted imp-count-line">
        {decisions.length === 1
          ? '1 decision will be saved as a mapping rule.'
          : `${decisions.length} decisions will be saved as mapping rules.`}
      </p>

      <div className="imp-actions imp-footer">
        <button type="button" className="btn" data-testid={TEST_IDS.importBack} onClick={onBack}>
          Back
        </button>
        <button
          type="button"
          className="btn"
          data-testid={TEST_IDS.importCancel}
          onClick={onCancel}
        >
          Cancel
        </button>
        <span className="toolbar-spacer" />
        <button
          type="button"
          className="btn"
          data-testid={TEST_IDS.mappingSkip}
          onClick={() => {
            onPatch({ decisions: [] });
            onNext();
          }}
        >
          Skip
        </button>
        <button
          type="button"
          className="btn btn-primary"
          data-testid={TEST_IDS.importNext}
          onClick={onNext}
        >
          Next
        </button>
      </div>
    </div>
  );
}

function MappingRow({
  row,
  decision,
  onAccept,
  onReject,
  onChoose,
  onUndo,
  aiReady,
  aiBusy,
  onSuggest,
}: {
  row: ReviewRow;
  decision: ReturnType<typeof decisionFor>;
  onAccept: () => void;
  onReject: () => void;
  onChoose: () => void;
  onUndo: () => void;
  aiReady: boolean;
  aiBusy: boolean;
  onSuggest: () => void;
}) {
  const target = decision ? decisionTarget(row, decision) : undefined;
  return (
    <div className="imp-row" data-testid={TEST_IDS.mappingRow}>
      <div className="imp-src">
        <div className="imp-name" title={row.source.name}>
          {row.source.name}
        </div>
        <div className="muted imp-meta">
          {[
            row.source.context,
            row.source.unit,
            `${row.uses.toLocaleString()} ${row.uses === 1 ? 'use' : 'uses'}`,
          ]
            .filter((s) => s !== '')
            .join(' · ')}
        </div>
      </div>
      <div className={!decision && isAiProposal(row) ? 'imp-res imp-res-ai' : 'imp-res'}>
        {decision ? (
          <>
            <span>
              {decision.action === 'reject'
                ? 'Rejected'
                : `Maps to ${target ? flowLabel(target) : 'the suggestion'}${
                    decision.factor !== undefined ? ` × ${decision.factor}` : ''
                  }`}
            </span>
            <button type="button" className="btn btn-small" onClick={onUndo}>
              Undo
            </button>
          </>
        ) : row.group === 'matched' ? (
          <>
            {row.target && <span>{flowLabel(row.target)}</span>}
            {row.via !== undefined && (
              <span className="badge" data-testid={TEST_IDS.mappingRuleBadge}>
                {ruleBadgeText(row)}
              </span>
            )}
            {row.factor !== undefined && row.factor !== 1 && (
              <span className="muted">× {row.factor}</span>
            )}
          </>
        ) : row.group === 'suggested' && row.proposal ? (
          <>
            {isAiProposal(row) ? (
              <AiProposalText row={row} />
            ) : (
              <span>
                {flowLabel(row.proposal.target)}{' '}
                <span className="muted">
                  ({row.proposal.origin}
                  {row.proposal.confidence !== undefined
                    ? `, ${Math.round(row.proposal.confidence * 100)}%`
                    : ''}
                  )
                </span>
              </span>
            )}
            <button
              type="button"
              className="btn btn-small"
              data-testid={TEST_IDS.mappingAccept}
              onClick={onAccept}
            >
              Accept
            </button>
            <button
              type="button"
              className="btn btn-small"
              data-testid={TEST_IDS.mappingReject}
              onClick={onReject}
            >
              Reject
            </button>
            <button
              type="button"
              className="btn btn-small"
              data-testid={TEST_IDS.mappingChoose}
              onClick={onChoose}
            >
              Choose…
            </button>
          </>
        ) : (
          <>
            {aiReady && row.group === 'unmatched' && (
              <button
                type="button"
                className="btn btn-small"
                data-testid={TEST_IDS.mappingSuggest}
                disabled={aiBusy}
                onClick={onSuggest}
              >
                Suggest
              </button>
            )}
            <button
              type="button"
              className="btn btn-small"
              data-testid={TEST_IDS.mappingChoose}
              onClick={onChoose}
            >
              Choose…
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function AiProposalText({ row }: { row: ReviewRow }) {
  if (!row.proposal) return null;
  const d = aiProposalDetails(row);
  const extras = [
    d.confidencePct !== undefined ? `${d.confidencePct}%` : '',
    d.proxy ? 'proxy' : '',
    d.factorText ?? '',
    d.unitChange ?? '',
    d.contextChange ?? '',
  ].filter((t) => t !== '');
  return (
    <div className="imp-ai">
      <div className="imp-ai-head" title={flowLabel(row.proposal.target)}>
        <span className="badge" data-testid={TEST_IDS.mappingAiBadge}>
          AI
        </span>{' '}
        {flowLabel(row.proposal.target)}
        {extras.length > 0 && <span className="muted"> · {extras.join(' · ')}</span>}
      </div>
      {row.proposal.rationale && (
        <div
          className="muted imp-ai-rationale"
          data-testid={TEST_IDS.mappingAiRationale}
          title={row.proposal.rationale}
        >
          {row.proposal.rationale}
        </div>
      )}
    </div>
  );
}

function TargetPicker({
  sessionId,
  row,
  onClose,
  onPick,
}: {
  sessionId: string;
  row: ReviewRow;
  onClose: () => void;
  onPick: (target: ReviewFlow, factor: number | undefined) => void;
}) {
  const toasts = useToasts();
  const [text, setText] = useState('');
  const [factorText, setFactorText] = useState('');
  const [options, setOptions] = useState<ReviewFlow[]>([]);
  const [error, setError] = useState<string>();
  const factor = parseFactor(factorText);

  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      invoke('import:targets', { sessionId, text: text.trim(), limit: 50 })
        .then((r) => {
          if (!live) return;
          setOptions(r);
          setError(undefined);
        })
        .catch((e: unknown) => {
          if (live) setError(errorMessage(e));
        });
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [sessionId, text]);

  return (
    <div className="imp-picker" role="dialog" aria-label="Choose a target flow">
      <div className="imp-picker-head">
        <strong>Choose a target for {flowLabel(row.source)}</strong>
        <button type="button" className="btn btn-small btn-ghost" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="imp-toolbar">
        <input
          className="input imp-filter"
          type="search"
          placeholder="Search by name or CAS"
          aria-label="Search target flows"
          data-testid={TEST_IDS.mappingTargetSearch}
          value={text}
          autoFocus
          onChange={(e) => setText(e.target.value)}
        />
        <label className="field imp-factor">
          <span className="field-label">Conversion factor (blank: from the units)</span>
          <input
            className={factor === null ? 'input input-number input-invalid' : 'input input-number'}
            inputMode="decimal"
            value={factorText}
            onChange={(e) => setFactorText(e.target.value)}
          />
        </label>
      </div>
      {error !== undefined && <LoadError message={error} />}
      {factor === null && <p className="field-error">The factor must be a number above zero.</p>}
      <div className="imp-options">
        {options.length === 0 && error === undefined && <p className="muted">No flows found.</p>}
        {options.map((o, i) => (
          <button
            key={`${o.list}|${o.name}|${o.context}|${o.unit}|${i}`}
            type="button"
            className="imp-option"
            data-testid={TEST_IDS.mappingTargetOption}
            disabled={factor === null}
            onClick={() => {
              if (factor === null) {
                toasts.error('The factor must be a number above zero.');
                return;
              }
              onPick(o, factor);
            }}
          >
            <span>{o.name}</span>
            <span className="muted">
              {[o.context, o.unit, o.cas ? `CAS ${o.cas}` : ''].filter((s) => s !== '').join(' · ')}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
