import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { AppInfo } from '../../shared/ipc';
import type {
  CalcDone,
  CalcProgress,
  CalcRequest,
  ChangeKind,
  EditChanged,
  EditState,
  OpenDbRequest,
} from '../../shared/dto';
import {
  discardStashedDrafts,
  stashedDraftRevived,
  stashedDraftsGone,
  stashedLibraryGone,
  stashedObjects,
} from './draft';
import { invoke } from './ipc';

/** Change counters: per edited kind, `db` (another database) and `data` (an import, a library
 * rename or delete, new mapping rules: every screen reloads). */
export type Versions = Record<ChangeKind | 'db' | 'data', number>;

export interface CalcRun {
  calcId: string;
  /** The setup name, for lists and titles. */
  name: string;
  /** What was asked for, so it can be calculated again. */
  request?: CalcRequest;
  /** Main no longer keeps the result: only the newest few are. */
  dropped?: true;
  startedAt: number;
  progress?: CalcProgress;
  done?: CalcDone;
}

export interface AppStateValue {
  info: AppInfo | undefined;
  infoError: string | undefined;
  edit: EditState;
  versions: Versions;
  /** Calculations of this session, newest first. */
  calcs: CalcRun[];
  calc: (calcId: string) => CalcRun | undefined;
  runCalc: (request: CalcRequest) => Promise<string>;
  cancelCalc: (calcId: string) => Promise<void>;
  undo: () => Promise<EditChanged>;
  redo: () => Promise<EditChanged>;
  /** `undefined` when the dialog was cancelled. */
  openDb: (request: OpenDbRequest) => Promise<AppInfo | undefined>;
}

const AppStateContext = createContext<AppStateValue | undefined>(undefined);

export function useAppState(): AppStateValue {
  const v = useContext(AppStateContext);
  if (!v) throw new Error('useAppState needs <AppStateProvider>');
  return v;
}

const ZERO: Versions = {
  db: 0,
  data: 0,
  process: 0,
  stage: 0,
  setup: 0,
  parameters: 0,
  'database-parameters': 0,
  'goal-scope': 0,
  interpretation: 0,
  'project-libraries': 0,
  method: 0,
};

/**
 * An import may have replaced objects whose unsaved drafts are waiting: those go. A draft
 * whose check fails stays.
 */
function dropReplacedDrafts(): void {
  const waiting = stashedObjects();
  if (waiting.length === 0) return;
  invoke('data:exists', { refs: waiting.map(({ kind, id }) => ({ kind, id })) })
    .then((exists) =>
      stashedDraftsGone(waiting.filter((_, i) => exists[i] === false).map((w) => w.key)),
    )
    .catch(() => undefined);
}

/**
 * App-wide state fed by main's events: the open database, the undo/redo state, change counters
 * that screens reload on, and the calculations of this session with their progress.
 */
export function AppStateProvider({ children }: { children: ReactNode }) {
  const [info, setInfo] = useState<AppInfo>();
  const [infoError, setInfoError] = useState<string>();
  const [edit, setEdit] = useState<EditState>({ canUndo: false, canRedo: false });
  const [versions, setVersions] = useState<Versions>(ZERO);
  const [calcs, setCalcs] = useState<CalcRun[]>([]);

  const applyChanged = useCallback((e: EditChanged) => {
    setEdit(e.state);
    if (e.changed.length === 0) return;
    // Before the reload: unsaved drafts of deleted objects go; an Undo of a delete
    // brings the object back.
    const editorKey = (c: EditChanged['changed'][number]) =>
      c.kind === 'process' || c.kind === 'stage' || c.kind === 'setup'
        ? `${c.kind}:${c.id}`
        : undefined;
    const gone: string[] = [];
    for (const c of e.changed) {
      const key = editorKey(c);
      if (key === undefined) continue;
      if (c.deleted) gone.push(key);
      else stashedDraftRevived(key);
    }
    if (gone.length > 0) stashedDraftsGone(gone);
    setVersions((v) => {
      const next = { ...v };
      for (const c of e.changed) next[c.kind] += 1;
      return next;
    });
  }, []);

  const upsertCalc = useCallback((calcId: string, patch: Partial<CalcRun>) => {
    setCalcs((list) => {
      const i = list.findIndex((c) => c.calcId === calcId);
      if (i < 0) return [{ calcId, name: '', startedAt: Date.now(), ...patch }, ...list];
      const copy = [...list];
      copy[i] = { ...copy[i]!, ...patch };
      return copy;
    });
  }, []);

  useEffect(() => {
    let live = true;
    invoke('app:getInfo')
      .then((i) => live && setInfo(i))
      .catch((e: unknown) => live && setInfoError(e instanceof Error ? e.message : String(e)));
    invoke('edit:state')
      .then((s) => live && setEdit(s))
      .catch(() => undefined);
    const offs = [
      window.lca.on('db:changed', (i) => {
        // Before the re-render, so editors of the old database never stash or restore drafts.
        discardStashedDrafts();
        setInfo(i);
        setCalcs([]);
        setVersions((v) => ({ ...v, db: v.db + 1 }));
      }),
      window.lca.on('edit:changed', applyChanged),
      window.lca.on('data:changed', (d) => {
        if (d.reason === 'library-deleted' && d.libraryId !== undefined) {
          stashedLibraryGone(d.libraryId);
        } else if (d.reason === 'library-created' && d.libraryId !== undefined) {
          stashedDraftRevived(undefined, d.libraryId);
        } else if (d.reason === 'import') dropReplacedDrafts();
        setVersions((v) => ({ ...v, data: v.data + 1 }));
      }),
      window.lca.on('calc:progress', (p) => {
        upsertCalc(p.calcId, { progress: p });
      }),
      window.lca.on('calc:done', (d) => {
        upsertCalc(d.calcId, { done: d });
      }),
      window.lca.on('calc:dropped', ({ calcId }) => {
        upsertCalc(calcId, { dropped: true });
      }),
    ];
    return () => {
      live = false;
      for (const off of offs) off();
    };
  }, [applyChanged, upsertCalc]);

  const value = useMemo<AppStateValue>(
    () => ({
      info,
      infoError,
      edit,
      versions,
      calcs,
      calc: (id) => calcs.find((c) => c.calcId === id),
      runCalc: async (request) => {
        const { calcId } = await invoke('calc:run', request);
        upsertCalc(calcId, { name: request.setup.name, request });
        return calcId;
      },
      cancelCalc: (calcId) => invoke('calc:cancel', { calcId }),
      // Main also emits `edit:changed`, which bumps the change counters; only the state is taken
      // here.
      undo: async () => {
        const r = await invoke('edit:undo');
        setEdit(r.state);
        return r;
      },
      redo: async () => {
        const r = await invoke('edit:redo');
        setEdit(r.state);
        return r;
      },
      openDb: async (request) => {
        const r = await invoke('db:open', request);
        if (r) setInfo(r);
        return r;
      },
    }),
    [info, infoError, edit, versions, calcs, upsertCalc],
  );

  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>;
}
