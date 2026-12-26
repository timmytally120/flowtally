import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Link, useParams } from 'react-router';
import { describeParameter, parameterKey, type Parameter } from '../../../core/model';
import type { ParametersDoc } from '../../../shared/dto';
import { LINKS, TEST_IDS } from '../../../shared/testids';
import { LoadError, Loading } from '../../components/EmptyState';
import { StaleDraftBanner } from '../../components/RestoredDraft';
import { useToasts } from '../../components/Toasts';
import { useDraft } from '../../lib/draft';
import { useInvoke } from '../../lib/hooks';
import { invoke } from '../../lib/ipc';
import { useShortcut } from '../../lib/shortcuts';
import { FIRST_FIELD, focusFirstError, focusPath, makeRowCtx } from './ctx';
import { useFlags } from './disclosure';
import { useGroupedErrors } from './errors';
import { Section } from './fields';
import { ParameterBlock } from './parameter-block';
import { nameSet, validateParameterList, type NameSet } from './validate';
import './process-editor.css';

/** A library's own (project) parameters; the database's are listed below them, read-only. */
export function ParametersEditor() {
  const { libraryId: param } = useParams();
  const libraryId = Number(param);
  const valid = Number.isInteger(libraryId) && libraryId > 0;
  const doc = useInvoke('parameters:get', [{ libraryId }], [libraryId], {
    skip: !valid,
    refreshOn: ['parameters', 'database-parameters'],
  });
  let body;
  if (!valid) body = <LoadError message="This parameters link is not valid." />;
  else if (doc.error && !doc.data) body = <LoadError message={doc.error} onRetry={doc.reload} />;
  else if (!doc.data || doc.data.libraryId !== libraryId) body = <Loading />;
  else body = <ProjectParameters key={libraryId} doc={doc.data} />;
  return (
    <section className="screen pe-screen" data-testid={TEST_IDS.parametersEditor}>
      <h1 data-testid={TEST_IDS.routeTitle}>Parameters</h1>
      {body}
    </section>
  );
}

/** The database parameters: one list for every project and library. */
export function DatabaseParametersEditor() {
  const doc = useInvoke('database-parameters:get', [], [], { refreshOn: ['database-parameters'] });
  let body;
  if (doc.error && !doc.data) body = <LoadError message={doc.error} onRetry={doc.reload} />;
  else if (!doc.data) body = <Loading />;
  else {
    body = (
      <ParameterList
        parameters={doc.data.parameters}
        scope="database"
        title="Database parameters"
        owner="All projects and libraries"
        stashKey="database-parameters"
        editable
        outerNames={NO_NAMES}
        save={async (parameters) =>
          (await invoke('database-parameters:save', { parameters })).parameters
        }
      >
        <p className="muted">
          Processes and product stages in every project and library can use these parameters, so a
          changed value counts everywhere the name is used. A project, process or product stage
          parameter with the same name takes precedence.
        </p>
      </ParameterList>
    );
  }
  return (
    <section className="screen pe-screen" data-testid={TEST_IDS.databaseParametersEditor}>
      <h1 data-testid={TEST_IDS.routeTitle}>Database parameters</h1>
      {body}
    </section>
  );
}

const NO_NAMES: NameSet = new Set();

function ProjectParameters({ doc }: { doc: ParametersDoc }) {
  const outerNames = useMemo(() => nameSet(doc.database), [doc.database]);
  return (
    <ParameterList
      parameters={doc.parameters}
      scope="project"
      title="Project parameters"
      owner={doc.library}
      libraryId={doc.libraryId}
      stashKey={`parameters:${doc.libraryId}`}
      editable={doc.editable}
      outerNames={outerNames}
      save={async (parameters) =>
        (await invoke('parameters:save', { libraryId: doc.libraryId, parameters })).parameters
      }
      after={(own) => <DatabaseParametersTable database={doc.database} own={own} />}
    >
      <p className="muted">
        Project parameters are visible to every process and product stage in this library. They can
        use database parameters. A process or product stage parameter with the same name takes
        precedence.
      </p>
    </ParameterList>
  );
}

