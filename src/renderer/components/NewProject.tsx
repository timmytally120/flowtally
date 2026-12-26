import { useState } from 'react';
import type { LibraryInfo } from '../../shared/dto';
import { TEST_IDS } from '../../shared/testids';
import { invoke } from '../lib/ipc';
import { useToasts } from './Toasts';

/**
 * **New project…**: a button that opens an inline name field and creates an empty
 * project library. A refused name (empty, taken) is shown under the field; `onCreated` gets the
 * new library.
 */
export function NewProject({
  onCreated,
  label = 'New project…',
  primary = false,
}: {
  onCreated?: (lib: LibraryInfo) => void;
  label?: string;
  primary?: boolean;
}) {
  const toasts = useToasts();
  const [name, setName] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const close = () => {
    setName(undefined);
    setError(undefined);
  };

  const create = async () => {
    if (name === undefined || name.trim() === '' || busy) return;
    setBusy(true);
    try {
      const lib = await invoke('library:create', { name });
      close();
      toasts.info(`Created project "${lib.name}"`);
      onCreated?.(lib);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (name === undefined) {
    return (
      <button
        type="button"
        className={primary ? 'btn btn-primary' : 'btn btn-small'}
        data-testid={TEST_IDS.newProject}
        onClick={() => setName('')}
      >
        {label}
      </button>
    );
  }
  return (
    <form
      className="new-project"
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
    >
      <div className="new-project-row">
        <input
          className={error ? 'input input-invalid' : 'input'}
          aria-label="New project name"
          aria-invalid={error ? true : undefined}
          placeholder="Project name"
          data-testid={TEST_IDS.newProjectName}
          value={name}
          maxLength={200}
          autoFocus
          onChange={(e) => {
            setName(e.target.value);
            setError(undefined);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') close();
          }}
        />
        <button
          type="submit"
          className="btn btn-primary btn-small"
          disabled={busy || name.trim() === ''}
          data-testid={TEST_IDS.newProjectCreate}
        >
          Create
        </button>
        <button type="button" className="btn btn-small" onClick={close}>
          Cancel
        </button>
      </div>
      {error && (
        <span className="field-error" role="alert" data-testid={TEST_IDS.fieldError}>
          {error}
        </span>
      )}
    </form>
  );
}
