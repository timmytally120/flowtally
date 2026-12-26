import { useState } from 'react';
import type { Dependents, LibraryInfo, TemplateKind } from '../../../../shared/dto';
import { TEST_IDS } from '../../../../shared/testids';
import { DeleteCheck } from '../../../components/DeleteCheck';
import { EmptyState, Loading, LoadError } from '../../../components/EmptyState';
import { NewProject } from '../../../components/NewProject';
import { useToasts } from '../../../components/Toasts';
import { useChangeVersion, useInvoke } from '../../../lib/hooks';
import { invoke } from '../../../lib/ipc';
import { useRepeatedMethodNames } from '../../../lib/method-names';
import { methodLabel } from '../../calculate/setup-helpers';
import { deleteQuestion, KIND_LABELS } from './library-text';
import './libraries.css';

type Mode =
  | { kind: 'rename'; id: number; name: string }
  | { kind: 'delete'; id: number; version: number; dependents: Dependents };

/** Libraries: new project, rename, delete, and the blank Excel templates. */
export function LibrariesPage() {
  const toasts = useToasts();
  const libs = useInvoke('library:list', [], [], { refreshOn: 'all' });
  const repeated = useRepeatedMethodNames();
  const [mode, setMode] = useState<Mode>();
  const [busy, setBusy] = useState(false);
  const version = useChangeVersion('all');

  const run = async (fn: () => Promise<void>, context: string) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toasts.error(e, context);
    } finally {
      setBusy(false);
    }
  };

  const rename = (l: LibraryInfo, name: string) =>
    run(async () => {
      await invoke('library:rename', { id: l.id, name });
      setMode(undefined);
      toasts.info(`Renamed to "${name.trim()}"`);
      libs.reload();
    }, 'Rename library');

  /** Asks before deleting, or says what in the other libraries uses it. */
  const askDelete = (l: LibraryInfo) =>
    run(async () => {
      const dependents = await invoke('library:dependents', { id: l.id });
      setMode({ kind: 'delete', id: l.id, version, dependents });
    }, 'Delete library');

  const remove = (l: LibraryInfo) =>
    run(async () => {
      await invoke('library:delete', { id: l.id });
      setMode(undefined);
      toasts.info(`Deleted "${l.name}"`);
      libs.reload();
    }, 'Delete library');

  const saveTemplate = (kind: TemplateKind) =>
    run(async () => {
      const path = await invoke('templates:save', { kind });
      if (path) toasts.info(`Template saved to ${path}`);
    }, 'Save template');

  const rows = libs.data ?? [];

  return (
    <div className="lib-screen">
      <h1 data-testid={TEST_IDS.routeTitle}>Libraries</h1>
      <div className="lib-new">
        <NewProject onCreated={() => libs.reload()} />
        <span className="muted">A project holds your own processes, stages and setups.</span>
      </div>
      {libs.loading && !libs.data && <Loading />}
      {libs.error && !libs.data && <LoadError message={libs.error} onRetry={libs.reload} />}
      {libs.data && rows.length === 0 && (
        <EmptyState title="No libraries yet">Create a project, or import a file.</EmptyState>
      )}
      {rows.length > 0 && (
        <table className="table" data-testid={TEST_IDS.librariesTable}>
          <thead>
            <tr>
              <th>Name</th>
              <th>Kind</th>
              <th className="num">Processes</th>
              <th className="num">Stages</th>
              <th className="num">Setups</th>
              <th className="num">Methods</th>
              <th title="New calculation setups in a project start with it; set it in a setup">
                Default method
              </th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((l) => {
              const renaming = mode?.kind === 'rename' && mode.id === l.id ? mode : undefined;
              const deleting =
                mode?.kind === 'delete' && mode.id === l.id && mode.version === version
                  ? mode
                  : undefined;
              return (
                <tr key={l.id} data-testid={TEST_IDS.libraryRow} data-library-id={l.id}>
                  <td>
                    {renaming ? (
                      <form
                        className="lib-rename"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void rename(l, renaming.name);
                        }}
                      >
                        <input
                          className="input"
                          aria-label={`New name for ${l.name}`}
                          data-testid={TEST_IDS.libraryRenameInput}
                          value={renaming.name}
                          maxLength={200}
                          autoFocus
                          onChange={(e) => setMode({ ...renaming, name: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') setMode(undefined);
                          }}
                        />
                        <button
                          type="submit"
                          className="btn btn-primary btn-small"
                          disabled={busy || renaming.name.trim() === ''}
                          data-testid={TEST_IDS.libraryRenameSave}
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          className="btn btn-small"
                          onClick={() => setMode(undefined)}
                        >
                          Cancel
                        </button>
                      </form>
                    ) : (
                      l.name
                    )}
                  </td>
                  <td>{KIND_LABELS[l.kind]}</td>
                  <td className="num">{l.counts.processes.toLocaleString('en-US')}</td>
                  <td className="num">{l.counts.stages.toLocaleString('en-US')}</td>
                  <td className="num">{l.counts.setups.toLocaleString('en-US')}</td>
                  <td className="num">{l.counts.methods.toLocaleString('en-US')}</td>
                  <td>
                    {l.defaultMethod ? (
                      <>
                        {methodLabel(l.defaultMethod, repeated)}
                        {l.defaultMethod.nwSet && (
                          <span className="muted"> / {l.defaultMethod.nwSet}</span>
                        )}
                      </>
                    ) : (
                      l.editable && <span className="muted">None</span>
                    )}
                  </td>
                  <td>
                    {deleting ? (
                      <DeleteCheck
                        name={l.name}
                        question={deleteQuestion(l)}
                        confirmLabel="Delete library"
                        dependents={deleting.dependents}
                        busy={busy}
                        onConfirm={() => void remove(l)}
                        onClose={() => setMode(undefined)}
                      />
                    ) : (
                      !renaming && (
                        <div className="lib-actions">
                          <button
                            type="button"
                            className="btn btn-small"
                            disabled={busy}
                            data-testid={TEST_IDS.libraryRename}
                            onClick={() => setMode({ kind: 'rename', id: l.id, name: l.name })}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            className="btn btn-small"
                            disabled={busy}
                            data-testid={TEST_IDS.libraryDelete}
                            onClick={() => void askDelete(l)}
                          >
                            Delete
                          </button>
                        </div>
                      )
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <section className="lib-templates">
        <h2>Blank templates</h2>
        <p className="muted">Fill in a blank Excel template and import it from the Import tab.</p>
        <div className="lib-templates-row">
          <button
            type="button"
            className="btn"
            disabled={busy}
            data-testid={TEST_IDS.saveTemplate('process')}
            onClick={() => void saveTemplate('process')}
          >
            Save blank process template
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            data-testid={TEST_IDS.saveTemplate('cf')}
            onClick={() => void saveTemplate('cf')}
          >
            Save blank CF table template
          </button>
        </div>
      </section>
    </div>
  );
}
