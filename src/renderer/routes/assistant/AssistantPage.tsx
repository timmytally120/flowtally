import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import type {
  AiAnswer,
  AiAskRequest,
  AiDecideResult,
  AiFeature,
  ProcessSummary,
} from '../../../shared/dto';
import { ASSISTANT_TABS, LINKS, TEST_IDS, type AssistantTab } from '../../../shared/testids';
import { EmptyState, Loading } from '../../components/EmptyState';
import { useToasts } from '../../components/Toasts';
import { useAiStatus } from '../../lib/ai';
import { useEvent, useInvoke } from '../../lib/hooks';
import { errorMessage, invoke } from '../../lib/ipc';
import { ActivityTab } from './ActivityTab';
import { AnswerFooter, AnswerText, ProposalList } from './AnswerView';
import './assistant.css';

type RunFeature = Exclude<AiFeature, 'suggest'>;

const TAB_FEATURE: Partial<Record<AssistantTab, RunFeature>> = {
  search: 'search',
  equivalents: 'equivalents',
  'map-gaps': 'map-gaps',
};

function tabOf(raw: string | null): AssistantTab {
  return ASSISTANT_TABS.find((t) => t.path === raw)?.path ?? 'search';
}

/** The "Find & map data" assistant. It only proposes; nothing is saved without a decision. */
export function AssistantPage() {
  const status = useAiStatus();
  const toasts = useToasts();
  const [params, setParams] = useSearchParams();
  const tab = tabOf(params.get('tab'));
  const equivalentOfRaw = Number(params.get('equivalentOf'));
  const equivalentOf =
    params.get('equivalentOf') !== null && Number.isInteger(equivalentOfRaw)
      ? equivalentOfRaw
      : undefined;

  const [answers, setAnswers] = useState<Partial<Record<RunFeature, AiAnswer>>>({});
  const [errors, setErrors] = useState<Partial<Record<RunFeature, string>>>({});
  const [lastReq, setLastReq] = useState<Partial<Record<RunFeature, AiAskRequest>>>({});
  const [running, setRunning] = useState<RunFeature>();
  const [progress, setProgress] = useState<Partial<Record<RunFeature, string>>>({});
  const [decisions, setDecisions] = useState<Record<string, AiDecideResult>>({});
  const [decidingId, setDecidingId] = useState<string>();
  const [activityKey, setActivityKey] = useState(0);

  const [query, setQuery] = useState('');
  const [methodId, setMethodId] = useState<number>();
  const [libraryId, setLibraryId] = useState<number>();

  useEvent('ai:progress', (p) => {
    if (p.feature !== 'suggest') setProgress((m) => ({ ...m, [p.feature]: p.label }));
  });

  const selectTab = (next: AssistantTab) => {
    const q = new URLSearchParams(params);
    q.set('tab', next);
    setParams(q, { replace: true });
  };

  const run = async (req: AiAskRequest) => {
    const f: RunFeature = req.feature;
    setRunning(f);
    setLastReq((m) => ({ ...m, [f]: req }));
    setErrors((m) => ({ ...m, [f]: undefined }));
    setProgress((m) => ({ ...m, [f]: 'Starting…' }));
    try {
      const answer = await invoke('ai:ask', req);
      setAnswers((m) => ({ ...m, [f]: answer }));
    } catch (e) {
      setErrors((m) => ({ ...m, [f]: errorMessage(e) }));
    } finally {
      setRunning(undefined);
      setActivityKey((k) => k + 1);
    }
  };

  const cancel = (f: RunFeature) => {
    invoke('ai:cancel', { feature: f }).catch((e: unknown) => toasts.error(e, 'Cancel'));
  };

  const decide = async (proposalId: string, action: 'accept' | 'reject') => {
    setDecidingId(proposalId);
    try {
      const r = await invoke('ai:decide', { proposalId, action });
      setDecisions((m) => ({ ...m, [proposalId]: r }));
      setActivityKey((k) => k + 1);
    } catch (e) {
      toasts.error(e, action === 'accept' ? 'Accept' : 'Reject');
    } finally {
      setDecidingId(undefined);
    }
  };

  if (!status) {
    return (
      <section className="screen" data-testid={TEST_IDS.assistantPage}>
        <h1 data-testid={TEST_IDS.routeTitle}>Assistant</h1>
        <Loading />
      </section>
    );
  }
  if (!status.ready) {
    return (
      <section className="screen" data-testid={TEST_IDS.assistantPage}>
        <h1 data-testid={TEST_IDS.routeTitle}>Assistant</h1>
        <div data-testid={TEST_IDS.assistantSetup}>
          <EmptyState
            title="Set up the assistant first"
            action={<Link to={LINKS.settings()}>Open Settings</Link>}
          >
            Turn the assistant on and store an API key in Settings to use it.
          </EmptyState>
        </div>
      </section>
    );
  }

  const feature = TAB_FEATURE[tab];
  const runBar = feature && (
    <RunStatus
      feature={feature}
      running={running === feature}
      error={errors[feature]}
      progress={progress[feature]}
      answer={answers[feature]}
      onCancel={() => cancel(feature)}
      onRetry={() => {
        const req = lastReq[feature];
        if (req) void run(req);
      }}
    />
  );

  return (
    <section className="screen asst-screen" data-testid={TEST_IDS.assistantPage}>
      <h1 data-testid={TEST_IDS.routeTitle}>Assistant</h1>
      <p className="muted">
        Ask in plain words. The assistant only proposes; nothing changes until you accept it.
      </p>
      <div className="tabs" role="tablist" aria-label="Assistant">
        {ASSISTANT_TABS.map((t) => (
          <button
            key={t.path}
            type="button"
            role="tab"
            id={`asst-tab-${t.path}`}
            aria-selected={tab === t.path}
            aria-controls="asst-panel"
            className="tab"
            data-testid={TEST_IDS.assistantTab(t.path)}
            onClick={() => selectTab(t.path)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div
        className="asst-body"
        role="tabpanel"
        id="asst-panel"
        aria-labelledby={`asst-tab-${tab}`}
      >
        {tab === 'search' && (
          <>
            <form
              className="toolbar"
              onSubmit={(e) => {
                e.preventDefault();
                if (query.trim() && !running) void run({ feature: 'search', text: query.trim() });
              }}
            >
              <input
                className="input asst-query"
                type="text"
                value={query}
                aria-label="Question"
                placeholder="e.g. a wood pellet boiler process for Europe"
                data-testid={TEST_IDS.assistantQuery}
                onChange={(e) => setQuery(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={!query.trim() || running !== undefined}
                data-testid={TEST_IDS.assistantAsk}
              >
                Ask
              </button>
            </form>
            {runBar}
            <AnswerBlock answer={answers.search} />
          </>
        )}
        {tab === 'equivalents' && (
          <>
            <EquivalentsPick
              processId={equivalentOf}
              running={running !== undefined}
              onPick={(id) => {
                const q = new URLSearchParams(params);
                q.set('tab', 'equivalents');
                if (id === undefined) q.delete('equivalentOf');
                else q.set('equivalentOf', String(id));
                setParams(q, { replace: true });
              }}
              onRun={(id) => void run({ feature: 'equivalents', processId: id })}
            />
            {runBar}
            <AnswerBlock answer={answers.equivalents} />
          </>
        )}
        {tab === 'map-gaps' && (
          <>
            <MapGapsForm
              methodId={methodId}
              libraryId={libraryId}
              disabled={running !== undefined}
              onMethod={setMethodId}
              onLibrary={setLibraryId}
              onRun={(m, l) =>
                void run({
                  feature: 'map-gaps',
                  methodId: m,
                  ...(l !== undefined ? { libraryId: l } : {}),
                })
              }
            />
            {runBar}
            <AnswerBlock
              answer={answers['map-gaps']}
              extra={
                answers['map-gaps'] && (
                  <ProposalList
                    answer={answers['map-gaps']}
                    decisions={decisions}
                    busyId={decidingId}
                    onDecide={(id, a) => void decide(id, a)}
                  />
                )
              }
            />
          </>
        )}
        {tab === 'activity' && <ActivityTab reloadKey={activityKey} />}
      </div>
    </section>
  );
}

function RunStatus({
  feature,
  running,
  error,
  progress,
  answer,
  onCancel,
  onRetry,
}: {
  feature: RunFeature;
  running: boolean;
  error?: string;
  progress?: string;
  answer?: AiAnswer;
  onCancel: () => void;
  onRetry: () => void;
}) {
  void feature;
  return (
    <div className="asst-run">
      {running && (
        <div className="toolbar">
          <span className="muted" role="status" data-testid={TEST_IDS.assistantProgress}>
            {progress ?? 'Working…'}
          </span>
          <button
            type="button"
            className="btn btn-small"
            data-testid={TEST_IDS.assistantCancel}
            onClick={onCancel}
          >
            Cancel
          </button>
        </div>
      )}
      {error && !running && (
        <div className="banner banner-error" role="alert" data-testid={TEST_IDS.assistantError}>
          <span>{error}</span>
          <button type="button" className="btn btn-small" onClick={onRetry}>
            Retry
          </button>
        </div>
      )}
      {answer && !running && !error && <AnswerFooter answer={answer} />}
    </div>
  );
}

function AnswerBlock({ answer, extra }: { answer?: AiAnswer; extra?: React.ReactNode }) {
  if (!answer) return null;
  return (
    <div className="asst-answer" data-testid={TEST_IDS.assistantAnswer}>
      <AnswerText answer={answer} />
      {extra}
    </div>
  );
}

function EquivalentsPick({
  processId,
  running,
  onPick,
  onRun,
}: {
  processId?: number;
  running: boolean;
  onPick: (id: number | undefined) => void;
  onRun: (id: number) => void;
}) {
  const toasts = useToasts();
  const doc = useInvoke('process:get', [{ id: processId ?? 0 }], [processId], {
    skip: processId === undefined,
  });
  const [text, setText] = useState('');
  const [hits, setHits] = useState<ProcessSummary[]>([]);
  const [searched, setSearched] = useState(false);

  const search = async () => {
    if (!text.trim()) return;
    try {
      setHits(await invoke('search:processes', { text: text.trim(), limit: 20 }));
      setSearched(true);
    } catch (e) {
      toasts.error(e, 'Search processes');
    }
  };

  if (processId !== undefined) {
    return (
      <div className="toolbar">
        <span>
          {doc.data
            ? `${doc.data.process.name} [${doc.data.library}]`
            : doc.error
              ? doc.error
              : 'Loading…'}
        </span>
        <button
          type="button"
          className="btn btn-primary"
          disabled={running || !doc.data}
          data-testid={TEST_IDS.assistantAsk}
          onClick={() => onRun(processId)}
        >
          Find equivalents
        </button>
        <button type="button" className="btn" onClick={() => onPick(undefined)}>
          Choose another
        </button>
      </div>
    );
  }
  return (
    <div>
      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <input
          className="input asst-query"
          type="text"
          value={text}
          aria-label="Find a process"
          placeholder="Search for the process to find equivalents of"
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="btn" disabled={!text.trim()}>
          Search
        </button>
      </form>
      {searched && hits.length === 0 && <p className="muted">No processes found.</p>}
      <ul className="asst-hits">
        {hits.map((h) => (
          <li key={h.id}>
            <button type="button" className="btn btn-small" onClick={() => onPick(h.id)}>
              {h.name} [{h.library}]
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function MapGapsForm({
  methodId,
  libraryId,
  disabled,
  onMethod,
  onLibrary,
  onRun,
}: {
  methodId?: number;
  libraryId?: number;
  disabled: boolean;
  onMethod: (id: number | undefined) => void;
  onLibrary: (id: number | undefined) => void;
  onRun: (methodId: number, libraryId?: number) => void;
}) {
  const methods = useInvoke('method:list', [], [], { refreshOn: 'all' });
  const libs = useInvoke('library:list', [], [], { refreshOn: 'all' });
  const num = (v: string) => (v === '' ? undefined : Number(v));
  return (
    <div className="toolbar">
      <label className="field">
        <span className="field-label">Method</span>
        <select
          className="select"
          value={methodId ?? ''}
          data-testid={TEST_IDS.assistantMethod}
          onChange={(e) => onMethod(num(e.target.value))}
        >
          <option value="">Choose a method…</option>
          {(methods.data ?? []).map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} [{m.library}]
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">Library (optional)</span>
        <select
          className="select"
          value={libraryId ?? ''}
          data-testid={TEST_IDS.assistantLibrary}
          onChange={(e) => onLibrary(num(e.target.value))}
        >
          <option value="">All libraries</option>
          {(libs.data ?? []).map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className="btn btn-primary"
        disabled={disabled || methodId === undefined}
        data-testid={TEST_IDS.assistantAsk}
        onClick={() => methodId !== undefined && onRun(methodId, libraryId)}
      >
        Run
      </button>
    </div>
  );
}