/** The database parameters as this library sees them: read-only, edited on their own page. */
function DatabaseParametersTable({
  database,
  own,
}: {
  database: readonly Parameter[];
  own: readonly Parameter[];
}) {
  const open = useFlags();
  const isOpen = open.get('database', database.length > 0);
  const ownNames = nameSet(own);
  return (
    <Section
      id="parameters-database"
      title="Database parameters"
      count={database.length}
      open={isOpen}
      onToggle={() => open.toggle('database', isOpen)}
      actions={
        <Link
          className="btn btn-small"
          to={LINKS.databaseParameters()}
          data-testid={TEST_IDS.editDatabaseParameters}
        >
          Edit database parameters
        </Link>
      }
    >
      {database.length === 0 ? (
        <p className="muted">No parameters.</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Value or expression</th>
              <th>Comment</th>
            </tr>
          </thead>
          <tbody>
            {database.map((p) => (
              <tr key={p.name}>
                <td>
                  {p.name}
                  {ownNames.has(parameterKey(p.name)) && (
                    <span className="muted"> (this library’s own {p.name} takes precedence)</span>
                  )}
                </td>
                <td>{describeParameter(p)}</td>
                <td>{p.comment}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  );
}

/** An editable list of parameters of one scope, with Save, Revert and restored drafts. */
function ParameterList({
  parameters,
  scope,
  title,
  owner,
  libraryId,
  stashKey,
  editable,
  outerNames,
  save: store,
  after,
  children,
}: {
  /** The stored parameters. */
  parameters: Parameter[];
  scope: 'project' | 'database';
  title: string;
  /** Whose parameters these are, shown in the toolbar. */
  owner: string;
  libraryId?: number;
  stashKey: string;
  editable: boolean;
  /** Names the expressions can use besides the list's own. */
  outerNames: NameSet;
  /** Stores the list and returns it as stored. */
  save: (parameters: Parameter[]) => Promise<Parameter[]>;
  /** Shown below the list, from its current (unsaved) state. */
  after?: (parameters: readonly Parameter[]) => ReactNode;
  children?: ReactNode;
}) {
  const toasts = useToasts();
  const saved = useRef<Parameter[]>(parameters);
  const draft = useDraft<Parameter[]>(parameters, stashKey, { libraryId, loaded: true });
  const { value: params, set } = draft;
  const paramsRef = useRef(params);
  useEffect(() => {
    paramsRef.current = params;
  });
  const ro = !editable;

  const seen = useRef(parameters);
  useEffect(() => {
    if (parameters === seen.current) return;
    seen.current = parameters;
    if (JSON.stringify(parameters) === JSON.stringify(saved.current)) return;
    saved.current = parameters;
    if (draft.dirty) draft.markSaved(parameters);
    else draft.reset(parameters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parameters]);

  const validate = useCallback(
    (list: readonly Parameter[]) => validateParameterList(list, 'parameters', outerNames),
    [outerNames],
  );
  const deferred = useDeferredValue(params);
  const errors = useMemo(() => (ro ? [] : validate(deferred)), [ro, validate, deferred]);
  const grouped = useGroupedErrors(errors);

  const ctx = useMemo(
    () => makeRowCtx((_key, fn, coalesce) => set((p) => fn(p) as Parameter[], coalesce)),
    [set],
  );
  const open = useFlags();
  const unc = useFlags();
  const [attempted, setAttempted] = useState(false);
  const hasUncertainty = params.some(
    (p) => p.kind === 'input' && p.uncertainty && p.uncertainty.distribution !== 'undefined',
  );
  const isOpen = open.get(scope, true) || (attempted && errors.length > 0);

  const addRow = useCallback(
    (row: Parameter) => {
      const index = paramsRef.current.length;
      set((p) => [...p, row]);
      open.set(scope, true);
      focusPath(`parameters.${index}.${FIRST_FIELD.parameters}`);
    },
    [set, open, scope],
  );

  const [saving, setSaving] = useState(false);
  const save = useCallback(async () => {
    if (ro || saving) return;
    const current = paramsRef.current;
    const found = validate(current);
    if (found.length > 0) {
      toasts.error(`Fix ${found.length} error${found.length === 1 ? '' : 's'} before saving`);
      setAttempted(true);
      focusFirstError(found.map((e) => e.path));
      return;
    }
    setSaving(true);
    try {
      const result = await store(current);
      saved.current = result;
      draft.reset(result);
      setAttempted(false);
      toasts.info('Saved');
    } catch (e) {
      toasts.error(e, 'Save failed');
    } finally {
      setSaving(false);
    }
  }, [ro, saving, validate, store, toasts, draft]);
  useShortcut('Ctrl+S', () => void save(), !ro);

  return (
    <div>
      <div className="toolbar pe-header">
        <span className="muted">{owner}</span>
        {draft.dirty && <span className="badge pe-dirty">Unsaved changes</span>}
        <span className="toolbar-spacer" />
        <button
          type="button"
          className="btn"
          data-testid={TEST_IDS.revert}
          disabled={ro || !draft.dirty}
          onClick={() => {
            setAttempted(false);
            set(saved.current);
          }}
        >
          Revert
        </button>
        <button
          type="button"
          className="btn btn-primary"
          data-testid={TEST_IDS.saveParameters}
          disabled={ro || saving}
          onClick={() => void save()}
        >
          Save
        </button>
      </div>
      {ro && (
        <div className="banner" role="status" data-testid={TEST_IDS.readOnlyBanner}>
          These parameters belong to a read-only library and cannot be edited.
        </div>
      )}
      {draft.restoredStale && draft.dirty && (
        <StaleDraftBanner
          what="these parameters"
          onDiscard={() => {
            setAttempted(false);
            draft.discard();
          }}
        />
      )}
      {children}
      <ParameterBlock
        id={`parameters-${scope}`}
        title={title}
        params={params}
        scope={scope}
        errors={grouped}
        ro={ro}
        ctx={ctx}
        open={isOpen}
        onToggle={() => open.toggle(scope, isOpen)}
        showUnc={unc.get(scope, hasUncertainty)}
        onToggleUnc={() => unc.toggle(scope, unc.get(scope, hasUncertainty))}
        onAdd={addRow}
      />
      {after?.(params)}
    </div>
  );
}
