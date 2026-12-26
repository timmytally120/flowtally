import { useMemo } from 'react';
import type { ImportPreview, LibraryKind, ReviewDecision } from '../../../../shared/dto';
import { TEST_IDS } from '../../../../shared/testids';
import { Loading, LoadError } from '../../../components/EmptyState';
import { useInvoke } from '../../../lib/hooks';
import { DatabaseParameters } from './DatabaseParameters';
import {
  defaultDestination,
  replacementNotice,
  resolveDestination,
  type DestinationChoice,
} from './import-helpers';

/** Step 4: where the import goes, then start it. */
export function DestinationStep({
  preview,
  decisions,
  choice,
  onChoice,
  replaceParameters,
  onReplaceParameters,
  committing,
  onBack,
  onCancel,
  onConfirm,
}: {
  preview: ImportPreview;
  decisions: readonly ReviewDecision[];
  choice: DestinationChoice | undefined;
  onChoice: (c: DestinationChoice) => void;
  /** The database parameters to replace. */
  replaceParameters: readonly string[];
  onReplaceParameters: (replace: string[]) => void;
  committing: boolean;
  onBack: () => void;
  /** Closes the session (nothing is imported). */
  onCancel: () => void;
  onConfirm: (destination: { name: string; kind: LibraryKind }) => void;
}) {
  const libraries = useInvoke('library:list', [], [], {});
  const libs = useMemo(() => libraries.data ?? [], [libraries.data]);

  // The default needs the library list (does the file's library already exist?).
  const current =
    choice ?? (libraries.data ? defaultDestination(preview, libraries.data) : undefined);
  const resolved = current ? resolveDestination(preview, libs, current) : {};
  // What an existing library would lose; a new library replaces nothing.
  const target = resolved.existing?.name;
  const replacements = useInvoke(
    'import:replacements',
    [{ sessionId: preview.sessionId, library: target ?? '' }],
    [preview.sessionId, target],
    { skip: target === undefined },
  );
  // Database parameters belong to no library, so the question doesn't depend on the destination.
  const parameters = useInvoke(
    'import:database-parameters',
    [{ sessionId: preview.sessionId }],
    [preview.sessionId],
    { refreshOn: ['database-parameters'] },
  );
  const conflicts = parameters.data ?? [];
  const notice =
    target !== undefined && replacements.data?.library === target
      ? replacementNotice(replacements.data, conflicts.length > 0)
      : undefined;
  if (libraries.error !== undefined)
    return <LoadError message={libraries.error} onRetry={libraries.reload} />;
  if (!current || !libraries.data) return <Loading />;

  const set = (patch: Partial<DestinationChoice>) => onChoice({ ...current, ...patch });
  const decisionCount = decisions.length;

  return (
    <div className="imp-panel" data-testid={TEST_IDS.importStep('destination')}>
      <div className="imp-dest">
        <label className="checkbox">
          <input
            type="radio"
            name="imp-dest"
            data-testid={TEST_IDS.destinationNew}
            checked={current.mode === 'new'}
            onChange={() => set({ mode: 'new' })}
          />
          New library
        </label>
        {current.mode === 'new' && (
          <div className="form-grid imp-indent">
            <label className="field">
              <span className="field-label">Name</span>
              <input
                className="input"
                data-testid={TEST_IDS.destinationName}
                value={current.name}
                onChange={(e) => set({ name: e.target.value })}
              />
            </label>
            <label className="field">
              <span className="field-label">Kind</span>
              <select
                className="select"
                value={current.kind}
                onChange={(e) => set({ kind: e.target.value as LibraryKind })}
              >
                <option value="project">Project</option>
                <option value="library">Library</option>
              </select>
            </label>
          </div>
        )}
        <label className="checkbox">
          <input
            type="radio"
            name="imp-dest"
            data-testid={TEST_IDS.destinationExisting}
            checked={current.mode === 'existing'}
            disabled={libs.length === 0}
            onChange={() =>
              set({ mode: 'existing', library: current.library || (libs[0]?.name ?? '') })
            }
          />
          Existing library
        </label>
        {current.mode === 'existing' && (
          <div className="imp-indent">
            <select
              className="select"
              aria-label="Existing library"
              data-testid={TEST_IDS.destinationLibrary}
              value={current.library}
              onChange={(e) => set({ library: e.target.value })}
            >
              {libs.map((l) => (
                <option key={l.id} value={l.name}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {notice?.tone === 'replace' && (
        <div className="banner imp-replace" role="alert" data-testid={TEST_IDS.destinationWarning}>
          <p>
            {notice.lead}
            <strong>{target}</strong>
            {notice.rest}
          </p>
          <ul>
            {notice.items.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          <p>{notice.footer}</p>
        </div>
      )}
      {notice?.tone === 'none' && (
        <p className="imp-note imp-replace-none" data-testid={TEST_IDS.destinationWarning}>
          {notice.lead}
          <strong>{target}</strong>
          {notice.rest}
        </p>
      )}
      {replacements.error !== undefined && (
        <LoadError message={replacements.error} onRetry={replacements.reload} />
      )}

      {conflicts.length > 0 && (
        <DatabaseParameters
          conflicts={conflicts}
          replace={replaceParameters}
          onReplace={onReplaceParameters}
        />
      )}
      {parameters.error !== undefined && (
        <LoadError message={parameters.error} onRetry={parameters.reload} />
      )}

      <h3 className="imp-sub">Summary</h3>
      <dl className="imp-facts">
        <dt>File</dt>
        <dd>{preview.fileName}</dd>
        <dt>Destination</dt>
        <dd>{resolved.destination ? resolved.destination.name : 'Not chosen yet'}</dd>
        <dt>Mapping decisions</dt>
        <dd>{decisionCount}</dd>
      </dl>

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
          className="btn btn-primary"
          data-testid={TEST_IDS.importConfirm}
          disabled={
            committing ||
            resolved.destination === undefined ||
            preview.blockers.length > 0 ||
            parameters.data === undefined
          }
          onClick={() => resolved.destination && onConfirm(resolved.destination)}
        >
          Import
        </button>
      </div>
    </div>
  );
}
