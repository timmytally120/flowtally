import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import type { ImportSessionState } from '../../../../shared/dto';
import { LINKS, TEST_IDS } from '../../../../shared/testids';
import { Loading } from '../../../components/EmptyState';
import { useToasts } from '../../../components/Toasts';
import { useEvent, useInvoke } from '../../../lib/hooks';
import { invoke } from '../../../lib/ipc';
import { DestinationStep } from './DestinationStep';
import { DoneStep } from './DoneStep';
import { FileStep } from './FileStep';
import {
  buildCommitRequest,
  shouldStartPreset,
  stepAfterPreview,
  stepBeforeDestination,
  stepForSession,
  WIZARD_STEPS,
  type WizardStep,
} from './import-helpers';
import { forgetMemory, getMemory, patchMemory, type WizardMemory } from './import-store';
import { MappingStep } from './MappingStep';
import { PreviewStep } from './PreviewStep';
import './import.css';

/** Data → Import: file, preview, flow mapping, destination, import. */
export function ImportWizard() {
  const toasts = useToasts();
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const presetPath = search.get('path') ?? undefined;
  const presetCatalog = search.get('catalog') ?? undefined;

  const [session, setSession] = useState<ImportSessionState>();
  const [loaded, setLoaded] = useState(false);
  const [starting, setStarting] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const sessionRef = useRef(session);
  useEffect(() => {
    sessionRef.current = session;
  });
  const handledPreset = useRef<string>();

  const catalog = useInvoke('catalog:list', [], [], { skip: presetCatalog === undefined });
  const catalogName = catalog.data?.find((c) => c.entry.id === presetCatalog)?.entry.name;

  const refresh = useCallback(async () => {
    try {
      const s = await invoke('import:state');
      setSession(s);
      return s;
    } catch (e) {
      toasts.error(e, 'Could not read the import state');
      return undefined;
    }
    // toasts is stable for the provider's lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const start = useCallback(
    async (path: string) => {
      setStarting(true);
      try {
        const old = sessionRef.current;
        if (old) forgetMemory(old.sessionId);
        await invoke('import:preview', {
          path,
          ...(presetCatalog !== undefined && { catalogId: presetCatalog }),
        });
        await refresh();
      } catch (e) {
        toasts.error(e, 'Could not read the file');
        await refresh();
      } finally {
        setStarting(false);
      }
    },
    // toasts is stable; refresh is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [presetCatalog, refresh],
  );

  // Resume the session in main, then act on a URL preset.
  useEffect(() => {
    let live = true;
    void (async () => {
      const s = await refresh();
      if (!live) return;
      setLoaded(true);
      if (presetPath !== undefined && handledPreset.current !== presetPath) {
        handledPreset.current = presetPath;
        // The path is consumed: going back to this tab later must not restart the import.
        setSearch(
          (p) => {
            const next = new URLSearchParams(p);
            next.delete('path');
            return next;
          },
          { replace: true },
        );
        if (shouldStartPreset(s, presetPath)) await start(presetPath);
      }
    })();
    return () => {
      live = false;
    };
    // Runs on mount and when a new preset path arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetPath]);

  useEvent('import:progress', (p) => {
    setSession((s) =>
      s && s.sessionId === p.sessionId
        ? { ...s, phase: p.phase, ...(p.fraction !== undefined ? { fraction: p.fraction } : {}) }
        : s,
    );
  });

  useEvent('import:done', (d) => {
    const s = sessionRef.current;
    if (!s || s.sessionId !== d.sessionId) return;
    if (d.status === 'cancelled') {
      // Decisions are saved as rules before the import itself, so they stay.
      const hadDecisions = getMemory(s.sessionId).decisions.length > 0;
      forgetMemory(s.sessionId);
      setSession(undefined);
      setCommitting(false);
      if (d.step === 'commit') {
        toasts.info(
          hadDecisions
            ? 'Import cancelled: no data was imported. Your mapping decisions were kept as rules.'
            : 'Import cancelled: no data was imported.',
        );
      }
      return;
    }
    if (d.status === 'error') {
      setSession({ ...s, phase: 'failed', error: d.error ?? 'The import failed.' });
    } else if (d.step === 'preview') {
      setSession({ ...s, phase: 'ready', ...(d.preview && { preview: d.preview }) });
    } else {
      setSession({ ...s, phase: 'done', ...(d.result && { result: d.result }) });
    }
    setCommitting(false);
  });

  const sessionId = session?.sessionId;
  const memory: WizardMemory = sessionId ? getMemory(sessionId) : { decisions: [] };
  const step: WizardStep = stepForSession(session, memory.step);

  function patch(p: Partial<WizardMemory>) {
    if (!sessionId) return;
    patchMemory(sessionId, p);
    bump();
  }

  async function cancel() {
    const s = sessionRef.current;
    if (!s) return;
    try {
      await invoke('import:cancel', { sessionId: s.sessionId });
    } catch (e) {
      // A finished or failed session may already be gone in main.
      if (s.phase === 'reading' || s.phase === 'saving') toasts.error(e, 'Could not cancel');
    }
    // While saving, the commit may still finish first: wait for main's import:done event.
    if (s.phase === 'saving') return;
    forgetMemory(s.sessionId);
    setSession(undefined);
    setCommitting(false);
  }

  async function commit(destination: { name: string; kind: 'project' | 'library' | 'aggregated' }) {
    if (!session) return;
    setCommitting(true);
    try {
      await invoke(
        'import:commit',
        buildCommitRequest(
          session.sessionId,
          destination,
          memory.decisions,
          memory.replaceParameters,
        ),
      );
      setSession((s) =>
        s && s.phase !== 'done' && s.phase !== 'failed' ? { ...s, phase: 'saving' } : s,
      );
      await refresh();
    } catch (e) {
      setCommitting(false);
      toasts.error(e, 'Could not start the import');
    }
  }

  const preview = session?.preview;

  return (
    <div className="imp-root" data-testid={TEST_IDS.importWizard}>
      <ol className="imp-stepper" aria-label="Import steps">
        {WIZARD_STEPS.map((s, i) => (
          <li
            key={s.id}
            className={s.id === step ? 'imp-stepper-item imp-stepper-current' : 'imp-stepper-item'}
            aria-current={s.id === step ? 'step' : undefined}
          >
            <span className="imp-stepper-num">{i + 1}</span> {s.label}
          </li>
        ))}
      </ol>

      {!loaded ? (
        <Loading />
      ) : step === 'file' ? (
        <FileStep
          catalogId={presetCatalog}
          catalogName={catalogName}
          busy={starting}
          onChosen={(path) => void start(path)}
        />
      ) : step === 'preview' && session ? (
        <PreviewStep
          session={session}
          onCancel={() => void cancel()}
          onNext={() => preview && patch({ step: stepAfterPreview(preview) })}
        />
      ) : step === 'mapping' && session ? (
        <MappingStep
          sessionId={session.sessionId}
          memory={memory}
          onPatch={patch}
          onBack={() => patch({ step: 'preview' })}
          onCancel={() => void cancel()}
          onNext={() => patch({ step: 'destination' })}
        />
      ) : step === 'destination' && session && preview ? (
        <DestinationStep
          preview={preview}
          decisions={memory.decisions}
          choice={memory.destination}
          onChoice={(destination) => patch({ destination })}
          replaceParameters={memory.replaceParameters ?? []}
          onReplaceParameters={(replaceParameters) => patch({ replaceParameters })}
          committing={committing}
          onBack={() => patch({ step: stepBeforeDestination(preview) })}
          onCancel={() => void cancel()}
          onConfirm={(d) => void commit(d)}
        />
      ) : session ? (
        <DoneStep
          session={session}
          onCancel={() => void cancel()}
          onAnother={() => void cancel()}
          onOpenLibrary={() => void navigate('/explorer')}
          onOpenHistory={(id) => void navigate(LINKS.importRecord(id))}
        />
      ) : (
        <Loading />
      )}
    </div>
  );
}
